/**
 * 阻塞队列的共享实现（内部基类，不对外导出）——Array / Linked 两个类只差容量规则：
 *   ArrayBlockingQueue  容量必须是 ≥1 的整数（Java 同，固定数组）
 *   LinkedBlockingQueue 容量可为 Infinity = 无界（Java 默认 Integer.MAX_VALUE）
 *
 * Node 说明：Java 里 Linked 是链表、Array 是定长数组，可观察差异在容量语义；
 * Node 数组 shift 足够快，两者共用同一份实现，差异只保留在构造校验上。
 * 阻塞机制见 ./park.ts（两名单 + while 重查）。
 */
import type { BlockingQueue } from './types.js';
import { park, type WaiterList } from './park.js';

export abstract class BaseBlockingQueue<T> implements BlockingQueue<T> {
  protected items: T[] = [];
  /** 等空位的 put 者名单（FIFO） */
  protected spaceWait: WaiterList = [];
  /** 等货的 take 者名单（FIFO） */
  protected itemWait: WaiterList = [];

  protected constructor(protected readonly capacity: number) {}

  async put(item: T): Promise<void> {
    while (this.items.length >= this.capacity) {
      await park(this.spaceWait);
    }
    this.items.push(item);
    this.itemWait.shift()?.();
  }

  async take(): Promise<T> {
    while (this.items.length === 0) {
      await park(this.itemWait);
    }
    const item = this.items.shift()!;
    this.spaceWait.shift()?.();
    return item;
  }

  offer(item: T): boolean;
  offer(item: T, timeoutMs: number): Promise<boolean>;
  offer(item: T, timeoutMs?: number): boolean | Promise<boolean> {
    if (timeoutMs === undefined) {
      if (this.items.length >= this.capacity) return false;
      this.items.push(item);
      this.itemWait.shift()?.();
      return true;
    }
    return this.putUntil(item, timeoutMs);
  }

  /** 带超时的 put：总时长以 deadline 为准（中途被唤醒但位被抢走，继续等到点） */
  private async putUntil(item: T, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.items.length >= this.capacity) {
      const remain = deadline - Date.now();
      if (remain <= 0) return false;
      if (!(await park(this.spaceWait, remain))) return false;
    }
    this.items.push(item);
    this.itemWait.shift()?.();
    return true;
  }

  poll(): T | undefined;
  poll(timeoutMs: number): Promise<T | undefined>;
  poll(timeoutMs?: number): T | undefined | Promise<T | undefined> {
    if (timeoutMs === undefined) {
      if (this.items.length === 0) return undefined;
      const item = this.items.shift()!;
      this.spaceWait.shift()?.();
      return item;
    }
    return this.takeUntil(timeoutMs);
  }

  private async takeUntil(timeoutMs: number): Promise<T | undefined> {
    const deadline = Date.now() + timeoutMs;
    while (this.items.length === 0) {
      const remain = deadline - Date.now();
      if (remain <= 0) return undefined;
      if (!(await park(this.itemWait, remain))) return undefined;
    }
    const item = this.items.shift()!;
    this.spaceWait.shift()?.();
    return item;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  size(): number {
    return this.items.length;
  }

  isEmpty(): boolean {
    return this.items.length === 0;
  }

  remainingCapacity(): number {
    return this.capacity - this.items.length;
  }

  clear(): void {
    const freed = this.items.length;
    this.items.length = 0;
    // 每腾出一个位唤醒一个等位的 put 者（他们醒来 while 重查）
    for (let i = 0; i < freed; i++) {
      if (!this.spaceWait.shift()) break;
    }
  }

  remove(item: T): boolean {
    const i = this.items.indexOf(item);
    if (i < 0) return false;
    this.items.splice(i, 1);
    this.spaceWait.shift()?.();
    return true;
  }

  toArray(): T[] {
    return [...this.items];
  }
}
