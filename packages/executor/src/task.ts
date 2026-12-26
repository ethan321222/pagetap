import type { Worker } from './worker.js';

/** 对应 Java Callable<V>：跑完有返回值 */
export interface Callable<R, W> {
  call(worker: Worker<W>): Promise<R>;
}

/** 对应 Java Runnable：跑完无返回值 */
export interface Runnable<W> {
  run(worker: Worker<W>): Promise<void>;
}

/** 队列/回调里统一用的公共父类型（Java 里 Callable 会被包进 FutureTask 统一成 Runnable） */
export type Task<W> = Callable<unknown, W> | Runnable<W>;

/** 便捷形式：直接传一个函数（等价 { call: fn }） */
export type TaskFn<W> = (worker: Worker<W>) => Promise<unknown>;

export function isCallable<W>(task: Task<W>): task is Callable<unknown, W> {
  return typeof (task as Callable<unknown, W>).call === 'function';
}

/** 把「函数 / 对象」统一成 Task */
export function normalizeTask<W>(task: Task<W> | TaskFn<W>): Task<W> {
  if (typeof task === 'function') {
    return { call: task as Callable<unknown, W>['call'] } as Callable<unknown, W>;
  }
  return task;
}
