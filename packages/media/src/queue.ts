/**
 * 媒体下载队列：随时 add(url)，后台按「并发 + 可选延迟」逐张落地，
 * 每张落定即调 catalog.save，不等整批结束。
 */
import { downloadImages } from './download.js';
import type { DownloadStats, MediaOptions } from './types.js';

const sleep = (ms: number) => new Promise((r) => {
  const t = setTimeout(r, ms);
  t.unref();
});

function emptyStats(): DownloadStats {
  return { downloaded: 0, skippedKnown: 0, skippedDup: 0, failed: 0, dropped: 0 };
}

export class MediaQueue {
  private queue = new Set<string>();
  private running = false;
  private closed = false;
  private waiters: Array<() => void> = [];
  private total: DownloadStats = emptyStats();

  constructor(private readonly opts: MediaOptions) {
    if (!opts?.root) throw new Error('MediaQueue: root 未配置');
  }

  /** 投喂 URL（null/undefined 与重复自动忽略）；关闭后不再接收。 */
  add(urls: Array<string | null | undefined>): void {
    if (this.closed) return;
    let added = 0;
    for (const u of urls) {
      if (u && !this.queue.has(u)) {
        this.queue.add(u);
        added++;
      }
    }
    if (added > 0) void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.size > 0) {
        const batch = [...this.queue];
        this.queue.clear();
        const s = await downloadImages(batch, this.opts);
        this.total.downloaded += s.downloaded;
        this.total.skippedKnown += s.skippedKnown;
        this.total.skippedDup += s.skippedDup;
        this.total.failed += s.failed;
        this.total.dropped += s.dropped;
        if (s.downloaded > 0 || s.failed > 0) {
          this.opts.logger?.info?.(
            `[media] +${s.downloaded} 个（待下 ${this.queue.size}）  累计 下载 ${this.total.downloaded} / 已有 ${this.total.skippedKnown} / 失败 ${this.total.failed}`,
          );
        }
      }
    } catch (e) {
      this.opts.logger?.error?.(`[media] 下载队列异常：${e instanceof Error ? e.message : e}（不影响主流程）`);
    } finally {
      this.running = false;
      if (this.queue.size > 0 && !this.closed) setTimeout(() => void this.pump(), 50);
      else for (const w of this.waiters.splice(0)) w();
    }
  }

  /** 等待队列排空（上限 maxMs，避免卡死在坏链路上）。 */
  async drain(maxMs = 180_000): Promise<void> {
    if (!this.running && this.queue.size === 0) return;
    await Promise.race([
      new Promise<void>((r) => this.waiters.push(r)),
      sleep(maxMs),
    ]);
  }

  /** 停止接收新 URL，并等待现有队列排空。 */
  async close(): Promise<void> {
    this.closed = true;
    await this.drain();
  }

  /** 开赛以来的累计计数（副本，修改不污染内部状态）。 */
  get stats(): DownloadStats {
    return { ...this.total };
  }
}
