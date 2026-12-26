/**
 * 队列家族——照抄 java.util.concurrent，不加 Java 没有的字段/方法。
 *
 * 【怎么选】
 *  - ArrayBlockingQueue   固定容量（构造期定死，Java 同）：put/take 满/空时 await 挂起等对面，
 *                         offer/poll 同步试一把，另有带超时重载。适合「慢消费者 + 要背压不丢」
 *                         的通道（写库、下载）。
 *  - LinkedBlockingQueue  默认无界（capacity = Infinity，对应 Java 默认 Integer.MAX_VALUE，
 *                         也可传参变有界），阻塞面与 Array 完全一致。适合给执行器当任务缓冲——
 *                         Java 线程池（Executors.single/fixed）的正主。
 *  - SynchronousQueue      零容量直接交接：货不进数组，生产者消费者面对面交接；
 *                         offer 有等待的消费者才 true。适合 cached 池「有空闲才用，否则新建」。
 *
 * 【为什么 Java 没有「有界 + 纯非阻塞」的独立类】不是不需要，是三头都有正主：
 * ArrayBlockingQueue.offer/poll 就是这个能力（阻塞机构不调用不花钱）；无界的那头有
 * ConcurrentLinkedQueue；「满了拒绝」走 Executor 的 RejectedExecutionHandler。
 * Node 里同步 boolean 的 API 形态是独立使用面（热路径不沾 await），所以阻塞类的
 * offer/poll 保持同步重载、与带超时的 Promise 版并存。
 *
 * 【消费端】createConsumer({ queue, mode, onError?, options })——模式层的生产者-消费者：
 * loop = 主进程闭包无限循环（I/O 型消费），thread = 单 worker 线程（CPU 重活），
 * 见 ./consumer.ts。生产者照常往注入的那个 queue 里 put/offer，数据入口不经过 consumer。
 *
 * 【阻塞原理】Array / Linked 共享 ./park.ts：两个等待者名单（FIFO）+ while 重查——
 * put 满 → 挂进 spaceWait；进数组后唤醒一个等货的。take 空 → 挂进 itemWait；
 * 出数组后唤醒一个等位的。单线程无需锁；每次只唤醒一个；超时者从名单摘掉（无幽灵唤醒）。
 * SynchronousQueue 不走数组也不走 park：见其文件头的交接原理。
 *
 * 【用法】
 *   // 背压通道（生产者-消费者）：
 *   const a = new ArrayBlockingQueue<Job>(100);
 *   await a.put(job);                        // 生产端：满则挂起等消费
 *   for (;;) { const j = await a.take(); }   // 消费端：空则挂起等生产
 *   await a.offer(job, 500);                 // 最多等 500ms → false（不入队）
 *
 *   // 执行器任务缓冲（默认无界，offer 同步不挡路）：
 *   const b = new LinkedBlockingQueue<Job>();
 *   b.offer(job); // 无界恒 true；有界变体满了才 false
 *
 *   // 直接交接（cached 池语义）：
 *   const c = new SynchronousQueue<Job>();
 *   c.offer(job); // false = 没有空闲消费者 → 调用方自己新建
 */
export type { Queue, BlockingQueue } from './types.js';
export { ArrayBlockingQueue } from './array-blocking-queue.js';
export { LinkedBlockingQueue } from './linked-blocking-queue.js';
export { SynchronousQueue } from './synchronous-queue.js';
export { createConsumer } from './consumer.js';
export type { ConsumerHandle, CreateConsumerOptions, ErrHandler } from './consumer.js';
