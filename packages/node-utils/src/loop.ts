/**
 * 断点续跑的串行循环任务——句柄式控制（start/stop/interrupt）+ 单任务生命周期钩子。
 * 只用 node 内置模块。
 *
 * 单任务生命周期：before → doWork → after（同步，先跑）→ await afterAsync
 *
 * 控制（runLoopTask 立即返回句柄，任务在后台跑）：
 *   start()     开始 / 从暂停恢复
 *   stop()      暂停：当前任务收尾后停住，可再 start() 续跑
 *   interrupt() 中断：ctx.isInterrupt() 变 true，doWork 自行收尾，get() 返回结果
 *   get()       等结束（全部跑完或 interrupt）的 Promise，可多次调用
 *
 * 断点续跑：skip() 由调用方判断是否跳过（可用 ctx.getStatusById 查状态）；
 * ctx.state 是 Map<id, status> 全量状态表，按任务 id 对齐，不依赖数组下标。
 */

export interface LoopCtx<T> {
  /** 全量状态表 Map<id, status>（每个 T 的 id → 它的状态） */
  state: Map<string, string>;
  /** 传入的任务列表 */
  tasks: T[];
  /** 当前执行的任务；未开跑为 null */
  currentItem: T | null;
  /** 当前下标；未开跑为 -1 */
  currentIndex: number;
  /** 按任务 id 查状态；表里没有返回 undefined */
  getStatusById(id: string): string | undefined;
  /** doWork 内部查询：是否已 interrupt（true 就该自行收尾返回） */
  isInterrupt(): boolean;
}

export interface LoopOptions<T> {
  /** 默认状态表：传入上次的 state（id → status），断点后续跑时 skip/getStatusById 能看到旧状态 */
  defaultState?: Map<string, string> | Record<string, string>;
  /** 是否跳过该任务（断点续跑由调用方判断，可用 ctx.getStatusById） */
  skip?: (item: T, index: number, ctx: LoopCtx<T>) => boolean;
  /** 任务开始前（标记 running 等） */
  before?: (item: T, index: number, ctx: LoopCtx<T>) => void | Promise<void>;
  /** 干活本体；可返回新状态字符串写入 ctx.state；抛错交给 after(error) */
  doWork: (item: T, index: number, ctx: LoopCtx<T>) => string | void | Promise<string | void>;
  /** 同步收尾，先跑（适合立刻落盘）；doWork 抛错也会跑，error 非空 = 该任务失败 */
  after?: (item: T, index: number, ctx: LoopCtx<T>, error?: unknown) => void;
  /** 异步收尾，在 after 之后 await（适合通知等） */
  afterAsync?: (item: T, index: number, ctx: LoopCtx<T>, error?: unknown) => void | Promise<void>;
  /** 项间休息毫秒（传函数便于随机），暂停/中断时立即结束休眠 */
  interval?: number | ((index: number, total: number) => number);
  /** 接管 SIGINT/SIGTERM：第一次 stop()，第二次 process.exit(130) */
  signals?: boolean;
}

export interface LoopResult {
  /** 是否因 interrupt() 提前结束 */
  interrupted: boolean;
  /** 实际执行条数 */
  ran: number;
  /** 跳过条数 */
  skipped: number;
  /** 未执行条数（中断时的剩余） */
  remaining: number;
}

export interface LoopHandle<T> {
  /** 开始 / 从暂停恢复 */
  start(): void;
  /** 暂停：当前任务收尾后停在原地 */
  stop(): void;
  /** 中断结束：当前任务尽快退出，get() 返回 */
  interrupt(): void;
  /** 等循环结束拿结果；多次调用同一个 Promise */
  get(): Promise<LoopResult>;
  ctx: LoopCtx<T>;
}

/** 创建循环任务：立即返回句柄并在后台串行执行；T 必须带唯一 id。 */
export function runLoopTask<T extends { id: string }>(tasks: T[], opts: LoopOptions<T>): LoopHandle<T> {
  // 全量状态表：id → status；defaultState 播种（断点续跑），校验 id 唯一
  const state = new Map<string, string>();
  if (opts.defaultState instanceof Map) {
    for (const [id, status] of opts.defaultState) state.set(id, status);
  } else if (opts.defaultState) {
    for (const [id, status] of Object.entries(opts.defaultState)) state.set(id, status);
  }
  const seen = new Set<string>();
  for (const t of tasks) {
    if (seen.has(t.id)) throw new Error(`runLoopTask: 重复的任务 id: ${t.id}`);
    seen.add(t.id);
  }

  let paused = false;
  let interrupted = false;
  let ran = 0;
  let skipped = 0;

  const ctx: LoopCtx<T> = {
    state,
    tasks,
    currentItem: null,
    currentIndex: -1,
    getStatusById: (id) => state.get(id),
    isInterrupt: () => interrupted,
  };

  // 等待队列：暂停等待与 interval 休眠共用，start/stop/interrupt 时唤醒
  let waiters: Array<() => void> = [];
  const kick = () => {
    const ws = waiters;
    waiters = [];
    for (const w of ws) w();
  };

  const waitWhilePaused = async (): Promise<void> => {
    while (paused && !interrupted) {
      await new Promise<void>((r) => waiters.push(r));
    }
  };

  const sleep = (ms: number): Promise<void> =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(finish, ms);
      waiters.push(finish);
      function finish() {
        clearTimeout(timer);
        waiters = waiters.filter((w) => w !== finish);
        resolve();
      }
    });

  const stop = (): void => {
    paused = true;
    kick();
  };
  const start = (): void => {
    if (interrupted) return;
    paused = false;
    kick();
  };
  const interrupt = (): void => {
    interrupted = true;
    paused = false;
    kick();
  };

  // 信号：第一次 stop()，第二次强退；循环结束后摘除监听
  let sigSeen = false;
  const onSignal = (sig: NodeJS.Signals) => {
    if (sigSeen) process.exit(130);
    sigSeen = true;
    stop();
    process.emitWarning(`收到 ${sig}：当前任务收尾后暂停（再按一次强制退出，或调 start() 继续）`);
  };
  if (opts.signals) {
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
  }

  const done: Promise<LoopResult> = (async () => {
    try {
      for (let i = 0; i < tasks.length; i++) {
        await waitWhilePaused();
        if (interrupted) break;

        const item = tasks[i]!;
        if (opts.skip?.(item, i, ctx)) {
          skipped++;
          continue;
        }

        ctx.currentItem = item;
        ctx.currentIndex = i;

        let error: unknown;
        let ret: string | void = undefined;
        try {
          await opts.before?.(item, i, ctx);
          ret = await opts.doWork(item, i, ctx);
        } catch (e) {
          error = e;
        }

        // 成功时把 doWork 的返回值写进状态表；失败留给 after(error) 决定
        if (error === undefined && typeof ret === 'string') state.set(item.id, ret);

        opts.after?.(item, i, ctx, error);
        await opts.afterAsync?.(item, i, ctx, error);
        ran++;

        const last = i === tasks.length - 1;
        if (!interrupted && !paused && !last) {
          const ms = typeof opts.interval === 'function' ? opts.interval(i, tasks.length) : (opts.interval ?? 0);
          if (ms > 0) await sleep(ms);
        }
      }
    } finally {
      if (opts.signals) {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
      }
    }
    return { interrupted, ran, skipped, remaining: tasks.length - ran - skipped };
  })();
  // 防呆：调用方不 await get() 时也不至于触发 unhandledRejection
  done.catch(() => {});

  return { start, stop, interrupt, get: () => done, ctx };
}
