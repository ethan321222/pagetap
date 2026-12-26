import { PoolExecutor } from './executor.js';
import type { PoolExecutorOptions } from './executor.js';
import { LinkedBlockingQueue, SynchronousQueue } from '@pagetap/queue';
import type { Task } from './task.js';

export type ExecutorFactoryOptions<W> = Omit<
  PoolExecutorOptions<W>,
  'corePoolSize' | 'maximumPoolSize' | 'keepAliveMs'
> & {
  keepAliveMs?: number;
};

/** 对应 java.util.concurrent.Executors */
export class Executors {
  static newSingleExecutor<W>(opts: ExecutorFactoryOptions<W>): PoolExecutor<W> {
    return new PoolExecutor<W>({
      ...opts,
      corePoolSize: 1,
      maximumPoolSize: 1,
      keepAliveMs: opts.keepAliveMs ?? 60_000,
      workQueue: opts.workQueue ?? new LinkedBlockingQueue<Task<W>>(),
    });
  }

  static newFixedPool<W>(n: number, opts: ExecutorFactoryOptions<W>): PoolExecutor<W> {
    if (n < 1) throw new Error(`newFixedPool 需要 n >= 1，收到 ${n}`);
    return new PoolExecutor<W>({
      ...opts,
      corePoolSize: n,
      maximumPoolSize: n,
      keepAliveMs: opts.keepAliveMs ?? 60_000,
      workQueue: opts.workQueue ?? new LinkedBlockingQueue<Task<W>>(),
    });
  }

  static newCachedPool<W>(opts: ExecutorFactoryOptions<W>): PoolExecutor<W> {
    return new PoolExecutor<W>({
      ...opts,
      corePoolSize: 0,
      maximumPoolSize: Infinity,
      keepAliveMs: opts.keepAliveMs ?? 60_000,
      // SynchronousQueue 直接交接：有挂起的空闲 worker 才 offer 成功（复用），
      // 没有 → false → 走「开新 worker」分支——正是 Java newCachedThreadPool 的语义
      workQueue: opts.workQueue ?? new SynchronousQueue<Task<W>>(),
    });
  }
}
