/** 队列家族的两个接口——分层对应 java.util.concurrent.Queue / BlockingQueue */

/** 同步 FIFO 容器（对应 java.util.concurrent.Queue 的非阻塞面：谁取谁循环） */
export interface Queue<T> {
  /** 入队；满返回 false（对应 BlockingQueue.offer） */
  offer(item: T): boolean;
  /** 出队；空返回 undefined */
  poll(): T | undefined;
  peek(): T | undefined;
  size(): number;
  isEmpty(): boolean;
  clear(): void;
  remove(item: T): boolean;
  toArray(): T[];
}

/**
 * 阻塞队列（对应 java.util.concurrent.BlockingQueue）：
 * 同步的 offer/poll 语义不变，另加会挂起的 put/take 和带超时的重载。
 * 结构上满足 Queue<T>（offer 同步重载在），可当普通同步队列用。
 */
export interface BlockingQueue<T> {
  /** 满则挂起直到有位置；Java: BlockingQueue.put */
  put(item: T): Promise<void>;
  /** 空则挂起直到有货；Java: BlockingQueue.take */
  take(): Promise<T>;
  /** 满则不等、立即 false（同步）；Java: Queue.offer */
  offer(item: T): boolean;
  /** 最多等 timeoutMs：到点没位置 → false（不会入队）；Java: offer(E, long, TimeUnit) */
  offer(item: T, timeoutMs: number): Promise<boolean>;
  /** 空则不等、返回 undefined（同步）；Java: Queue.poll */
  poll(): T | undefined;
  /** 最多等 timeoutMs：到点没货 → undefined；Java: poll(long, TimeUnit) */
  poll(timeoutMs: number): Promise<T | undefined>;
  peek(): T | undefined;
  size(): number;
  isEmpty(): boolean;
  /** 剩余容量；Java: remainingCapacity（无界队列恒为 Infinity） */
  remainingCapacity(): number;
  clear(): void;
  remove(item: T): boolean;
  toArray(): T[];
}
