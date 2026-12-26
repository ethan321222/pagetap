/**
 * @pagetap/queue 阻塞队列与消费端回归。
 *
 *   npm run test -w @pagetap/queue
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ArrayBlockingQueue, LinkedBlockingQueue, SynchronousQueue, createConsumer,
} from '../src/index.js';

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
  // ArrayBlockingQueue
  let badCapacity = false;
  try { new ArrayBlockingQueue<number>(0); } catch { badCapacity = true; }
  check('ArrayBlockingQueue 容量必须 >=1', badCapacity);

  const q = new ArrayBlockingQueue<number>(1);
  check('ArrayBlockingQueue 同步 offer / poll / peek',
    q.offer(1) && q.peek() === 1 && q.size() === 1 &&
    !q.offer(2) && q.poll() === 1 && q.isEmpty() && q.poll() === undefined);

  const pendingPut = q.put(10);
  const pendingPut2 = q.put(20);
  check('ArrayBlockingQueue put 满时挂起', q.size() === 1);
  check('ArrayBlockingQueue take 唤醒等待的 put', await q.take() === 10);
  await pendingPut;
  check('ArrayBlockingQueue FIFO 交接', await q.take() === 20);
  await pendingPut2;

  check('ArrayBlockingQueue offer/poll 超时返回 false/undefined',
    await q.offer(99, 20) === true && await q.offer(100, 20) === false &&
    await q.poll(20) === 99 && await q.poll(20) === undefined);

  const q2 = new ArrayBlockingQueue<number>(5);
  q2.offer(1); q2.offer(2); q2.offer(3);
  check('ArrayBlockingQueue remove / clear / toArray',
    q2.remove(2) && q2.toArray().join(',') === '1,3' &&
    q2.remainingCapacity() === 3 && (q2.clear(), q2.size() === 0));

  // LinkedBlockingQueue
  const unbounded = new LinkedBlockingQueue<number>();
  check('LinkedBlockingQueue 默认无界', unbounded.remainingCapacity() === Infinity);
  for (let i = 0; i < 100; i++) unbounded.offer(i);
  check('LinkedBlockingQueue 无界入队 100 条', unbounded.size() === 100);
  let badUnbounded = false;
  try { new LinkedBlockingQueue<number>(-1); } catch { badUnbounded = true; }
  check('LinkedBlockingQueue 有界校验', badUnbounded && new LinkedBlockingQueue<number>(3).remainingCapacity() === 3);

  // SynchronousQueue
  const sync = new SynchronousQueue<string>();
  check('SynchronousQueue 无等待消费者时 offer false、size 恒 0',
    sync.offer('a') === false && sync.size() === 0 && sync.peek() === undefined && sync.isEmpty());
  const taken = sync.take();
  check('SynchronousQueue 零容量直接交接', sync.offer('b') === true && await taken === 'b' && sync.size() === 0);
  const put = sync.put('c');
  check('SynchronousQueue take 取走挂起生产者的货', await sync.take() === 'c');
  await put;

  // createConsumer loop 模式
  const loopQ = new ArrayBlockingQueue<number>(10);
  const consumed: number[] = [];
  const errors: number[] = [];
  const loopConsumer = createConsumer({
    queue: loopQ,
    mode: 'loop',
    onError: (_err, item) => errors.push(item),
    options: {
      onConsume: async (item) => {
        consumed.push(item);
        if (item === 2) throw new Error('boom');
      },
    },
  });
  for (const n of [1, 2, 3]) await loopQ.put(n);
  await loopConsumer.drain();
  check('createConsumer loop 顺序消费、错误隔离、drain',
    consumed.join(',') === '1,2,3' && errors.join(',') === '2');
  loopConsumer.stop();
  await loopConsumer.stopped;
  check('createConsumer stop 后 stopped resolve', true);

  // createConsumer thread 模式
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-queue-'));
  try {
    const handlerFile = path.join(tmpDir, 'handler.mjs');
    const outFile = path.join(tmpDir, 'out.txt');
    fs.writeFileSync(handlerFile, `
import fs from 'node:fs';
export default async (item, data) => {
  fs.appendFileSync(data.outFile, String(item) + '\\n');
};
`);
    const threadQ = new ArrayBlockingQueue<number>(10);
    const threadConsumer = createConsumer({
      queue: threadQ,
      mode: 'thread',
      options: { workerFile: handlerFile, workerData: { outFile } },
    });
    for (const n of [7, 8, 9]) await threadQ.put(n);
    await threadConsumer.drain();
    threadConsumer.stop();
    await threadConsumer.stopped;
    check('createConsumer thread worker 串行消费',
      fs.readFileSync(outFile, 'utf8').trim().split(/\r?\n/).join(',') === '7,8,9');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
