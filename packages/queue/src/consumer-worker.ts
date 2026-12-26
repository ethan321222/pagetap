/**
 * createConsumer thread 模式的 worker 端引导（内部文件，不对外导出）。
 *
 * 职责：加载用户指定的 handler 文件（export default），把主线程 postMessage 来的
 * 逐条 item 交给 handler 执行，再把结果回执（ok / error）发回去——
 * 主线程的桥按「发一条、等回执、再发下一条」串行，所以回执不需要带序号。
 *
 * workerData 协议：{ handlerFile: string; userData: unknown }
 *   handlerFile —— 用户 handler 的绝对路径（主线程 path.resolve 过）
 *   userData    —— 用户原样传入的 workerData，透传给 handler 第二参
 */
import { parentPort, workerData } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';

interface BootData {
  handlerFile: string;
  userData: unknown;
}

const { handlerFile, userData } = workerData as BootData;
const mod = (await import(pathToFileURL(handlerFile).href)) as {
  default?: (item: unknown, data: unknown) => unknown;
};
if (typeof mod.default !== 'function') {
  throw new Error(`consumer handler 文件必须 export default 一个函数：${handlerFile}`);
}

const port = parentPort;
if (!port) throw new Error('consumer-worker 必须作为 worker 线程启动');

port.on('message', async (item: unknown) => {
  try {
    await mod.default!(item, userData);
    port.postMessage({ ok: true });
  } catch (e) {
    port.postMessage({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});
