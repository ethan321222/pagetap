/** 固定容量 FIFO 阻塞队列（对应 java.util.concurrent.ArrayBlockingQueue，容量构造期定死） */
import { BaseBlockingQueue } from './base-blocking-queue.js';

export class ArrayBlockingQueue<T> extends BaseBlockingQueue<T> {
  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error(`ArrayBlockingQueue: capacity 必须是 ≥1 的整数（收到 ${capacity}）`);
    }
    super(capacity);
  }
}
