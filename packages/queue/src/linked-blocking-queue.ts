/**
 * FIFO 阻塞队列，**默认无界**（对应 java.util.concurrent.LinkedBlockingQueue：
 * Java 默认 capacity = Integer.MAX_VALUE，可传参变有界）。
 * 阻塞面与 ArrayBlockingQueue 完全一致（共享 ./base-blocking-queue.ts）。
 * 用途对位 Java：线程池的任务缓冲——Executors 工厂的 single/fixed 池都用它。
 */
import { BaseBlockingQueue } from './base-blocking-queue.js';

export class LinkedBlockingQueue<T> extends BaseBlockingQueue<T> {
  /** capacity 不传 = 无界（对应 Java 默认）；传则必须是 ≥1 的整数 */
  constructor(capacity: number = Infinity) {
    if (capacity !== Infinity && (!Number.isInteger(capacity) || capacity < 1)) {
      throw new Error(`LinkedBlockingQueue: capacity 必须是 ≥1 的整数或 Infinity（收到 ${capacity}）`);
    }
    super(capacity);
  }
}
