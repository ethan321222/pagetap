/**
 * 零容量直接交接队列（对应 java.util.concurrent.SynchronousQueue）。
 *
 * 原理：货**不进数组**——生产者和消费者面对面交接：
 *   offer/put 找到挂起的消费者 → 当场把货塞给他 → true/返回
 *   take/poll 找到挂起的生产者 → 当场取走他的货并放行他
 *   谁先来谁挂起等对面（put/take 可挂起；offer/poll 同步试一把）
 * 所以 size 恒 0、peek 恒 undefined、remainingCapacity 恒 0——没有「存着的货」。
 *
 * 用途对位 Java：Executors.newCachedThreadPool 的任务队列——
 * 「有空闲 worker 才用，否则新建」（offer 无等待者 → false → 调用方走新建分支）。
 */
import type { BlockingQueue } from './types.js';

export class SynchronousQueue<T> implements BlockingQueue<T> {
  /** 挂起的消费者：收到货时被调用（resolve 自己的 take） */
  private takeWait: Array<(item: T) => void> = [];
  /** 挂起的生产者：手里有货，等消费者来取 */
  private putWait: Array<{ item: T; resolve: () => void }> = [];

  offer(item: T): boolean;
  offer(item: T, timeoutMs: number): Promise<boolean>;
  offer(item: T, timeoutMs?: number): boolean | Promise<boolean> {
    const taker = this.takeWait.shift();
    if (taker) {
      taker(item); // 直接交接
      return true;
    }
    if (timeoutMs === undefined) return false;
    // 没有等待的消费者 → 挂起登记自己，等一个消费者（超时则离场、不交货）
    return new Promise<boolean>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const entry = { item, resolve: () => { clearTimeout(timer); resolve(true); } };
      timer = setTimeout(() => {
        const i = this.putWait.indexOf(entry);
        if (i >= 0) this.putWait.splice(i, 1);
        resolve(false);
      }, timeoutMs);
      this.putWait.push(entry);
    });
  }

  async put(item: T): Promise<void> {
    const taker = this.takeWait.shift();
    if (taker) {
      taker(item);
      return;
    }
    await new Promise<void>((resolve) => this.putWait.push({ item, resolve }));
  }

  async take(): Promise<T> {
    const producer = this.putWait.shift();
    if (producer) {
      producer.resolve(); // 放行生产者
      return producer.item;
    }
    return new Promise<T>((resolve) => this.takeWait.push(resolve));
  }

  poll(): T | undefined;
  poll(timeoutMs: number): Promise<T | undefined>;
  poll(timeoutMs?: number): T | undefined | Promise<T | undefined> {
    const producer = this.putWait.shift();
    if (producer) {
      producer.resolve();
      return producer.item;
    }
    if (timeoutMs === undefined) return undefined;
    // 没有挂起的生产者 → 挂起登记自己，等一个生产者（超时则离场）
    return new Promise<T | undefined>((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      const entry = (v: T): void => {
        clearTimeout(timer);
        resolve(v);
      };
      timer = setTimeout(() => {
        const i = this.takeWait.indexOf(entry);
        if (i >= 0) this.takeWait.splice(i, 1);
        resolve(undefined);
      }, timeoutMs);
      this.takeWait.push(entry);
    });
  }

  peek(): T | undefined {
    return undefined;
  }

  size(): number {
    return 0;
  }

  isEmpty(): boolean {
    return true;
  }

  remainingCapacity(): number {
    return 0;
  }

  /** 交接型队列没有内部存货；等价于把「正挂着等交接的生产者」的货取出来丢掉 */
  clear(): void {
    while (this.poll() !== undefined) {
      /* 丢弃 */
    }
  }

  remove(_item: T): boolean {
    return false; // 从不持有元素
  }

  toArray(): T[] {
    return [];
  }
}
