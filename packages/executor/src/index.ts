/** @pagetap/executor 统一出口：通用任务执行器（ThreadPoolExecutor 式 worker 池）。 */
export { PoolExecutor } from './executor.js';
export type { PoolExecutorOptions, WorkerFactory } from './executor.js';
export { Executors } from './executors.js';
export type { ExecutorFactoryOptions } from './executors.js';
export { Worker } from './worker.js';
export type { WorkerState } from './worker.js';
export { TimeoutException, CancellationException } from './future.js';
export type { Future } from './future.js';
export type { Callable, Runnable, Task, TaskFn } from './task.js';
export { RejectedExecutionException } from './rejected.js';
export type { RejectedExecutionHandler } from './rejected.js';
