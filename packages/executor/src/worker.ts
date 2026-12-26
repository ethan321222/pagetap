/** worker 状态：idle 空闲 / busy 干活 / manual 人工归还 */
export type WorkerState = 'idle' | 'busy' | 'manual';

/**
 * 一个 worker（= Thread）。池子把「线程」换成「任意可复用资源 W」。
 * resource 原样暴露，任务直接用；interrupt 标志给协作式取消用。
 */
export class Worker<W> {
  readonly id: number;
  readonly resource: W;
  state: WorkerState = 'idle';

  private _interrupted = false;

  constructor(id: number, resource: W) {
    this.id = id;
    this.resource = resource;
  }

  /** 对应 Thread.isInterrupted()：只读标志，任务轮询它决定是否提前收尾 */
  isInterrupted(): boolean {
    return this._interrupted;
  }

  /** 对应 Thread.interrupted()：读并清除（少用） */
  interrupted(): boolean {
    const v = this._interrupted;
    this._interrupted = false;
    return v;
  }

  /** 对应 Thread.interrupt()：只打标志，协作式；池在 shutdownNow / cancel(true) 时调用 */
  interrupt(): void {
    this._interrupted = true;
  }

  /** 池内部：worker 复用前复位中断标志 */
  _clearInterrupt(): void {
    this._interrupted = false;
  }
}
