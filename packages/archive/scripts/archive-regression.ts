/**
 * @pagetap/archive URL 路径映射回归。
 *
 *   npm run test -w @pagetap/archive
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dayName } from '@pagetap/core';
import type { CaptureRecord } from '@pagetap/protocol';
import {
  encodeSegment, safeSegment, encodedSegments, urlDirSegments, captureFileName,
  archiveSegments, archivePath, mediaSegments, mediaPath, MediaPathError,
  decodeBodyText, utf8ByteLength,
  formatUrlLogLine, formatHttpMessage, filterHeaders, sanitizeCaptureRecord,
  FileCaptureStore,
} from '../src/index.js';
import type { MediaPathErrorCode } from '../src/index.js';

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

function checkMediaError(code: MediaPathErrorCode, run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch (e) {
    return e instanceof MediaPathError && e.code === code;
  }
}

// 幂等编码
check('encodeSegment 转义 *', encodeSegment('c*') === 'c%2A');
check('encodeSegment 幂等 %2A', encodeSegment('c%2A') === 'c%2A');
check('encodeSegment 幂等 %20', encodeSegment('a%20b') === 'a%20b');
check('encodeSegment 空格', encodeSegment('a b') === 'a%20b');
check('encodeSegment 非法百分号不抛错', encodeSegment('a%zz') === 'a%25zz');

// Windows 文件名安全
check('safeSegment DOS 设备名', safeSegment('con') === '+con+' && safeSegment('NUL') === '+NUL+');
check('safeSegment 结尾点', safeSegment('bar.') === 'bar.+');
check('safeSegment 普通段原样', safeSegment('api') === 'api');

// 目录段与文件名
check('captureFileName 末段 + 编码 query',
  captureFileName('https://x.com/api/v1/answer?limit=20&offset=0') === 'answer_limit%3D20%26offset%3D0.txt');
check('captureFileName 无 query', captureFileName('https://x.com/api/v1/answer') === 'answer.txt');
check('captureFileName 编码 * 且 %2A 幂等',
  captureFileName('https://x.com/a b/../c*/?q=1#frag') === 'c%2A_q%3D1.txt');
check('captureFileName 修正结尾点', captureFileName('https://x.com/foo/bar.') === 'bar.+.txt');
check('urlDirSegments 只含父目录',
  JSON.stringify(urlDirSegments('https://x.com/a/foo%2A/bar.')) === JSON.stringify(['a', 'foo%2A']));
check('非 http 与空 path 回落',
  urlDirSegments('https://x.com/').length === 0 &&
  urlDirSegments('ftp://x.com/a').length === 0 &&
  captureFileName('ftp://x.com/a') === 'index.txt');
check('非法 URL 回落', captureFileName('not a url') === 'index.txt');

// 超长保护
const longPath = 'https://x.com/' + Array.from({ length: 60 }, (_, i) => `seg${i}`).join('/');
check('超长 path 整段放弃', encodedSegments(longPath).length === 0);
const longQuery = 'https://x.com/a?q=' + 'x'.repeat(400);
check('超长 query 截断到 255 内', captureFileName(longQuery).length <= 255 + 4);

// HTTP 消息渲染与脱敏
const sample = formatHttpMessage({
  method: 'POST',
  url: 'https://api.example.com/v1/answer?limit=20',
  status: 201,
  requestHeaders: {
    'content-type': 'application/json', 'x-request-id': 'req-1',
    Cookie: 'session=SECRET', Authorization: 'Bearer SECRET',
    'Proxy-Authorization': 'Basic SECRET', 'X-API-KEY': 'KEY_SECRET',
  },
  responseHeaders: { 'content-type': 'application/json', 'Set-Cookie': 'sid=RESPONSE_SECRET' },
  bodyText: '{"answer":42,"items":[1,2,3]}',
});
check('formatHttpMessage 请求行与 target', sample.includes('POST /v1/answer?limit=20 HTTP/1.1'));
check('formatHttpMessage 响应状态行', sample.includes('HTTP/1.1 201'));
check('formatHttpMessage 保留普通 header', sample.includes('x-request-id: req-1') && sample.includes('content-type: application/json'));
check('formatHttpMessage body 原文逐字保留', sample.endsWith('{"answer":42,"items":[1,2,3]}\n'));
check('formatHttpMessage 请求凭据不区分大小写脱敏',
  !/^\s*(cookie|authorization|proxy-authorization|x-api-key):/im.test(sample) &&
  !sample.includes('SECRET') && !sample.includes('KEY_SECRET'));
check('formatHttpMessage 响应 Set-Cookie 脱敏', !sample.includes('RESPONSE_SECRET') && !/^\s*set-cookie:/im.test(sample));
check('formatHttpMessage 段落标记', sample.includes('# --- REQUEST ---') && sample.includes('# --- RESPONSE ---'));

const minimal = formatHttpMessage({ url: 'not a url', bodyText: 'a\nb\n' });
check('formatHttpMessage 默认 GET 且畸形 URL 保留原文', minimal.includes('GET not a url HTTP/1.1'));
check('formatHttpMessage 无 header 提示', minimal.includes('# (no request headers to persist)') && minimal.includes('# (no response headers to persist)'));
check('formatHttpMessage 无 status 输出 HTTP/1.1', minimal.includes('\nHTTP/1.1\n'));
check('formatHttpMessage 多行 body 原样保留', minimal.endsWith('a\nb\n\n'));
const noted = formatHttpMessage({ url: 'https://x.com/a' }, { headerNote: '# NOTE: custom\n#       line2' });
check('formatHttpMessage headerNote 替换默认说明', noted.includes('# NOTE: custom\n#       line2') && !noted.includes('only headers supplied by the caller'));

// 归档路径：内部纯函数 + 外部重载入口
const ts = new Date(2026, 11, 25, 12, 0, 0).getTime();
const url = 'https://api.example.com/v1/answer?limit=20';
const expectedSegs = ['2026-12-25', 'api.example.com', 'v1', 'answer_limit%3D20.txt'];
check('archiveSegments 返回完整相对路径段',
  JSON.stringify(archiveSegments(url, ts)) === JSON.stringify(expectedSegs));
const rel = archivePath(url, ts);
check('archivePath 仅传 URL 时不给 absolutePath / dir',
  rel.absolutePath === undefined && rel.dir === undefined &&
  JSON.stringify(rel.segments) === JSON.stringify(expectedSegs) &&
  rel.relativePath === expectedSegs.join('/') && rel.fileName === 'answer_limit%3D20.txt');
check('archivePath 不传 startedAt 时取当前日期', archivePath(url).segments[0] === dayName());
const resolved = archivePath({ root: '/tmp/captures', url, startedAt: ts });
const expectedAbs = path.join('/tmp/captures', ...expectedSegs);
check('archivePath 传 root 时给出绝对路径与所在目录',
  resolved.absolutePath === expectedAbs && resolved.dir === path.dirname(expectedAbs) &&
  JSON.stringify(resolved.segments) === JSON.stringify(expectedSegs));
check('archivePath 配置对象不传 startedAt 时取当前日期',
  archivePath({ root: '/tmp/captures', url }).segments[0] === dayName());

// 媒体路径：内部纯函数 + 外部重载入口
const mediaUrl = 'https://pic.example.com/2026/12/avatar.webp';
const mediaSegs = ['pic.example.com', '2026', '12', 'avatar.webp'];
check('mediaSegments 返回 host + path 段，无日期目录',
  JSON.stringify(mediaSegments(mediaUrl)) === JSON.stringify(mediaSegs));
check('mediaPath 丢弃 query 与 hash',
  mediaPath(mediaUrl + '?x=1#frag').relativePath === mediaPath(mediaUrl).relativePath);
check('mediaPath host 强制小写并提取小写扩展名',
  mediaPath('HTTPS://PIC.Example.COM/a.PNG').segments[0] === 'pic.example.com' &&
  mediaPath('HTTPS://PIC.Example.COM/a.PNG').ext === 'png');
check('mediaPath 与 archivePath 共用段编码',
  mediaPath('https://x.com/a b/c*').segments.slice(1).join('/') === 'a%20b/c%2A' &&
  encodeSegment('c%2A') === 'c%2A' &&
  archivePath('https://x.com/a b/c*/d?k=1').segments.slice(2, 4).join('/') === 'a%20b/c%2A');
check('mediaPath 修正 DOS 设备名与结尾点',
  JSON.stringify(mediaPath('https://x.com/con/bar.').segments) === JSON.stringify(['x.com', '+con+', 'bar.+']));
check('mediaPath 折叠空段',
  JSON.stringify(mediaPath('https://x.com/a//b.png').segments) === JSON.stringify(['x.com', 'a', 'b.png']));
check('mediaPath 扩展名边界',
  mediaPath('https://x.com/a/b').ext === '' &&
  mediaPath('https://x.com/a/b.tar.gz').ext === 'gz' &&
  mediaPath('https://x.com/a/b.123456789').ext === '' &&
  mediaPath('https://x.com/a/b.txt%20').ext === '');
check('mediaPath host 阻断 .. 穿越与 DOS 设备名',
  mediaPath('http://../a.png').segments[0] === '..+' &&
  mediaPath('http://con/a.png').segments[0] === '+con+');
check('mediaPath 仅传 URL 时不给 absolutePath / dir',
  mediaPath(mediaUrl).absolutePath === undefined && mediaPath(mediaUrl).dir === undefined &&
  mediaPath(mediaUrl).relativePath === mediaSegs.join('/') &&
  mediaPath(mediaUrl).fileName === 'avatar.webp');
const mediaResolved = mediaPath({ root: '/tmp/media/', url: mediaUrl });
const expectedMediaAbs = path.join(path.resolve('/tmp/media'), ...mediaSegs);
check('mediaPath 传 root 时给出绝对路径与所在目录',
  mediaResolved.absolutePath === expectedMediaAbs &&
  mediaResolved.dir === path.dirname(expectedMediaAbs) &&
  mediaResolved.ext === 'webp' &&
  mediaResolved.relativePath === mediaSegs.join('/'));
check('mediaPath root 结尾分隔符规整',
  mediaPath({ root: '/tmp/media///', url: mediaUrl }).absolutePath === mediaResolved.absolutePath);
check('mediaPath 错误码 BAD_URL',
  checkMediaError('BAD_URL', () => mediaPath('not a url')) &&
  checkMediaError('BAD_URL', () => mediaPath('ftp://x.com/a.png')) &&
  checkMediaError('BAD_URL', () => mediaPath({ root: '', url: mediaUrl })));
check('mediaPath 错误码 EMPTY_LAST_SEGMENT',
  checkMediaError('EMPTY_LAST_SEGMENT', () => mediaPath('https://x.com/')) &&
  checkMediaError('EMPTY_LAST_SEGMENT', () => mediaPath('https://x.com/a/')));
check('mediaPath 错误码 PATH_TOO_LONG（单段与绝对路径）',
  checkMediaError('PATH_TOO_LONG', () => mediaPath('https://x.com/' + 'x'.repeat(300) + '.png')) &&
  checkMediaError('PATH_TOO_LONG', () => mediaPath({ root: path.join('/tmp', 'd'.repeat(250)), url: mediaUrl })));

// body 解码与字节度量
const asciiB64 = Buffer.from('{"answer":42}', 'utf8').toString('base64');
check('decodeBodyText ASCII base64', decodeBodyText(asciiB64) === '{"answer":42}');
const utf8B64 = Buffer.from('你好', 'utf8').toString('base64');
check('decodeBodyText UTF-8 多字节', decodeBodyText(utf8B64) === '你好');
check('decodeBodyText 空串与坏 base64 不抛错',
  decodeBodyText('') === '' && decodeBodyText('!!!') === '');
check('utf8ByteLength 按字节而非字符计数',
  utf8ByteLength('你好') === 6 && utf8ByteLength('ab') === 2 && utf8ByteLength('') === 0);
check('utf8ByteLength 与解码结果配套',
  utf8ByteLength(decodeBodyText(utf8B64)) === Buffer.from(utf8B64, 'base64').length);

// urls.log TSV 行
const logLine = formatUrlLogLine({
  startedAt: ts, recordSource: 'fetch', status: 200, method: 'GET', url: 'https://a.com/x', reason: 'ok',
});
check('formatUrlLogLine 五列且 reason=ok 省略',
  logLine === '2026-12-25T12-00-00-000\tfetch\t200\tGET\thttps://a.com/x');
const logReason = formatUrlLogLine({ startedAt: ts, url: 'https://a.com/x', reason: 'no-body' });
check('formatUrlLogLine 默认列与第 6 列 reason',
  logReason === '2026-12-25T12-00-00-000\tother\t\tGET\thttps://a.com/x\tno-body');
const logDirty = formatUrlLogLine({ startedAt: ts, url: 'https://a.com/x?k=1\t2', reason: 'a\r\nb' });
check('formatUrlLogLine 清洗控制字符保持列数', logDirty.split('\t').length === 6 && !logDirty.includes('\t2'));

// 对外出口脱敏：落盘与转发共用同一份规则
const dirtyRec: CaptureRecord = {
  id: 'r-1', url: 'https://a.com/api', method: 'GET', status: 200,
  hasBody: true, bodyBase64: 'eyJhIjoxfQ==', startedAt: ts,
  requestHeaders: { cookie: 'a=1', Authorization: 'Bearer t', 'x-api-key': 'k', 'content-type': 'application/json' },
  responseHeaders: { 'Set-Cookie': 'sid=1', 'content-type': 'application/json' },
};
const safeRec = sanitizeCaptureRecord(dirtyRec);
check('sanitizeCaptureRecord 过滤凭据请求头（大小写不敏感）',
  !!safeRec.requestHeaders && !('cookie' in safeRec.requestHeaders) &&
  !('Authorization' in safeRec.requestHeaders) && !('x-api-key' in safeRec.requestHeaders) &&
  safeRec.requestHeaders['content-type'] === 'application/json');
check('sanitizeCaptureRecord 过滤 set-cookie 响应头',
  !!safeRec.responseHeaders && !('Set-Cookie' in safeRec.responseHeaders) &&
  safeRec.responseHeaders['content-type'] === 'application/json');
check('sanitizeCaptureRecord 保留其余字段且不修改入参',
  safeRec.id === 'r-1' && safeRec.bodyBase64 === 'eyJhIjoxfQ==' &&
  safeRec.startedAt === ts && 'cookie' in (dirtyRec.requestHeaders || {}));
check('sanitizeCaptureRecord 幂等',
  JSON.stringify(sanitizeCaptureRecord(safeRec)) === JSON.stringify(safeRec));
check('filterHeaders 返回新对象',
  filterHeaders({ a: '1', cookie: 'x' }, ['cookie']).a === '1' &&
  !('cookie' in filterHeaders({ a: '1', cookie: 'x' }, ['cookie'])));

// ── FileCaptureStore：采集落盘能力（接口契约的默认文件实现） ──
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-archive-store-'));
  try {
    const store = new FileCaptureStore({ root, logUrls: true });

    const bodyRec: CaptureRecord = {
      id: 's-1', url: 'https://api.example.com/v1/answer?limit=20', method: 'GET', status: 200,
      hasBody: true, bodyBase64: Buffer.from('{"ok":1}', 'utf8').toString('base64'), startedAt: ts,
      requestHeaders: { 'content-type': 'application/json' },
      responseHeaders: { 'content-type': 'application/json' },
    };
    store.save(bodyRec);
    const file = path.join(root, dayName(ts), 'api.example.com', 'v1', 'answer_limit%3D20.txt');
    const written = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    check('FileCaptureStore 按 root 落报文文件',
      written.includes('GET /v1/answer?limit=20 HTTP/1.1') && written.includes('{"ok":1}'));

    const metaRec: CaptureRecord = { id: 's-2', url: 'https://api.example.com/no-body', method: 'GET', startedAt: ts };
    store.save(metaRec);
    const urlsLog = fs.readFileSync(path.join(root, dayName(ts), 'urls.log'), 'utf8');
    check('FileCaptureStore 无 body 记 urls.log', urlsLog.includes('https://api.example.com/no-body'));

    const stats = store.stats();
    check('FileCaptureStore stats 计数', stats.files === 1 && stats.urls === 1 && stats.skipped === 0);

    // 同 URL 再存一次：覆盖同一个文件，不产生第二个
    store.save(bodyRec);
    const dayDir = path.join(root, dayName(ts), 'api.example.com', 'v1');
    check('FileCaptureStore 同 URL 覆盖写', fs.readdirSync(dayDir).length === 1);

    // CaptureStore 契约：接口可被任何实现替换
    const swapped: import('../src/index.js').CaptureStore = {
      save() { /* 自定义后端 */ },
      stats: () => ({ custom: 1 }),
    };
    swapped.save(bodyRec);
    check('CaptureStore 接口可替换实现', swapped.stats!().custom === 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

console.log(`结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
