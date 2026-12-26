/** 对应 java.util.concurrent.TimeoutException */
export class TimeoutException extends Error {
  constructor(message = '任务执行超时') {
    super(message);
    this.name = 'TimeoutException';
  }
}

/** 对应 java.util.concurrent.CancellationException */
export class CancellationException extends Error {
  constructor(message = '任务已取消') {
    super(message);
    this.name = 'CancellationException';
  }
}

/** 对应 java.util.concurrent.Future<V> */
export interface Future<R> {
  /** 阻塞等结果（Node 里就是 await） */
  get(): Promise<R>;
  /** 超时抛 TimeoutException */
  get(timeoutMs: number): Promise<R>;
  cancel(mayInterruptIfRunning?: boolean): boolean;
  isDone(): boolean;
  isCancelled(): boolean;
}

/** 内部实现：executor 构造，不对外导出 */
export class FutureImpl<R> implements Future<R> {
  private _promise: Promise<R>;
  private _resolveFn!: (v: R) => void;
  private _rejectFn!: (e: unknown) => void;
  private _done = false;
  private _cancelled = false;
  private _cancelHook: ((mayInterrupt: boolean) => boolean) | null = null;

  constructor(onError?: (e: unknown) => void) {
    this._promise = new Promise<R>((res, rej) => {
      this._resolveFn = res;
      this._rejectFn = rej;
    });
    // 兜底：至少挂一个 handler，避免无人 get() 时 unhandledRejection；
    // submit 的 get() 仍能正常 await 到同一个 rejection（多 handler 不影响）。
    this._promise.catch((e) => {
      try {
        onError?.(e);
      } catch {
        /* ignore */
      }
    });
  }

  get(timeoutMs?: number): Promise<R> {
    if (timeoutMs === undefined) return this._promise;
    return this._withTimeout(timeoutMs);
  }

  private _withTimeout(timeoutMs: number): Promise<R> {
    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new TimeoutException(`任务超时 ${timeoutMs}ms`));
      }, Math.max(0, timeoutMs));
      this._promise.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  cancel(mayInterruptIfRunning = true): boolean {
    if (this._done) return false;
    const ok = this._cancelHook?.(mayInterruptIfRunning) ?? false;
    if (ok) {
      this._cancelled = true;
      this._done = true;
      this._rejectFn(new CancellationException());
    }
    return ok;
  }

  isDone(): boolean {
    return this._done;
  }

  isCancelled(): boolean {
    return this._cancelled;
  }

  // —— executor 内部用 ——
  _setCancelHook(fn: (mayInterrupt: boolean) => boolean): void {
    this._cancelHook = fn;
  }

  _resolve(v: R): void {
    if (this._done) return;
    this._done = true;
    this._resolveFn(v);
  }

  _reject(e: unknown): void {
    if (this._done) return;
    this._done = true;
    this._rejectFn(e);
  }

  _markCancelled(): boolean {
    if (this._done) return false;
    this._cancelled = true;
    this._done = true;
    this._rejectFn(new CancellationException());
    return true;
  }
}
