/**
 * 本地后台服务的按需托管：探活 → 拉起（detached）→ 等待就绪；以及按 pid 停止。
 *
 * 刻意不含任何业务知识：只认「探活回调 + 启动命令 + 状态目录」。
 * 状态文件（<stateDir>/<name>.pid / .log / .lock）是服务指纹，由调用方给出。
 *
 * 使用方负责决定「何时该调用」（例如仅当地址是本机回环且连接被拒时），
 * 本模块只回答「怎么把服务弄到就绪」以及「怎么把它停掉」。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { acquireLock, releaseLock } from './lock.js';
import { isPidAlive } from './process.js';

export interface ServiceLayout {
  /** 服务名：决定 pid / log / lock 文件名，也用于提示文案。 */
  name: string;
  /** 状态目录；不存在时自动创建。 */
  stateDir: string;
}

export interface ServicePaths {
  pidFile: string;
  logFile: string;
  lockFile: string;
}

/** 状态文件路径约定（唯一来源；ensure 与 stop 都经它取路径）。 */
export function servicePaths(layout: ServiceLayout): ServicePaths {
  const base = path.join(layout.stateDir, layout.name);
  return {
    pidFile: `${base}.pid`,
    logFile: `${base}.log`,
    lockFile: `${base}.lock`,
  };
}

export interface EnsureServiceOptions extends ServiceLayout {
  /** 探活：服务已就绪返回 true。实现方应自定义短超时，且不向外抛异常。 */
  probe(timeoutMs: number): Promise<boolean>;
  /** 拉起服务的可执行文件（一般是 process.execPath）。 */
  command: string;
  args: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** 等待就绪的总上限，默认 10000ms。 */
  readyTimeoutMs?: number;
  /** 单次探活的超时，默认 800ms。 */
  probeTimeoutMs?: number;
  /** 探活轮询间隔，默认 120ms。 */
  pollIntervalMs?: number;
}

export interface EnsureServiceResult {
  /** already-ready=本来就在跑；started=由某次调用拉起并就绪；failed=未能就绪。 */
  status: 'already-ready' | 'started' | 'failed';
  /** 拉起后的子进程 pid（already-ready 时为 pid 文件里记录的 pid，可能没有）。 */
  pid?: number;
  logFile: string;
  detail?: string;
}

export interface StopServiceOptions extends ServiceLayout {
  /** 可选的探活：给出时用于确认「确实不再应答」，而非只看进程是否消失。 */
  probe?: (timeoutMs: number) => Promise<boolean>;
  /**
   * 可选的优雅停止：先请求服务自行退出（例如本地 HTTP /shutdown）。
   * 返回 true 表示请求已送达，此后在 timeoutMs 内等进程自行退出；
   * 返回 false 或抛错表示此路不通（没有该端点/连接被拒），直接走强制终止。
   */
  requestStop?: () => Promise<boolean> | boolean;
  /** 等待进程退出的上限（优雅停止与强制终止各自计），默认 5000ms。 */
  timeoutMs?: number;
  probeTimeoutMs?: number;
}

export interface StopServiceResult {
  /** stopped=本次停掉了；not-running=本来就没在跑；failed=停不掉。 */
  status: 'stopped' | 'not-running' | 'failed';
  pid?: number;
  detail: string;
}

const DEFAULT_READY_TIMEOUT_MS = 10_000;
const DEFAULT_PROBE_TIMEOUT_MS = 800;
const DEFAULT_POLL_INTERVAL_MS = 120;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function readPidFile(pidFile: string): number | undefined {
  try {
    const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

async function safeProbe(probe: (timeoutMs: number) => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  try {
    return await probe(timeoutMs);
  } catch {
    return false;
  }
}

async function waitReady(
  probe: (timeoutMs: number) => Promise<boolean>,
  deadline: number,
  pollIntervalMs: number,
  probeTimeoutMs: number,
): Promise<boolean> {
  for (;;) {
    if (await safeProbe(probe, probeTimeoutMs)) return true;
    if (Date.now() >= deadline) return false;
    await sleep(pollIntervalMs);
  }
}

/**
 * 确保服务在跑。已经在跑直接返回；否则以 detached 方式拉起（父进程退出不带走它），
 * 日志追加到 <name>.log，pid 写入 <name>.pid，然后轮询探活直到就绪或超时。
 *
 * 并发：用 <name>.lock 保证同一时刻只有一个客户端负责拉起；没抢到锁的客户端
 * 不会重复拉起，而是等待对方起好的服务就绪。
 */
export async function ensureLocalService(opts: EnsureServiceOptions): Promise<EnsureServiceResult> {
  const paths = servicePaths(opts);
  const probeTimeoutMs = opts.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const readyTimeoutMs = opts.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
  fs.mkdirSync(opts.stateDir, { recursive: true });

  if (await safeProbe(opts.probe, probeTimeoutMs)) {
    return { status: 'already-ready', pid: readPidFile(paths.pidFile), logFile: paths.logFile };
  }
  const deadline = Date.now() + readyTimeoutMs;

  let locked = false;
  try {
    acquireLock(paths.lockFile, `${opts.name} launcher`);
    locked = true;
  } catch {
    // 另一个客户端正在拉起：不重复拉起，只等它就绪。
  }
  if (!locked) {
    const ready = await waitReady(opts.probe, deadline, pollIntervalMs, probeTimeoutMs);
    return ready
      ? { status: 'started', logFile: paths.logFile, detail: 'started by another client' }
      : { status: 'failed', logFile: paths.logFile, detail: `another client is starting ${opts.name} but it did not become ready; see ${paths.logFile}` };
  }

  try {
    let pid: number | undefined;
    const logFd = fs.openSync(paths.logFile, 'a');
    try {
      const child = spawn(opts.command, [...opts.args], {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        detached: true,
        stdio: ['ignore', logFd, logFd],
        windowsHide: true,
      });
      // 拉起失败（如命令不存在）不在这里抛：统一由探活超时兜底，调用方只认一种结果形状。
      child.on('error', () => undefined);
      child.unref();
      pid = child.pid;
    } finally {
      fs.closeSync(logFd);
    }
    if (pid !== undefined) fs.writeFileSync(paths.pidFile, String(pid), 'utf8');

    const ready = await waitReady(opts.probe, deadline, pollIntervalMs, probeTimeoutMs);
    if (ready) return { status: 'started', pid, logFile: paths.logFile };
    return {
      status: 'failed',
      pid,
      logFile: paths.logFile,
      detail: `${opts.name} did not become ready within ${readyTimeoutMs}ms; see ${paths.logFile}`,
    };
  } finally {
    releaseLock(paths.lockFile);
  }
}

/**
 * 按 pid 文件停掉服务：可选的优雅停止请求（先让服务自己刷盘退出）→ 等进程消失 →
 * 不行再发 SIGTERM（Windows 上即强制终止）→ 等进程消失 → 清 pid 文件。
 *
 * 语义约定：
 *  - pid 文件缺失、或 pid 已不在（陈旧文件）→ 统一返回 not-running（不是错误），调用方按「已停止」处理；
 *  - 进程在但停不掉（超时）→ failed。
 *
 * 已知限制（刻意不做）：pid 文件只存 pid，不校验进程身份。pid 文件由本工具拉起服务时写入，
 * 正常「start → stop」能对上；但若服务异常终止后 pid 文件残留、且系统把这个 pid 复用给了
 * 别的进程，这里会误停那个进程。当前按「pid 文件即本工具拉起的那一个」的简单语义处理；
 * 将来要防误杀，再在 pid 文件里补进程启动时间/命令行特征并在 stop 前核对。
 */
export async function stopLocalService(opts: StopServiceOptions): Promise<StopServiceResult> {
  const paths = servicePaths(opts);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
  const pid = readPidFile(paths.pidFile);
  if (pid === undefined) {
    return { status: 'not-running', detail: `${opts.name} is not running (no pid file)` };
  }
  if (!isPidAlive(pid)) {
    fs.rmSync(paths.pidFile, { force: true });
    return { status: 'not-running', pid, detail: `${opts.name} is not running (stale pid file removed)` };
  }

  const finish = async (): Promise<StopServiceResult> => {
    fs.rmSync(paths.pidFile, { force: true });
    let detail = `stopped ${opts.name} (process ${pid})`;
    if (opts.probe && await safeProbe(opts.probe, opts.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)) {
      detail += '; note: the probed address still answers — another instance may be running';
    }
    return { status: 'stopped', pid, detail };
  };

  // 1) 优雅停止：服务收到请求后自行 flush + 关闭。只在请求确认送达后才等它。
  if (opts.requestStop) {
    let requested = false;
    try {
      requested = await opts.requestStop();
    } catch {
      requested = false;
    }
    if (requested) {
      const gracefulDeadline = Date.now() + timeoutMs;
      while (isPidAlive(pid) && Date.now() < gracefulDeadline) await sleep(100);
      if (!isPidAlive(pid)) return await finish();
    }
  }

  // 2) 退回强制终止（Windows 上是 TerminateProcess，不优雅，仅作兜底）。
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    /* 竞态：刚退出 */
  }
  const deadline = Date.now() + timeoutMs;
  while (isPidAlive(pid) && Date.now() < deadline) await sleep(100);
  if (isPidAlive(pid)) {
    return { status: 'failed', pid, detail: `process ${pid} did not exit within ${timeoutMs}ms` };
  }
  return await finish();
}
