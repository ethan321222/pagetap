import { Worker } from './worker.js';
import type { Task, TaskFn, Runnable, Callable } from './task.js';
import { isCallable, normalizeTask } from './task.js';
import type { Future } from './future.js';
import { FutureImpl } from './future.js';
import type { BlockingQueue } from '@pagetap/queue';
import { LinkedBlockingQueue } from '@pagetap/queue';
import type { RejectedExecutionHandler } from './rejected.js';
import { RejectedExecutionException } from './rejected.js';

/** 创建 worker 资源：怎么拿到一个可复用资源 W */
export type WorkerFactory<W> = () => Promise<W>;

export interface PoolExecutorOptions<W> {
  /** 创建 worker 资源：怎么拿到一个可复用资源 W（如开一个新 tab / 一条连接） */
  workerFactory: WorkerFactory<W>;
  /** 销毁一个 worker（pool 关闭 / 溢出回收时调用） */
  workerClose: (worker: W) => void | Promise<void>;
  /** 任务之间重置 worker（原 cleanOptions：清路由 / 回 about:blank 之类）；不传 = 不清理 */
  workerClean?: (worker: W) => void | Promise<void>;
  /** 关闭整个 pool 后释放工厂持有的共享资源（如浏览器 context）；不传 = 不处理 */
  dispose?: () => void | Promise<void>;
  corePoolSize: number;
  maximumPoolSize: number;
  keepAliveMs: number;
  workQueue?: BlockingQueue<Task<W>>;
  rejectedHandler?: RejectedExecutionHandler<W>;
  allowCoreThreadTimeOut?: boolean;
  beforeExecute?(worker: Worker<W>, task: Task<W>): void | Promise<void>;
  afterExecute?(worker: Worker<W>, task: Task<W>, error?: unknown): void | Promise<void>;
}

interface Job<W> {
  task: Task<W>;
  future: FutureImpl<unknown>;
  state: 'queued' | 'running' | 'done';
  workerId?: number;
}

const invoke = <W>(task: Task<W>, worker: Worker<W>): Promise<unknown> => {
  if (isCallable(task)) return task.call(worker);
  return (task as Runnable<W>).run(worker);
};

/** Pool = 线程池，把「线程」换成「任意可复用资源」。API 最大参考 ThreadPoolExecutor。 */
export class PoolExecutor<W> {
  // —— 拒绝策略（对应 ThreadPoolExecutor 的内部类） ——
  static readonly AbortPolicy: RejectedExecutionHandler<unknown> = {
    rejectedExecution() {
      throw new RejectedExecutionException();
    },
  };
  static readonly CallerRunsPolicy: RejectedExecutionHandler<unknown> = {
    rejectedExecution() {
      throw new RejectedExecutionException('CallerRunsPolicy：Node 无调用者线程，暂未实现');
    },
  };
  static readonly DiscardPolicy: RejectedExecutionHandler<unknown> = {
    rejectedExecution() {
      /* 静默丢弃 */
    },
  };
  static readonly DiscardOldestPolicy: RejectedExecutionHandler<unknown> = {
    rejectedExecution() {
      throw new RejectedExecutionException('DiscardOldestPolicy：暂未实现（需有界队列）');
    },
  };

  private readonly _workerFactory: WorkerFactory<W>;
  private readonly _workerClose: (worker: W) => void | Promise<void>;
  private readonly _workerClean?: (worker: W) => void | Promise<void>;
  private readonly _dispose?: () => void | Promise<void>;
  private readonly _rejectedHandler: RejectedExecutionHandler<W>;
  private readonly _allowCoreThreadTimeOut: boolean;
  private readonly _beforeExecute?: PoolExecutorOptions<W>['beforeExecute'];
  private readonly _afterExecute?: PoolExecutorOptions<W>['afterExecute'];
  private readonly _keepAliveMs: number;
  private readonly _workQueue: BlockingQueue<Task<W>>;
  /** 正在跑消费循环的 worker（_startLoop 幂等守卫，防双循环） */
  private readonly _looping = new Set<number>();
  /** 关门信号：唤醒挂在 take/poll 上的消费循环（对应 Java shutdown 对 idle worker 的 interrupt） */
  private readonly _gate: Promise<void>;
  private _openGate!: () => void; // 在构造函数的 Promise 执行器里赋值，TS 的 readonly/ definite-assignment 不认闭包

  private _corePoolSize: number;
  private _maximumPoolSize: number;

  private readonly _startup: Promise<void>;

  private _workers = new Map<number, Worker<W>>();
  private _jobs = new Map<Task<W>, Job<W>>();
  private _nextWorkerId = 1;
  private _runningCount = 0;
  private _opening = 0;

  private _shutdown = false;
  private _terminated = false;
  private _taskCount = 0;
  private _completedTaskCount = 0;
  private _terminationWaiters: (() => void)[] = [];

  constructor(opts: PoolExecutorOptions<W>) {
    this._workerFactory = opts.workerFactory;
    this._workerClose = opts.workerClose;
    this._workerClean = opts.workerClean;
    this._dispose = opts.dispose;
    this._corePoolSize = Math.max(0, Math.floor(opts.corePoolSize));
    this._maximumPoolSize = Math.max(0, opts.maximumPoolSize);
    this._keepAliveMs = opts.keepAliveMs;
    this._gate = new Promise<void>((resolve) => {
      this._openGate = resolve;
    });
    this._workQueue = opts.workQueue ?? new LinkedBlockingQueue<Task<W>>();
    this._rejectedHandler = opts.rejectedHandler ?? (PoolExecutor.AbortPolicy as RejectedExecutionHandler<W>);
    this._allowCoreThreadTimeOut = opts.allowCoreThreadTimeOut ?? false;
    this._beforeExecute = opts.beforeExecute;
    this._afterExecute = opts.afterExecute;

    // eager：构造即预热 corePoolSize 个 worker（prestartAllCoreThreads 语义）
    this._startup = this._start();
  }

  private async _start(): Promise<void> {
    await this._prestartAllCoreWorkers();
  }

  private async _prestartAllCoreWorkers(): Promise<void> {
    while (!this._shutdown && this._workers.size < this._corePoolSize) {
      try {
        const worker = await this._newWorker();
        this._startLoop(worker);
      } catch {
        break;
      }
    }
  }

  private async _newWorker(): Promise<Worker<W>> {
    const resource = await this._workerFactory();
    const worker = new Worker<W>(this._nextWorkerId++, resource);
    this._workers.set(worker.id, worker);
    return worker;
  }

  /** 让 worker 进入消费循环（幂等：已在循环里则不动） */
  private _startLoop(worker: Worker<W>): void {
    if (this._looping.has(worker.id)) return;
    this._looping.add(worker.id);
    void this._workerLoop(worker).finally(() => this._looping.delete(worker.id));
  }

  /**
   * 单个 worker 的消费循环——对应 Java worker 的 getTask → run 循环：
   * 空闲 worker 挂在 queue.take() 上等任务，提交时 offer 直接交接给它（Sync）或唤醒它（Linked）；
   * 溢出/allowCoreTimeout 的 worker 用 poll(keepAliveMs)，到点没任务就关自己（Java getTask 超时语义）。
   * 关门（shutdown*）用 _gate 唤醒：先把队列剩的任务收完再退（Java shutdown 的 drain 语义）。
   */
  private async _workerLoop(worker: Worker<W>): Promise<void> {
    for (;;) {
      if (this._shutdown) {
        const left = this._workQueue.poll();
        if (!left) return; // 队列空 → 优雅退出
        const job = this._jobs.get(left);
        if (job && job.state !== 'done') await this._runOnWorker(worker, job);
        continue;
      }
      const timed = this._allowCoreThreadTimeOut || this._workers.size > this._corePoolSize;
      // tagged union：gate/task 两种结局用判别联合，比 symbol 收窄可靠
      const taken = await Promise.race([
        (timed ? this._workQueue.poll(this._keepAliveMs) : this._workQueue.take()).then(
          (v) => ({ kind: 'task' as const, v }),
        ),
        this._gate.then(() => ({ kind: 'gate' as const })),
      ]);
      if (taken.kind === 'gate') continue; // 关门信号 → 顶部走 drain
      const task = taken.v;
      if (task === undefined) {
        // timed 且 keepAlive 内没等到任务 → 溢出 worker 自然退出
        if (timed) {
          await this._closeWorker(worker);
          return;
        }
        continue; // untimed 的 take 不会 undefined，防御分支
      }
      const job = this._jobs.get(task);
      if (!job || job.state === 'done') continue; // 任务已被取消
      await this._runOnWorker(worker, job);
    }
  }

  // —— 提交 ——

  submit<R>(task: Callable<R, W>): Future<R>;
  submit(task: Runnable<W>): Future<void>;
  submit<R>(fn: (worker: Worker<W>) => Promise<R>): Future<R>;
  submit(task: Task<W> | TaskFn<W>): Future<unknown> {
    this._checkNotShutdown();
    const normalized = normalizeTask(task);
    const future = new FutureImpl<unknown>();
    this._taskCount++;
    const job: Job<W> = { task: normalized, future, state: 'queued' };
    this._jobs.set(normalized, job);
    future._setCancelHook((m) => this._cancelJob(job, m));
    this._startup.then(
      () => this._dispatchNow(job),
      (e) => this._failJob(job, e),
    );
    return future;
  }

  /** fire-and-forget：不拿结果，异常由池子自己兜住 */
  execute(task: Runnable<W> | TaskFn<W>): void {
    this._checkNotShutdown();
    const normalized = normalizeTask(task);
    const future = new FutureImpl<unknown>((e) => {
      console.error('[Executor] execute 任务异常（fire-and-forget 兜底）:', e);
    });
    this._taskCount++;
    const job: Job<W> = { task: normalized, future, state: 'queued' };
    this._jobs.set(normalized, job);
    future._setCancelHook((m) => this._cancelJob(job, m));
    this._startup.then(
      () => this._dispatchNow(job),
      (e) => this._failJob(job, e),
    );
  }

  private _checkNotShutdown(): void {
    if (this._shutdown) throw new RejectedExecutionException('pool 已 shutdown，不再接受新任务');
  }

  /** 对应 ThreadPoolExecutor.execute 的四步：core 检查 → 入队（交接/缓冲）→ max 检查 → 拒绝 */
  private _dispatchNow(job: Job<W>): void {
    if (job.state === 'done') return;
    if (this._shutdown) {
      this._failJob(job, new RejectedExecutionException('pool 已 shutdown'));
      return;
    }
    // 1) worker 数 < corePoolSize → addWorker(firstTask)：开新 worker 直接跑
    if (this._workers.size + this._opening < this._corePoolSize) {
      void this._openAndRun(job);
      return;
    }
    // 2) 入队：Linked 缓冲并唤醒挂着的 take；Sync 交给挂起的消费者（无空闲则 false）
    if (this._workQueue.offer(job.task)) {
      job.state = 'queued';
      return;
    }
    // 3) 队列进不去，worker 数 < maximumPoolSize → addWorker(firstTask)
    if (this._workers.size + this._opening < this._maximumPoolSize) {
      void this._openAndRun(job);
      return;
    }
    // 4) 拒绝
    this._rejectJob(job);
  }

  private async _openAndRun(job: Job<W>): Promise<void> {
    this._opening++;
    try {
      const worker = await this._newWorker();
      this._opening--;
      await this._runOnWorker(worker, job);
    } catch (e) {
      this._opening--;
      this._failJob(job, e);
    }
  }

  private async _runOnWorker(worker: Worker<W>, job: Job<W>): Promise<void> {
    const { task, future } = job;
    worker.state = 'busy';
    job.state = 'running';
    job.workerId = worker.id;
    this._runningCount++;

    let error: unknown;
    try {
      await this._beforeExecute?.(worker, task);
      const result = await invoke(task, worker);
      await this._afterExecute?.(worker, task);
      future._resolve(result);
    } catch (e) {
      error = e;
      try {
        await this._afterExecute?.(worker, task, e);
      } catch {
        /* ignore */
      }
      future._reject(e);
    } finally {
      this._runningCount--;
      this._completedTaskCount++;
      worker.state = 'idle';
      try {
        await this._cleanWorker(worker);
      } catch {
        /* ignore */
      }
      // 归还：回到消费循环（首任务来自 _openAndRun 的 worker 此时才第一次入环；
      // 已在环里的由幂等守卫跳过）。溢出 worker 的 keepAlive 超时回收在循环顶部的 poll 里管。
      this._startLoop(worker);
      this._maybeTerminated();
    }
  }

  private async _cleanWorker(worker: Worker<W>): Promise<void> {
    if (this._workerClean) await this._workerClean(worker.resource);
  }

  private async _closeWorker(worker: Worker<W>): Promise<void> {
    this._workers.delete(worker.id);
    try {
      await this._workerClose(worker.resource);
    } catch {
      /* ignore */
    }
  }

  private _cancelJob(job: Job<W>, mayInterrupt: boolean): boolean {
    if (job.state === 'queued') {
      this._workQueue.remove(job.task);
      this._jobs.delete(job.task);
      job.state = 'done';
      return true;
    }
    if (job.state === 'running') {
      if (mayInterrupt) {
        const worker = job.workerId != null ? this._workers.get(job.workerId) : undefined;
        worker?.interrupt();
      }
      job.state = 'done';
      return true;
    }
    return false;
  }

  private _failJob(job: Job<W>, e: unknown): void {
    this._jobs.delete(job.task);
    if (job.state === 'done') return;
    job.state = 'done';
    job.future._reject(e);
  }

  private _rejectJob(job: Job<W>): void {
    this._jobs.delete(job.task);
    if (job.state === 'done') return;
    job.state = 'done';
    try {
      this._rejectedHandler.rejectedExecution(job.task, this);
      // 策略没抛（Discard 等）→ 任务没被执行，future 仍要 settle，避免 get() 挂起
      job.future._reject(new RejectedExecutionException('任务被拒绝'));
    } catch (e) {
      job.future._reject(e); // AbortPolicy 抛的异常
    }
  }

  // —— ExecutorService 全家 ——

  shutdown(): void {
    this._shutdown = true;
    this._openGate(); // 唤醒挂着的消费循环 → 顶部把队列 drain 完再退
    this._maybeTerminated();
  }

  shutdownNow(): Task<W>[] {
    this._shutdown = true;
    for (const worker of this._workers.values()) {
      if (worker.state !== 'idle') worker.interrupt();
    }
    const remaining = this._workQueue.toArray();
    this._workQueue.clear();
    for (const t of remaining) {
      const job = this._jobs.get(t);
      if (job) {
        job.state = 'done';
        job.future._markCancelled();
      }
    }
    this._jobs.clear();
    this._openGate(); // 队列已清空：挂着的循环醒来后直接退出
    this._maybeTerminated();
    return remaining;
  }

  awaitTermination(timeoutMs: number): Promise<boolean> {
    if (this._terminated) return Promise.resolve(true);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }, Math.max(0, timeoutMs));
      this._terminationWaiters.push(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
  }

  isShutdown(): boolean {
    return this._shutdown;
  }

  isTerminated(): boolean {
    return this._terminated;
  }

  async invokeAll<R>(tasks: Callable<R, W>[]): Promise<Future<R>[]> {
    const futures = tasks.map((t) => this.submit(t));
    await Promise.allSettled(futures.map((f) => f.get()));
    return futures;
  }

  async invokeAny<R>(tasks: Callable<R, W>[]): Promise<R> {
    const futures = tasks.map((t) => this.submit(t));
    try {
      return await Promise.any(futures.map((f) => f.get()));
    } finally {
      for (const f of futures) f.cancel(true);
    }
  }

  // —— 状态 ——

  getCorePoolSize(): number {
    return this._corePoolSize;
  }

  getMaximumPoolSize(): number {
    return this._maximumPoolSize;
  }

  getPoolSize(): number {
    return this._workers.size;
  }

  getActiveCount(): number {
    return this._runningCount;
  }

  getQueue(): Task<W>[] {
    return this._workQueue.toArray();
  }

  getCompletedTaskCount(): number {
    return this._completedTaskCount;
  }

  getTaskCount(): number {
    return this._taskCount;
  }

  // —— 运行时调整 ——

  setCorePoolSize(n: number): void {
    this._corePoolSize = Math.max(0, Math.floor(n));
    // 无需泵：已排队的任务由挂着的 worker 自取；core 上调后的新 worker 由下次提交的第 1 步开
  }

  setMaximumPoolSize(n: number): void {
    this._maximumPoolSize = Math.max(0, n);
  }

  async prestartCoreThread(): Promise<void> {
    await this._startup;
    if (this._workers.size < this._corePoolSize) {
      try {
        const worker = await this._newWorker();
        this._startLoop(worker);
      } catch {
        /* ignore */
      }
    }
  }

  async prestartAllCoreThreads(): Promise<void> {
    await this._startup;
    await this._prestartAllCoreWorkers();
  }

  /** manual 模式人工归还（非 Java 扩展）：归还后回到消费循环接活 */
  release(workerId: number): void {
    const worker = this._workers.get(workerId);
    if (!worker || worker.state !== 'manual') return;
    worker.state = 'idle';
    this._startLoop(worker); // 循环一直挂着没停过的话，幂等守卫直接返回
  }

  /** 兜底：强关所有 worker + 释放工厂持有的共享资源 */
  async close(): Promise<void> {
    this._shutdown = true;
    this._openGate(); // 先唤醒挂着的消费循环（随后同步清队列，醒来即退出）
    for (const worker of this._workers.values()) worker.interrupt();
    this._workQueue.clear();
    for (const job of this._jobs.values()) {
      job.state = 'done';
      job.future._markCancelled();
    }
    this._jobs.clear();
    const workers = [...this._workers.values()];
    this._workers.clear();
    await Promise.allSettled(workers.map((w) => Promise.resolve(this._workerClose(w.resource))));
    try {
      await this._dispose?.();
    } catch {
      /* ignore */
    }
    this._terminated = true;
    const ws = this._terminationWaiters;
    this._terminationWaiters = [];
    for (const w of ws) w();
  }

  private _maybeTerminated(): void {
    if (this._terminated || !this._shutdown) return;
    if (this._runningCount === 0 && this._workQueue.size() === 0) {
      this._terminated = true;
      const ws = this._terminationWaiters;
      this._terminationWaiters = [];
      for (const w of ws) w();
    }
  }
}
