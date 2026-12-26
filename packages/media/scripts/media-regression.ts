/**
 * @pagetap/media 回归（本地 HTTP 服务，零外网依赖）。
 *
 *   npm run test -w @pagetap/media
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { mediaPath, downloadImages, MediaQueue } from '../src/index.js';
import type { MediaCatalog, MediaLogger, MediaRecord } from '../src/index.js';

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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-media-'));
const hits: string[] = [];
const receivedHeaders: string[] = [];

const server = http.createServer((req, res) => {
  hits.push(req.url ?? '');
  receivedHeaders.push(String(req.headers['x-test'] ?? ''));
  if (req.url === '/missing.png') {
    res.writeHead(404);
    res.end('no');
    return;
  }
  if (req.url === '/noext') {
    res.writeHead(200, { 'content-type': 'image/png; charset=binary' });
    res.end('PNGDATA');
    return;
  }
  res.writeHead(200, { 'content-type': 'image/png' });
  res.end(`DATA:${req.url}`);
});

await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const addr = server.address();
if (!addr || typeof addr === 'string') throw new Error('无法启动本地测试服务');
const base = `http://127.0.0.1:${addr.port}`;

function catalogFixture(initial: MediaRecord[] = []) {
  const saved: MediaRecord[] = [];
  const catalog: MediaCatalog = {
    get: (urls) => initial.filter((r) => urls.includes(r.sourceUrl)),
    save: (entry) => { saved.push(entry); },
  };
  return { catalog, saved };
}

const quiet: MediaLogger = {};

try {
  // 路径出口与 archive 一致
  const u1 = `${base}/a/b.png`;
  const p1 = mediaPath({ root, url: u1 });
  check('mediaPath 转发 @pagetap/archive 的路径规则',
    p1.relativePath === '127.0.0.1/a/b.png' && p1.ext === 'png');

  const empty = await downloadImages([], { root, logger: quiet });
  check('空入参返回全零计数',
    Object.values(empty).every((n) => n === 0));

  // 基础下载 + 目录记账 + 原子写
  const c1 = catalogFixture();
  const s1 = await downloadImages([u1], { root, catalog: c1.catalog, logger: quiet });
  check('下载成功与计数', s1.downloaded === 1 && s1.skippedKnown === 0 && s1.failed === 0 && s1.dropped === 0);
  check('文件落在 mediaPath 计算的绝对路径，内容逐字一致',
    fs.readFileSync(p1.absolutePath, 'utf8') === `DATA:/a/b.png`);
  check('无 .part 残留', !fs.existsSync(p1.absolutePath + '.part'));
  check('目录记录字段准确',
    c1.saved.length === 1 &&
    c1.saved[0]!.sourceUrl === u1 &&
    c1.saved[0]!.relPath === p1.relativePath &&
    c1.saved[0]!.ext === 'png' &&
    c1.saved[0]!.bytes === Buffer.byteLength(`DATA:/a/b.png`, 'utf8'));

  // 本轮去重（用未落盘的新 URL，避开磁盘预检影响）
  const c2 = catalogFixture();
  const ud = `${base}/dup/x.png`;
  const beforeDup = hits.length;
  const s2 = await downloadImages([ud, ud], { root, catalog: c2.catalog, logger: quiet });
  check('本轮同 URL 去重，首见为准',
    s2.downloaded === 1 && s2.skippedDup === 1 && hits.length === beforeDup + 1);

  // 目录已有 → 跳过且不发请求
  const c3 = catalogFixture(c1.saved);
  const beforeHits = hits.length;
  const s3 = await downloadImages([u1], { root, catalog: c3.catalog, logger: quiet });
  check('目录已有 → skippedKnown 且不重新下载',
    s3.skippedKnown === 1 && s3.downloaded === 0 && hits.length === beforeHits && c3.saved.length === 0);

  // 磁盘已有但目录没记 → 补账、不重下
  const c4 = catalogFixture();
  const s4 = await downloadImages([u1], { root, catalog: c4.catalog, logger: quiet });
  check('磁盘已有但目录无记录 → 补账不重下',
    s4.skippedKnown === 1 && s4.downloaded === 0 &&
    c4.saved.length === 1 && c4.saved[0]!.bytes === Buffer.byteLength(`DATA:/a/b.png`, 'utf8') &&
    hits.length === beforeHits);

  // 完整 URL（含 query）下载，路径丢 query
  const uq = `${base}/c/d.png?token=secret&v=1`;
  const pq = mediaPath({ root, url: uq });
  const cq = catalogFixture();
  const sq = await downloadImages([uq], { root, catalog: cq.catalog, logger: quiet });
  check('query 不进路径但参与下载，目录主键保留完整 URL',
    sq.downloaded === 1 && pq.relativePath === '127.0.0.1/c/d.png' &&
    hits.includes('/c/d.png?token=secret&v=1') &&
    cq.saved[0]?.sourceUrl === uq && cq.saved[0]?.relPath === pq.relativePath);

  // URL 无扩展名：文件名严格等于 mediaPath，嗅探 ext 只进目录
  const uNoExt = `${base}/noext`;
  const pNoExt = mediaPath({ root, url: uNoExt });
  const cNoExt = catalogFixture();
  const sNoExt = await downloadImages([uNoExt], { root, catalog: cNoExt.catalog, logger: quiet });
  check('无扩展名 URL 不追加后缀，Content-Type 嗅探写入目录',
    sNoExt.downloaded === 1 && pNoExt.ext === '' &&
    fs.existsSync(pNoExt.absolutePath) && !fs.existsSync(pNoExt.absolutePath + '.png') &&
    cNoExt.saved[0]?.ext === 'png');

  // 非法路径丢弃
  const errors: string[] = [];
  const sBad = await downloadImages(['ftp://example.com/x.png', `${base}/trailing/`], {
    root, logger: { error: (m) => errors.push(m) },
  });
  check('非法 URL 计入 dropped 并输出错误码',
    sBad.dropped === 2 && errors.some((m) => m.includes('BAD_URL')) && errors.some((m) => m.includes('EMPTY_LAST_SEGMENT')));

  // 下载失败重试一次
  const before404 = hits.filter((h) => h === '/missing.png').length;
  const sFail = await downloadImages([`${base}/missing.png`], { root, logger: quiet });
  check('下载失败当场重试一次后计 failed',
    sFail.failed === 1 && hits.filter((h) => h === '/missing.png').length === before404 + 2);

  // 目录异常隔离
  const brokenCatalog: MediaCatalog = {
    get: () => { throw new Error('db down'); },
    save: () => { throw new Error('db down'); },
  };
  const sBroken = await downloadImages([`${base}/isolated.png`], {
    root, catalog: brokenCatalog, logger: { error: () => {}, warn: () => {} },
  });
  check('目录读写抛错不影响下载本身',
    sBroken.downloaded === 1 && fs.existsSync(mediaPath({ root, url: `${base}/isolated.png` }).absolutePath));

  // 请求头注入
  await downloadImages([`${base}/headers.png`], {
    root, headers: { 'x-test': 'injected' }, logger: quiet,
  });
  check('headers 注入生效', receivedHeaders.includes('injected'));

  // MediaQueue：add / drain / stats / close
  const cq2 = catalogFixture();
  const q = new MediaQueue({ root, catalog: cq2.catalog, logger: quiet });
  q.add([`${base}/queued/1.png`, `${base}/queued/1.png`, null, undefined]);
  await q.drain();
  check('MediaQueue 下载并累计计数',
    q.stats.downloaded === 1 && cq2.saved.length === 1 &&
    fs.existsSync(mediaPath({ root, url: `${base}/queued/1.png` }).absolutePath));
  await q.close();
  const statsAfterClose = q.stats.downloaded;
  q.add([`${base}/queued/after-close.png`]);
  await q.drain();
  check('MediaQueue.close() 后不再接收新 URL',
    q.stats.downloaded === statsAfterClose &&
    !fs.existsSync(mediaPath({ root, url: `${base}/queued/after-close.png` }).absolutePath));

  let threw = false;
  try { new MediaQueue({ root: '' }); } catch { threw = true; }
  check('MediaQueue 缺少 root 时抛错', threw);
} finally {
  await new Promise<void>((r) => server.close(() => r()));
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
