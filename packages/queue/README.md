# @pagetap/queue

并发队列原语与生产者-消费者消费端：零第三方依赖，仅用 Node 内置模块，API 对标 `java.util.concurrent`。

## API

| 导出 | 说明 |
| --- | --- |
| `ArrayBlockingQueue<T>` | 固定容量 FIFO 阻塞队列，容量构造期定死（≥1 的整数） |
| `LinkedBlockingQueue<T>` | FIFO 阻塞队列，默认无界，也可传容量变有界 |
| `SynchronousQueue<T>` | 零容量直接交接队列，不存元素，`size()` 恒 0 |
| `createConsumer<T>(opts)` | 挂载在队列上的消费端，`mode: 'loop'` 主进程闭包 / `mode: 'thread'` 单 worker 线程 |
| `Queue<T>` / `BlockingQueue<T>` | 同步与阻塞队列接口 |
| `ConsumerHandle` / `CreateConsumerOptions<T>` / `ErrHandler<T>` | 消费端句柄与配置类型 |

阻塞队列的 `put` / `take` 在满 / 空时挂起等待，`offer` / `poll` 同步试一把，另有带超时的 Promise 重载。
`createConsumer` 返回 `{ drain(), stop(), stopped }`；`drain()` 等队列清空与在途任务完成，`stop()` 收完尾货后退出。

```ts
import { ArrayBlockingQueue, createConsumer } from '@pagetap/queue';

const q = new ArrayBlockingQueue<Job>(100);
const consumer = createConsumer({
  queue: q,
  mode: 'loop',
  options: { onConsume: async (job) => { await handle(job); } },
});
await q.put(job);
await consumer.drain();
consumer.stop();
await consumer.stopped;
```

`thread` 模式的 handler 文件须 `export default` 一个函数，主线程逐条 `postMessage` 并等回执，保证串行按序。

## 开发

```bash
npm run build -w @pagetap/queue
npm run typecheck -w @pagetap/queue
npm run test -w @pagetap/queue
```
