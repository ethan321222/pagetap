/**
 * 接收端端到端自测，用 Node 内置 WebSocket 客户端（Node >= 22）。
 * 验证握手、token 校验、16/64 位帧长、原始消息落盘、凭据 header 忽略，
 * 以及无 body 的记录只进 urls.log。采集决策由扩展做出；接收端是
 * 信任它们的被动只写终点。
 *
 *   npm run selftest
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { PROTOCOL_VERSION } from '@pagetap/protocol';
import type { CaptureRecord } from '@pagetap/protocol';
import { WsServer } from '../src/ws-server.js';
import { FileCaptureStore, urlDirSegments, captureFileName } from '../src/storage.js';

if (typeof WebSocket === 'undefined') {
  process.stderr.write('[selftest] requires Node >= 22 (global WebSocket)\n');
  process.exit(1);
}

const outDir = path.join(os.tmpdir(), `pagetap-selftest-${process.pid}`);
const store = new FileCaptureStore({
  root: outDir,
  storeBody: true,
  logUrls: true
});

const b64 = (s: string): string => Buffer.from(s, 'utf8').toString('base64');
const now = Date.now();
const imageUrl = 'https://img.example.com/photo.png';
const hlsUrl = 'https://cdn.example.com/live/index.m3u8';

const records: CaptureRecord[] = [
  {
    id: 'test-json-0001', version: '0.1.0', source: 'fetch',
    decision: 'send', rule: 'json',
    startedAt: now, method: 'POST', url: 'https://api.example.com/v1/answer',
    status: 200,
    requestHeaders: {
      'content-type': 'application/json', 'x-request-id': 'req-1',
      Cookie: 'session=SUPER_SECRET', Authorization: 'Bearer SECRET_TOKEN',
      'X-API-KEY': 'KEY_SECRET'
    },
    responseHeaders: {
      'content-type': 'application/json', 'Set-Cookie': 'sid=RESPONSE_SECRET'
    },
    hasBody: true, bodySize: 31, bodyTruncated: false,
    bodyBase64: b64(JSON.stringify({ answer: 42, items: [1, 2, 3] }))
  },
  {
    // 规则在扩展侧判了 'skip'：body 从未被读取，所以只有元信息到达。
    // 接收端记下 URL、不写文件。
    id: 'test-hls-00002', version: '0.1.0', source: 'fetch',
    decision: 'skip', rule: 'fallback',
    startedAt: now, method: 'GET', url: hlsUrl,
    status: 200,
    hasBody: false, bodyTruncated: false, bodyBase64: null,
    skipReason: 'rule-skip-response'
  },
  {
    id: 'test-img-00003', version: '0.1.0', source: 'dom',
    decision: 'send', rule: '',
    startedAt: now, method: 'GET', url: imageUrl,
    hasBody: false, bodyBase64: null, skipReason: 'media-url-only'
  },
  {
    id: 'test-big-00004', version: '0.1.0', source: 'xhr',
    decision: 'send', rule: 'json',
    startedAt: now, method: 'GET', url: 'https://api.example.com/v1/big',
    status: 200,
    hasBody: true, bodyTruncated: false,
    // > 65535 字节，强制走 64 位 WebSocket payload 长度分支
    bodyBase64: b64(JSON.stringify({ payload: 'x'.repeat(100000) }))
  }
];

let received = 0;
const server = new WsServer({
  host: '127.0.0.1',
  port: 0,
  path: '/pagetap',
  token: 'test-token',
  onMessage: (_conn, text) => {
    let msg: { type?: string; payload?: { records?: CaptureRecord[] } };
    try { msg = JSON.parse(text); } catch (_) { return; }
    if (msg.type !== 'event' || !Array.isArray(msg.payload?.records)) return;
    for (const rec of msg.payload.records) { store.saveOutcome(rec); received++; }
  }
});

function fail(msg: string): void {
  process.stderr.write(`[selftest] FAIL: ${msg}\n`);
  process.exitCode = 1;
}

function verify(): void {
  const results: Array<[string, boolean]> = [];
  const check = (label: string, ok: boolean): void => {
    results.push([label, ok]);
    if (!ok) process.exitCode = 1;
  };

  check('received 4 records over WebSocket', received === 4);

  const day = fs.readdirSync(outDir).find((n) => /^\d{4}-\d{2}-\d{2}$/.test(n));
  check('day directory created', !!day);
  const dayDir = path.join(outDir, day || '');

  // 递归遍历：v4 布局除最后一段外的所有 path 段都嵌套成目录。
  const files: string[] = [];
  const collect = (dir: string, ext: string, out: string[]): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) collect(full, ext, out);
      else if (entry.name.endsWith(ext)) out.push(full);
    }
  };
  if (day) collect(dayDir, '.txt', files);
  check('only 2 .txt message files written (records that carried a body)', files.length === 2);

  // v4：/v1/answer -> <host>/v1/answer.txt（最后一段是文件，不是目录）
  check('URL dir segments exclude the last path segment',
    files.some((f) => f.split(path.sep).includes('v1') && f.endsWith('answer' + '.txt')));
  check('captureFileName: last segment + encoded query',
    captureFileName('https://x.com/api/v1/answer?limit=20&offset=0') === 'answer_limit%3D20%26offset%3D0.txt');
  check('captureFileName: no query = last segment only',
    captureFileName('https://x.com/api/v1/answer') === 'answer.txt');
  // new URL() 会把 'a b/..' 规范化掉，只剩 c* -> c%2A。Query/hash
  // 成为文件名的一部分而不是目录；幂等的 %2A 保持不变，'.' 变 '+'。
  check('captureFileName encodes * + query, keeps %2A idempotent',
    captureFileName('https://x.com/a b/../c*/?q=1#frag') === 'c%2A_q%3D1.txt');
  check('captureFileName: trailing dot fixed on last segment',
    captureFileName('https://x.com/foo/bar.') === 'bar.+.txt');
  check('urlDirSegments returns only parent dirs (excl. last)',
    JSON.stringify(urlDirSegments('https://x.com/a/foo%2A/bar.')) === JSON.stringify(['a', 'foo%2A']));
  check('urlDirSegments / captureFileName drop non-http and empty path',
    urlDirSegments('https://x.com/').length === 0 &&
    urlDirSegments('ftp://x.com/a').length === 0 &&
    captureFileName('ftp://x.com/a') === 'index.txt');

  // 文件是原始 HTTP 消息，不是 JSON 对象。
  const messages = files.map((f) => fs.readFileSync(f, 'utf8'));
  const answerMsg = messages.find((m) => m.includes('POST /v1/answer HTTP/1.1'));
  check('raw request line present', !!answerMsg);
  check('request headers rendered from captured fields',
    !!answerMsg && answerMsg.includes('# --- REQUEST ---') && answerMsg.includes('x-request-id: req-1'));
  check('response line + headers rendered',
    !!answerMsg && answerMsg.includes('HTTP/1.1 200') && answerMsg.includes('# --- RESPONSE ---'));
  check('raw body verbatim in message', !!answerMsg && answerMsg.includes('{"answer":42,"items":[1,2,3]}'));
  check('no custom bodyKind/bodyText fields in file',
    !!answerMsg && !/bodyKind|bodyText|bodyBase64/.test(answerMsg));
  check('browser-invisible header caveat documented in file',
    !!answerMsg && answerMsg.includes('User-Agent'));
  // 忽略清单：凭据绝不落盘（值和名都忽略），不区分大小写。
  check('ignored request headers dropped (cookie/authorization/x-api-key)',
    !!answerMsg && !/SUPER_SECRET|SECRET_TOKEN|KEY_SECRET/i.test(answerMsg) &&
    !/^\s*(cookie|authorization|x-api-key):/im.test(answerMsg));
  check('ignored response header dropped (set-cookie), case-insensitive',
    !!answerMsg && !answerMsg.includes('RESPONSE_SECRET') && !/^\s*set-cookie:/im.test(answerMsg));
  check('non-ignored headers kept',
    !!answerMsg && answerMsg.includes('x-request-id: req-1') && answerMsg.includes('content-type: application/json'));

  const bigMsg = messages.find((m) => m.includes('GET /v1/big HTTP/1.1'));
  check('64-bit length frame body fully written (100000 chars)',
    !!bigMsg && bigMsg.includes('x'.repeat(100000)));

  const urlsFile = path.join(dayDir, 'urls.log');
  const urls = fs.existsSync(urlsFile) ? fs.readFileSync(urlsFile, 'utf8') : '';
  check('image URL logged, no body file', urls.includes(imageUrl));
  check('rule-skipped m3u8 logged as URL-only (no body from extension)', urls.includes(hlsUrl));
  check('counts: 2 bodies / 2 URL-only', store.counts.bodies === 2 && store.counts.urls === 2);

  // 同一 URL 两次 => 一个文件（覆盖写），最新 body 胜出。
  const ovDir = path.join(os.tmpdir(), `pagetap-overwrite-${process.pid}`);
  const ovStore = new FileCaptureStore({ root: ovDir, storeBody: true, logUrls: false });
  const ovUrl = 'https://ov.example.com/api/list?type=new&page=1';
  const ovRec = (v: number): CaptureRecord => ({
    id: 'ov-' + v, version: '0.1.0', source: 'fetch',
    startedAt: now, method: 'GET', url: ovUrl, status: 200,
    hasBody: true, bodyTruncated: false, bodyBase64: b64(JSON.stringify({ version: v }))
  });
  ovStore.saveOutcome(ovRec(1));
  ovStore.saveOutcome(ovRec(2));
  const ovFiles: string[] = [];
  collect(ovDir, '.txt', ovFiles);
  check('same URL overwrites: exactly one file', ovFiles.length === 1);
  check('same URL overwrites: latest body wins',
    ovFiles.length === 1 && fs.readFileSync(ovFiles[0]!, 'utf8').includes('{"version":2}'));
  check('same URL file name = last seg + encoded query',
    ovFiles.length === 1 && path.basename(ovFiles[0]!) === 'list_type%3Dnew%26page%3D1.txt');

  // 规则 skip 且不带 body 的记录，原样写成一条无 body 的 URL 行——
  // 接收端从不重新判断决策，它只是看到没有 body。
  const skipDir = path.join(os.tmpdir(), `pagetap-skip-${process.pid}`);
  const skipStore = new FileCaptureStore({ root: skipDir, storeBody: true, logUrls: true });
  const skipRec: CaptureRecord = {
    id: 'ov-skip', version: '0.1.0', source: 'fetch',
    decision: 'skip', rule: 'fallback',
    startedAt: now, method: 'GET', url: 'https://ov.example.com/page', status: 200,
    hasBody: false, bodyTruncated: false, bodyBase64: null, skipReason: 'rule-skip-response'
  };
  const skipResult = skipStore.saveOutcome(skipRec);
  const skipFiles: string[] = [];
  collect(skipDir, '.txt', skipFiles);
  check('bodyless rule-skipped record: no file written', skipFiles.length === 0 && skipResult.outcome === 'logged');
  const skipLog = path.join(skipDir, fs.readdirSync(skipDir).find((n) => /^\d{4}-\d{2}-\d{2}$/.test(n)) || '', 'urls.log');
  check('bodyless rule-skipped record: reason logged',
    fs.existsSync(skipLog) && /no-body\(metadata-or-skipped\)/.test(fs.readFileSync(skipLog, 'utf8')));

  // 反过来：只要 body 真的到了（无论内容是什么），接收端就原样写入。
  // 服务端不做内容门禁。
  const htmlDir = path.join(os.tmpdir(), `pagetap-html-${process.pid}`);
  const htmlStore = new FileCaptureStore({ root: htmlDir, storeBody: true, logUrls: false });
  const htmlRec: CaptureRecord = {
    id: 'ov-html', version: '0.1.0', source: 'fetch',
    decision: 'send', rule: 'html-docs',
    startedAt: now, method: 'GET', url: 'https://ov.example.com/docs/page', status: 200,
    hasBody: true, bodyTruncated: false, bodyBase64: b64('<!doctype html><html><body>hi</body></html>')
  };
  const htmlResult = htmlStore.saveOutcome(htmlRec);
  check('HTML body sent by extension IS written verbatim (no JSON gate)',
    htmlResult.outcome === 'written' &&
    fs.readFileSync(htmlResult.file, 'utf8').includes('<!doctype html>'));

  // 超长 query 让完整路径超过 Windows MAX_PATH，尽管每段都 <=255。
  // 必须回退到短 hash 文件，而不是悄悄丢掉 body（及其下游转发）。
  const longUrl = 'https://api.example.com/v1/feeds?cursor=5875026b3832a02b78f6b37aa90c1b9c&include=' +
    'data%5B%2A%5D.id%2Cdata%5B%2A%5D.title%2Cdata%5B%2A%5D.content%2Cdata%5B%2A%5D.summary%2C' +
    'data%5B%2A%5D.author.id%2Cdata%5B%2A%5D.author.name%2Cdata%5B%2A%5D.author.profile%2C' +
    'data%5B%2A%5D.stats.likes%2Cdata%5B%2A%5D.stats.comments%2Cdata%5B%2A%5D.stats.shares%2C' +
    'data%5B%2A%5D.tags%2Cdata%5B%2A%5D.created_at%2Cdata%5B%2A%5D.updated_at%2C' +
    'data%5B%2A%5D.settings.table_of_content.enabled&limit=5&offset=1&order=default';
  const longDir = path.join(os.tmpdir(), `pagetap-long-${process.pid}`);
  const longStore = new FileCaptureStore({ root: longDir, storeBody: true, logUrls: false });
  const longBody = '{"data":[{"id":1}],"paging":{"is_end":false}}';
  const longRec: CaptureRecord = {
    id: 'long-feeds', version: '0.1.0', source: 'fetch',
    decision: 'send', rule: 'json',
    startedAt: now, method: 'GET', url: longUrl, status: 200,
    hasBody: true, bodyTruncated: false,
    bodyBase64: b64(longBody)
  };
  const longResult = longStore.saveOutcome(longRec);
  check('long query URL: body persisted (not silently skipped)',
    longResult.outcome === 'written' &&
    fs.readFileSync(longResult.file, 'utf8').includes('"data":[{"id":1}]'));
  check('long query URL: decoded body byte count reported',
    longResult.outcome === 'written' && longResult.bodyBytes === Buffer.byteLength(longBody, 'utf8'));

  for (const [label, ok] of results) {
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${label}\n`);
  }
  process.stdout.write(`\n[selftest] output: ${outDir}\n`);
  process.stdout.write(`[selftest] counts: ${JSON.stringify(store.counts)}\n`);
  void server.close();
  // 退出前给 Windows 上的 stdout 一点 flush 时间。
  setTimeout(() => process.exit(process.exitCode || 0), 150);
}

function run(): void {
  server.listen().then((addr) => {
    const port = addr.port;

    // Node 内置 WebSocket 在 upgrade 被拒时会触发 `error`，但不一定
    // 紧跟 `close`，所以两个事件都能驱动测试继续。
    const bad = new WebSocket(`ws://127.0.0.1:${port}/pagetap?token=wrong`);
    let settled = false;
    const guard = setTimeout(() => proceed(false), 3000);
    guard.unref();
    function proceed(rejected: boolean): void {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      if (rejected) process.stdout.write('PASS  invalid token rejected at handshake\n');
      else fail('invalid token was not rejected');
      startGood(port);
    }
    bad.onerror = () => proceed(true);
    bad.onclose = () => proceed(true);
  }).catch((err: Error) => {
    process.stderr.write('[selftest] listen failed: ' + err.message + '\n');
    process.exit(1);
  });
}

function startGood(port: number): void {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/pagetap?token=test-token`);
  let finished = false;
  function finish(): void {
    if (finished) return;
    finished = true;
    setTimeout(verify, 120);
  }
  ws.onopen = () => {
    ws.send(JSON.stringify({
      type: 'hello',
      payload: { client: 'selftest', version: PROTOCOL_VERSION, token: 'test-token' },
    }));
    ws.send(JSON.stringify({ type: 'event', payload: { records } }));
    setTimeout(() => ws.close(), 250);
  };
  ws.onerror = (ev) => {
    const message = (ev as unknown as { message?: string }).message || 'unknown';
    process.stderr.write('[selftest] websocket error: ' + message + '\n');
    process.exitCode = 1;
    finish();
  };
  ws.onclose = finish;
  const guard = setTimeout(finish, 5000);
  guard.unref();
}

run();
