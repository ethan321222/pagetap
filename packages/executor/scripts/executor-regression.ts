/**
 * @pagetap/executor 通用任务执行器回归。
 *
 *   npm run test -w @pagetap/executor
 */
import {
  PoolExecutor, Executors,
  TimeoutException, CancellationException, RejectedExecutionException,
} from '../src/index.js';
import type { Task } from '../src/index.js';
import { SynchronousQueue } from '@pagetap/queue';

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main(): Promise<void> {
  // submit 返回值 + close 回收 worker
  {
    let created = 0;
    const closed: string[] = [];
    const pool = Executors.newSingleExecutor<string>({
      workerFactory: async () => `w${++created}`,
      workerClose: (w) => { closed.push(w); },
    });
    const r = await pool.submit({ call: async (w) => `got:${w.resource}` }).get();
    check('submit 返回任务结果', r === 'got:w1');
    check('worker 被创建一次', created === 1);
    await pool.close();
    check('close 回收 worker', closed.join(',') === 'w1');
  }

  // execute fire-and-forget
  {
    const done: string[] = [];
    const pool = Executors.newSingleExecutor<string>({
      workerFactory: async () => 'w',
      workerClose: async () => {},
    });
    pool.execute({ run: async (w) => { done.push(w.resource); } });
    await pool.awaitTermination(2000);
    check('execute fire-and-forget 跑完', done.join(',') === 'w');
    await pool.close();
  }

  // fixed pool 复用 worker（corePoolSize 个 worker 跑 N 个任务）
  {
    let created = 0;
    const pool = Executors.newFixedPool<string>(2, {
      workerFactory: async () => `w${++created}`,
      workerClose: async () => {},
    });
    const ids = await Promise.all([1, 2, 3, 4, 5, 6].map(() => pool.submit({ call: async (w) => w.id }).get()));
    check('fixed pool 复用 2 个 worker', created === 2 && ids.every((id) => id === 1 || id === 2));
    await pool.close();
  }

  // shutdown 把队列剩的任务 drain 完
  {
    const ran: number[] = [];
    const pool = Executors.newSingleExecutor<number>({
      workerFactory: async () => 0,
      workerClose: async () => {},
    });
    const f1 = pool.submit({ call: async () => { await new Promise((r) => setTimeout(r, 100)); ran.push(1); return 1; } });
    const f2 = pool.submit({ call: async () => { ran.push(2); return 2; } });
    const f3 = pool.submit({ call: async () => { ran.push(3); return 3; } });
    // 等 f1 上跑（worker 被占、f2/f3 已入队）后再关，验证 drain
    await new Promise((r) => setTimeout(r, 20));
    pool.shutdown();
    await Promise.all([f1.get(), f2.get(), f3.get()]);
    await pool.awaitTermination(1000);
    check('shutdown 后队列任务仍 drain 并终止', ran.join(',') === '1,2,3' && pool.isTerminated());
  }

  // 无容量 + AbortPolicy 直接拒绝
  {
    const pool = new PoolExecutor<string>({
      workerFactory: async () => 'w',
      workerClose: async () => {},
      corePoolSize: 0,
      maximumPoolSize: 0,
      keepAliveMs: 60_000,
      workQueue: new SynchronousQueue<Task<string>>(),
    });
    let rejected = false;
    try {
      await pool.submit({ call: async () => 'x' }).get();
    } catch (e) {
      rejected = e instanceof RejectedExecutionException;
    }
    check('AbortPolicy 无容量直接拒绝', rejected);
    await pool.close();
  }

  // 取消排队中的任务
  {
    const pool = Executors.newSingleExecutor<string>({
      workerFactory: async () => 'w',
      workerClose: async () => {},
    });
    const f1 = pool.submit({ call: async () => { await new Promise((r) => setTimeout(r, 100)); return '1'; } });
    const f2 = pool.submit({ call: async () => '2' });
    check('cancel 排队任务返回 true', f2.cancel(true));
    let cancelled = false;
    try {
      await f2.get();
    } catch (e) {
      cancelled = e instanceof CancellationException;
    }
    check('被取消任务 get 抛 CancellationException', cancelled);
    await f1.get();
    await pool.close();
  }

  // get 超时
  {
    const pool = Executors.newSingleExecutor<string>({
      workerFactory: async () => 'w',
      workerClose: async () => {},
    });
    const f = pool.submit({ call: async () => { await new Promise((r) => setTimeout(r, 300)); return 'x'; } });
    let timedOut = false;
    try {
      await f.get(30);
    } catch (e) {
      timedOut = e instanceof TimeoutException;
    }
    check('get 超时抛 TimeoutException', timedOut);
    await pool.close();
  }

  console.log(`结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
