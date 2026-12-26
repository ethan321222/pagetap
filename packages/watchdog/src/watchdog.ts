/**
 * watchdog — 子命令看门狗：spawn 一个子命令，盯到收工或出事；出事走策略回调。
 *
 * 机制与策略分离：
 *  - 机制：spawn → 收输出 → 判定（troublePatterns / donePatterns / 退出码）→ 循环（maxAttempts 硬顶）
 *  - 策略：onTrouble 决定出事后怎么办；默认实现见 createSimpleTroubleHandle
 *
 * 依赖全部注入（pause / continue / logger / notify），本模块不碰文件、不弹通知。
 */
import { spawn } from 'node:child_process';
import { attachOutput } from './cmd.js';

/** 状态行通道：log4js logger、console 都天然满足 */
export interface Logger {
  info(msg: string): void;
}

export type TroubleAction = 'retry' | 'stop';

export interface TroubleContext {
  /** 当前第几轮（1 起） */
  attempt: number;
  maxAttempts: number;
  why: string;
  /** 本轮全部输出 */
  output: string;
  /** 本轮退出码；信号杀死为 null */
  code: number | null;
  /** 定时等待：每 2s 轮询 continue()，true 即提前返回 'continue'；到点返回 'timeout' */
  wait: (sec: number) => Promise<'timeout' | 'continue'>;
}

/** 出事策略：返回 'retry' 继续下一轮、'stop' 停。async-only */
export type TroubleStrategy = (ctx: TroubleContext) => Promise<TroubleAction>;

export interface WatchdogOptions {
  /** 必填：要跑的命令 */
  command: readonly string[];
  cwd?: string;
  /** 实时输出流（stdout / stderr 分开），不等进程退出 */
  onOutput?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  /** 子进程输出的解码编码（TextDecoder 标签），默认 'utf8'。
   * 子进程按系统码页（中文 Windows=936）吐 GBK 中文时传 'gbk'——
   * 流式解码（{stream:true}）跨块保字，中文不再花屏；utf8 走原生 setEncoding 同样跨块保状态 */
  outputEncoding?: string;
  /** 输出尾 80 行命中 → 出事，哪怕退出码 0；why = m[1] ?? m[0] */
  troublePatterns?: RegExp[];
  /** 命中 → 收工，哪怕退出码非 0（排在退出码判定之前） */
  donePatterns?: RegExp[];
  /** 出事后怎么办；不给 = 出事即停 */
  onTrouble?: TroubleStrategy;
  /** 默认 6；机制硬顶，策略想超也超不了 */
  maxAttempts?: number;
  /** run 开头问一次：true → paused，不 spawn */
  pause?: () => boolean | Promise<boolean>;
  /** wait 期间每 2s 问一次：true → 提前放行；一次性信号由该函数自己消费 */
  continue?: () => boolean | Promise<boolean>;
  /** 状态行 → logger.info（裸消息，时间戳/格式归 logger）；缺省 console，null 静默 */
  logger?: Logger | null;
}

export interface WatchdogResult {
  outcome: 'done' | 'stopped' | 'paused';
  attempts: number;
  /** 最后一轮退出码（信号杀死为 null；paused 为 null） */
  code: number | null;
  why?: string;
}

interface RoundResult {
  output: string;
  code: number | null;
  signal: string | null;
  spawnError?: string;
}

interface Verdict {
  trouble: boolean;
  why: string;
}

/** 输出尾部取多少行做判定 */
const TAIL_LINES = 80;
/** continue 轮询间隔 */
const POLL_MS = 2000;

/**
 * 创建一个看门狗。一次性：run() 只能调一次，跑完即弃。
 *
 * 判定优先级：输出尾 80 行 → troublePatterns（命中=出事）→ donePatterns（命中=收工）
 * → 退出码兜底；两组正则都不给 = 纯退出码（0 收工、非 0 出事）。
 */
export function createWatchdog(opts: WatchdogOptions): { run(): Promise<WatchdogResult> } {
  const { command, cwd, onOutput, onTrouble, pause, continue: continueFn } = opts;
  const exe = command[0] ?? '';
  if (!exe) throw new Error('createWatchdog: command 不能为空');
  const args = command.slice(1);
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 6);

  // g/y 标志会推进 lastIndex 导致 match/test 结果不稳定；判定只要尾部第一个命中，剥掉即可
  const compile = (res: RegExp[] | undefined): RegExp[] =>
    (res ?? []).map((re) => new RegExp(re.source, re.flags.replace(/[gy]/g, '')));
  const troublePatterns = compile(opts.troublePatterns);
  const donePatterns = compile(opts.donePatterns);

  const logger = opts.logger;
  const log = (msg: string): void => {
    if (logger === null) return;
    (logger ?? console).info(msg);
  };

  let ran = false;

  function judge(round: RoundResult): Verdict {
    if (round.spawnError) return { trouble: true, why: `启动失败：${round.spawnError}` };
    const tail = round.output.split('\n').slice(-TAIL_LINES).join('\n');
    for (const re of troublePatterns) {
      const m = tail.match(re);
      if (m) return { trouble: true, why: String(m[1] ?? m[0] ?? '').trim() };
    }
    for (const re of donePatterns) {
      if (tail.match(re)) return { trouble: false, why: '本轮正常收工' };
    }
    if (round.code !== 0) {
      return {
        trouble: true,
        why:
          round.code == null
            ? `进程被信号杀死（${round.signal ?? '未知信号'}）`
            : `抓取进程异常退出（code ${round.code}）`,
      };
    }
    return { trouble: false, why: '进程退出（无异常信号）' };
  }

  function spawnOnce(): Promise<RoundResult> {
    return new Promise((resolve) => {
      let output = '';
      let settled = false;
      const settle = (r: RoundResult): void => {
        if (settled) return;
        settled = true;
        resolve(r);
      };
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(exe, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
      } catch (e) {
        settle({ output: '', code: null, signal: null, spawnError: e instanceof Error ? e.message : String(e) });
        return;
      }
      // 输出解码：utf8 走原生 setEncoding、其他编码（如 gbk）走 TextDecoder 流式解码，
      // 两者都跨块保状态、多字节不劈开——实现在 cmd.ts 的 attachOutput
      const enc = opts.outputEncoding ?? 'utf8';
      const onData = (stream: 'stdout' | 'stderr') => (s: string) => {
        output += s;
        onOutput?.(s, stream);
      };
      attachOutput(child.stdout, enc, onData('stdout'));
      attachOutput(child.stderr, enc, onData('stderr'));
      child.on('error', (err) => {
        settle({ output, code: null, signal: null, spawnError: err.message });
      });
      // close = 进程结束且 stdio 全部关闭，保证尾部输出都已收到
      child.on('close', (code, signal) => {
        settle({ output, code, signal });
      });
    });
  }

  /** 定时等待；continueFn 存在则每 2s 轮询，true 即提前放行（信号消费归 continueFn 自己） */
  function wait(sec: number): Promise<'timeout' | 'continue'> {
    return new Promise((resolve) => {
      const deadline = Date.now() + Math.max(0, sec) * 1000;
      if (sec > 0) {
        log(`等待 ${sec} 秒后自动重试${continueFn ? '；期间出现放行信号立即继续' : ''}`);
      }
      let done = false;
      let checking = false;
      let lastMinuteAt = Date.now();
      let timer: ReturnType<typeof setInterval> | undefined;
      const finish = (r: 'timeout' | 'continue'): void => {
        if (done) return;
        done = true;
        if (timer !== undefined) clearInterval(timer);
        resolve(r);
      };
      const tick = (): void => {
        if (done || checking) return;
        checking = true;
        void (async () => {
          try {
            if (continueFn) {
              let go = false;
              try {
                go = await continueFn();
              } catch {
                /* 放行检查失败当作未放行 */
              }
              if (go) {
                log('收到放行信号 → 立即重试');
                finish('continue');
                return;
              }
            }
            const leftMs = deadline - Date.now();
            if (leftMs <= 0) {
              if (sec > 0) log('等待结束 → 自动重试');
              finish('timeout');
              return;
            }
            if (Date.now() - lastMinuteAt >= 60_000) {
              lastMinuteAt = Date.now();
              log(`  还剩 ${Math.ceil(leftMs / 60_000)} 分钟`);
            }
          } finally {
            checking = false;
          }
        })();
      };
      tick();
      if (!done) timer = setInterval(tick, POLL_MS);
    });
  }

  async function run(): Promise<WatchdogResult> {
    if (ran) throw new Error('createWatchdog: run() 只能调用一次（一次性，run 后即弃）');
    ran = true;

    if (pause && (await pause())) {
      log('检测到暂停信号，不启动');
      return { outcome: 'paused', attempts: 0, code: null, why: '启动前检测到暂停信号' };
    }

    log(`启动命令：${[exe, ...args].join(' ')}`);

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      log(`=== 第 ${attempt}/${maxAttempts} 次尝试 ===`);
      const round = await spawnOnce();
      if (!round.spawnError) {
        log(`本轮退出：${round.code == null ? `signal=${round.signal}` : `code=${round.code}`}`);
      }
      const verdict = judge(round);

      if (!verdict.trouble) {
        log(`结束：${verdict.why}`);
        return { outcome: 'done', attempts: attempt, code: round.code, why: verdict.why };
      }

      log(`出事：${verdict.why}`);
      const action: TroubleAction = onTrouble
        ? await onTrouble({
            attempt,
            maxAttempts,
            why: verdict.why,
            output: round.output,
            code: round.code,
            wait,
          })
        : 'stop';

      if (action === 'retry' && attempt < maxAttempts) continue;
      // 'stop'，或策略在最后一轮还想重试 → 机制硬顶
      log(
        attempt >= maxAttempts
          ? `已达最大尝试次数（${maxAttempts}），停止：${verdict.why}`
          : `策略决定停止：${verdict.why}`,
      );
      return { outcome: 'stopped', attempts: attempt, code: round.code, why: verdict.why };
    }
    return { outcome: 'stopped', attempts: maxAttempts, code: null };
  }

  return { run };
}

/**
 * 内置默认策略：出事弹通知 → 等（或放行）→ 重跑；次数用尽通知后停。
 *
 * notify 文案是通用的（"任务"），调用方可在自己的 notify 回调里替换成业务称呼。
 */
export function createSimpleTroubleHandle(opts: {
  notify: (kind: 'blocked' | 'fail', title: string, msg: string) => void;
  /** 出事后等多久自动重试，默认 300 秒 */
  waitSec?: number;
}): TroubleStrategy {
  const waitSec = opts.waitSec ?? 300;
  return async (ctx) => {
    if (ctx.attempt >= ctx.maxAttempts) {
      opts.notify(
        'fail',
        '任务已停止',
        `连续 ${ctx.maxAttempts} 次尝试均失败，最后一次：${ctx.why}。需要人工处理。`,
      );
      return 'stop';
    }
    const mins = Math.max(1, Math.round(waitSec / 60));
    opts.notify(
      'blocked',
      `任务被中断：${ctx.why}`,
      `第 ${ctx.attempt}/${ctx.maxAttempts} 次尝试失败，${mins} 分钟后自动重试。`,
    );
    await ctx.wait(waitSec);
    return 'retry';
  };
}
