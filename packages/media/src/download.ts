/**
 * 批量媒体落地：目录查重 → 本轮去重 → 路径预解析 → 磁盘预检 → 并发下载（原子写）→ 记账。
 *
 * 路径由 @pagetap/archive 的 mediaPath 单源计算，文件名严格等于 mediaPath(url)，
 * 嗅探到的 Content-Type 扩展名只写入 MediaRecord，不改变落盘文件名。
 * 全流程幂等：目录里有的跳过、磁盘上有的补记账，重复执行安全。
 */
import fs from 'node:fs';
import { mediaPath, MediaPathError } from '@pagetap/archive';
import type { DownloadStats, MediaOptions, MediaRecord } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rand = ([a, b]: [number, number]) => a + Math.random() * (b - a);

const CT_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'audio/mpeg': 'mp3',
  'video/mp4': 'mp4',
};

function contentTypeExt(header: string | null): string {
  const ct = (header ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  return CT_EXT[ct] ?? 'bin';
}

function emptyStats(): DownloadStats {
  return { downloaded: 0, skippedKnown: 0, skippedDup: 0, failed: 0, dropped: 0 };
}

/** 批量落地媒体 URL；入参重复的 URL 首见为准，不覆盖。 */
export async function downloadImages(
  urls: readonly string[],
  opts: MediaOptions,
): Promise<DownloadStats> {
  const log = opts.logger;
  const catalog = opts.catalog;
  const concurrency = Math.max(1, opts.concurrency ?? 2);
  const delay = opts.delayMs ?? [0, 0];
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const stats = emptyStats();
  if (urls.length === 0) return stats;

  // 目录查重：取回已登记的条目，提取 sourceUrl 集合；目录异常不连累下载
  const known = new Set<string>();
  if (catalog?.get) {
    try {
      const rows = await catalog.get(urls);
      if (rows) for (const r of rows) known.add(r.sourceUrl);
    } catch (e) {
      log?.warn?.(`目录查询失败，按空目录继续: ${e instanceof Error ? e.message : e}`);
    }
  }

  // 记账：一张落定回调一次；目录抛错只记日志，绝不连累下载本身
  const record = async (entry: MediaRecord): Promise<void> => {
    try {
      await catalog?.save?.(entry);
    } catch (e) {
      log?.error?.(`目录保存失败（文件已落盘）: ${entry.sourceUrl.slice(0, 100)} — ${e instanceof Error ? e.message : e}`);
    }
  };

  const seen = new Set<string>();
  const queue = urls.filter((u) => {
    if (known.has(u)) { stats.skippedKnown++; return false; }
    if (seen.has(u)) {
      stats.skippedDup++;
      log?.warn?.(`同 URL 重复，跳过（首见为准）: ${u.slice(0, 100)}`);
      return false;
    }
    seen.add(u);
    return true;
  });

  // 路径预解析：非法 URL 直接丢弃并报错
  interface Job {
    url: string;
    absPath: string;
    dir: string;
    relPath: string;
    ext: string;
  }
  const jobs: Job[] = [];
  for (const url of queue) {
    try {
      const r = mediaPath({ root: opts.root, url });
      jobs.push({
        url,
        absPath: r.absolutePath,
        dir: r.dir,
        relPath: r.relativePath,
        ext: r.ext,
      });
    } catch (e) {
      stats.dropped++;
      const code = e instanceof MediaPathError ? e.code : 'UNKNOWN';
      log?.error?.(`媒体路径解析失败(${code})，丢弃: ${url.slice(0, 100)} — ${e instanceof Error ? e.message : e}`);
    }
  }

  // 磁盘预检：上次中断留下文件但目录未记 → 补记账，不重下
  const todo: Job[] = [];
  for (const j of jobs) {
    if (fs.existsSync(j.absPath)) {
      await record({ sourceUrl: j.url, relPath: j.relPath, ext: j.ext, bytes: fs.statSync(j.absPath).size });
      stats.skippedKnown++;
      continue;
    }
    todo.push(j);
  }

  // 下载单个文件（当场重试一次）；文件名始终为 mediaPath 的结果
  async function fetchOne(j: Job): Promise<boolean> {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await fetch(j.url, {
          headers: opts.headers,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.length === 0) throw new Error('空响应');

        const ext = j.ext || contentTypeExt(res.headers.get('content-type'));
        const partPath = `${j.absPath}.part`;
        fs.mkdirSync(j.dir, { recursive: true });
        fs.writeFileSync(partPath, buf);
        fs.renameSync(partPath, j.absPath);

        await record({ sourceUrl: j.url, relPath: j.relPath, ext, bytes: buf.length });
        log?.debug?.(`  [media] +${(buf.length / 1024).toFixed(1)}KB ${j.relPath}`);
        return true;
      } catch (e) {
        if (attempt === 1) continue;
        log?.error?.(`下载失败（已重试）: ${j.url.slice(0, 100)} — ${e instanceof Error ? e.message : e}`);
        return false;
      }
    }
    return false;
  }

  let idx = 0;
  async function worker(): Promise<void> {
    while (idx < todo.length) {
      const j = todo[idx]!;
      idx++;
      if (await fetchOne(j)) stats.downloaded++;
      else stats.failed++;
      if (idx < todo.length && (delay[0] > 0 || delay[1] > 0)) await sleep(rand(delay));
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, () => worker()));

  return stats;
}
