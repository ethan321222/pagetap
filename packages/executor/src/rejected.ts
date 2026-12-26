import type { PoolExecutor } from './executor.js';
import type { Task } from './task.js';

/** 对应 java.util.concurrent.RejectedExecutionException */
export class RejectedExecutionException extends Error {
  constructor(message = '任务被拒绝') {
    super(message);
    this.name = 'RejectedExecutionException';
  }
}

/** 对应 java.util.concurrent.RejectedExecutionHandler */
export interface RejectedExecutionHandler<W> {
  rejectedExecution(task: Task<W>, executor: PoolExecutor<W>): void;
}
