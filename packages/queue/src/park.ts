/**
 * 挂起原语（阻塞队列的底层零件，暂不对外导出）。
 *
 * 原理：等待者名单（FIFO）+ 调用方 while 重查——
 * 挂起 = 把自己的 resolve 塞进名单然后 await（不轮询、不烧 CPU），
 * 对端操作时 shift 出一个 resolve 放行；while 重查兜底多余唤醒。
 * 单线程环境无需锁。
 */

/** 等待者名单：park 挂进去，被唤醒时 shift 出来调用 */
export type WaiterList = Array<() => void>;

/**
 * 挂起等一次信号：resolve(true) = 被唤醒（调用方 while 重查条件后决定继续还是再挂）。
 * 带 timeout：到点 resolve(false) 并把自己从名单摘掉——之后不会再来打扰（无幽灵唤醒）。
 */
export function park(list: WaiterList, timeoutMs?: number): Promise<boolean> {
  if (timeoutMs === undefined) {
    return new Promise<boolean>((resolve) => list.push(() => resolve(true)));
  }
  return new Promise<boolean>((resolve) => {
    let timer: ReturnType<typeof setTimeout>;
    const entry = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    timer = setTimeout(() => {
      const i = list.indexOf(entry);
      if (i >= 0) list.splice(i, 1); // 超时者离场：拒绝之后的唤醒
      resolve(false);
    }, timeoutMs);
    list.push(entry);
  });
}
