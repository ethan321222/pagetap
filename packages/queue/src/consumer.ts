/**
 * 生产者-消费者模式的消费端：一个工厂，两种执行环境（createConsumer）。
 *
 * 分工（Java 里这就是「一个线程跑 take 循环」的惯用法，没有对应类——属 Node 模式抽取）：
 *   生产者 = 调用方手里的队列（queue.put / offer），数据入口一直在那，consumer 不长 push；
 *   消费端 = 本工厂：挂在队列上无限取货执行，直到 stop。
 *
 * 两种模式共用同一个循环本体（take → run → 记账 → 收尾），只差 run 的实现：
 *   loop   主进程异步循环，onConsume 闭包直接跑——I/O 型消费（写库、下载）用这个。
 *   thread 单个 worker 线程执行——同步 CPU 重活（大 JSON 解析、压缩）会卡 event loop 时用这个。
 *          闭包过不了线程，所以 handler 定义在 worker 文件里（export default）；
 *          主线程只做 take → postMessage → 等回执的桥。单线程串行 + 逐条等回执 = 回执天然按序，
 *          drain/stop 账本与 loop 完全同一套（桥在主线程）。
 *
 * 非法组合编译期拦截：mode 与 options 是嵌套联合——
 * loop 必须有 onConsume（缺了编译不过）、thread 必须有 workerFile（带了 onConsume 编译不过）。
 * onError 顶层唯一：消费失败（loop 里抛的 / worker 回执报的）走同一个口子。
 */
import { Worker } from 'node:worker_threads';
import path from 'node:path';
import type { BlockingQueue } from './types.js';

export type ErrHandler<T> = (err: unknown, item: T) => void;

export interface ConsumerHandle {
  /** 等队列清空 + 在途那条执行完（到调用时刻已入队的全部） */
  drain(): Promise<void>;
  /** 停止消费：已入队的收完尾货后循环退出（thread 模式随后关掉 worker） */
  stop(): void;
  /** 退出信号：stop 且收完尾货后 resolve */
  readonly stopped: Promise<void>;
}

export type CreateConsumerOptions<T> =
  | {
      queue: BlockingQueue<T>;
      mode: 'loop';
      onError?: ErrHandler<T>;
      options: { onConsume: (item: T) => void | Promise<void> };
    }
  | {
      queue: BlockingQueue<T>;
      mode: 'thread';
      onError?: ErrHandler<T>;
      options: { workerFile: string; workerData?: unknown };
    };

/**
 * 消费循环本体（两模式共享）：take → runItem → 记账。
 * drain 账本 = 队列剩余 + 在途标志；stop 用信号门唤醒挂起的 take，
 * 醒来把队列剩货 poll 完再退（与 executor 关门 drain 同一套设计语言）。
 */
function buildConsumer<T>(
  queue: BlockingQueue<T>,
  runItem: (item: T) => Promise<void>,
  onError: ErrHandler<T> | undefined,
  afterStop?: () => Promise<void>,
): ConsumerHandle {
  let busy = false; // 在途一条（take 出来、还没执行完）
  let stopping = false;
  const idleWait: Array<() => void> = [];
  const wakeIdle = (): void => {
    if (queue.size() === 0 && !busy) {
      for (const r of idleWait.splice(0)) r();
    }
  };
  let fireStop!: () => void;
  const stopSignal = new Promise<void>((resolve) => {
    fireStop = resolve;
  });

  const consume = async (item: T): Promise<void> => {
    busy = true;
    try {
      await runItem(item);
    } catch (e) {
      onError?.(e, item);
    } finally {
      busy = false;
      wakeIdle();
    }
  };

  const stopped = (async () => {
    for (;;) {
      if (stopping) {
        const left = queue.poll();
        if (!left) break; // 尾货收完 → 退出
        await consume(left);
        continue;
      }
      const r = await Promise.race([
        queue.take().then((v) => ({ k: 'item' as const, v })),
        stopSignal.then(() => ({ k: 'stop' as const })),
      ]);
      if (r.k === 'stop') {
        stopping = true;
        continue;
      }
      await consume(r.v);
    }
    await afterStop?.();
  })();

  return {
    async drain(): Promise<void> {
      while (queue.size() > 0 || busy) {
        await new Promise<void>((resolve) => idleWait.push(resolve));
      }
    },
    stop(): void {
      fireStop();
    },
    stopped,
  };
}

/**
 * 创建消费端。
 *
 *   // loop：主进程闭包循环
 *   const c = createConsumer({
 *     queue, mode: 'loop',
 *     options: { onConsume: async (job) => { await write(job); } },
 *     onError: (e, job) => log.error(e),
 *   });
 *   queue.put(job);        // 生产者照常往队列里放
 *   await c.drain();
 *   c.stop(); await c.stopped;
 *
 *   // thread：单 worker 线程（handler 在 worker 文件里 export default）
 *   const c = createConsumer({
 *     queue, mode: 'thread',
 *     options: { workerFile: 'workers/heavy.ts', workerData: { quality: 90 } },
 *   });
 */
export function createConsumer<T>(opts: CreateConsumerOptions<T>): ConsumerHandle {
  if (opts.mode === 'loop') {
    const { onConsume } = opts.options;
    return buildConsumer(
      opts.queue,
      (item) => Promise.resolve(onConsume(item)),
      opts.onError,
    );
  }

  // thread 模式：主线程桥 = take → postMessage → 等回执（单 worker、串行、按序）
  const { workerFile, workerData } = opts.options;
  // 源码用 tsx 直接跑时加载 .ts，编译产物 dist 下加载 .js
  const workerUrl = new URL(
    import.meta.url.endsWith('.ts') ? './consumer-worker.ts' : './consumer-worker.js',
    import.meta.url,
  );
  const worker = new Worker(workerUrl, {
    workerData: { handlerFile: path.resolve(workerFile), userData: workerData },
  });
  let broken: Error | null = null; // worker 崩了之后所有后续 run 直接失败
  let settle: { resolve: () => void; reject: (e: Error) => void } | null = null;
  worker.on('message', (msg: { ok: boolean; error?: string }) => {
    const s = settle;
    settle = null;
    if (!s) return;
    if (msg.ok) s.resolve();
    else s.reject(new Error(msg.error ?? 'worker 内 handler 抛错'));
  });
  worker.on('error', (e) => {
    broken = e instanceof Error ? e : new Error(String(e));
    settle?.reject(broken);
    settle = null;
  });
  worker.on('exit', (code) => {
    if (code !== 0 && !broken) {
      broken = new Error(`consumer worker 异常退出（code=${code}）`);
      settle?.reject(broken);
      settle = null;
    }
  });

  const runItem = (item: T): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (broken) {
        reject(broken);
        return;
      }
      settle = { resolve, reject };
      worker.postMessage(item);
    });

  return buildConsumer(opts.queue, runItem, opts.onError, async () => {
    await worker.terminate();
  });
}
