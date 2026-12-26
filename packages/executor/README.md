# @pagetap/executor

通用任务执行器——把 `java.util.concurrent.ThreadPoolExecutor` 的「线程」换成「任意可复用资源 `W`」，
架在 [`@pagetap/queue`](../queue/README.md) 的阻塞队列之上。零浏览器依赖。

## API

| 导出 | 说明 |
| --- | --- |
| `PoolExecutor<W>` | 线程池本体：core/max/keepAlive、shutdown drain、`submit`/`execute`/`invokeAll`/`invokeAny`、拒绝策略 |
| `Executors` | 工厂：`newSingleExecutor` / `newFixedPool(n)` / `newCachedPool` |
| `Worker<W>` | worker 包装（id + resource + state + 协作式中断标志） |
| `Future<R>` / `TimeoutException` / `CancellationException` | 任务的取消 / 超时 / 结果 |
| `RejectedExecutionHandler<W>` / `RejectedExecutionException` | 拒绝策略 |

## 用法

```ts
import { Executors } from '@pagetap/executor';

const pool = Executors.newFixedPool<MyConn>(4, {
  workerFactory: async () => createConn(),   // 开一个可复用资源
  workerClose: async (conn) => conn.close(), // 销毁
  workerClean: async (conn) => conn.reset(), // 任务之间重置（可选）
});

const result = await pool.submit({
  call: async (worker) => doWork(worker.resource), // worker.resource 即 MyConn
}).get();

await pool.close();
```

## 开发

```bash
npm run build -w @pagetap/executor
npm run typecheck -w @pagetap/executor
npm run test -w @pagetap/executor
```
