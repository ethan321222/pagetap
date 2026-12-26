/**
 * 转发链路回归：WS record -> 出口脱敏 -> 转发队列 -> ingest POST。
 *
 * 拉起真实 receiver，--forward-url 指向本地伪造 ingest 服务，经 WebSocket
 * 送入 JSON / 非 JSON / 无 body 三类记录，检查下游收到的是脱敏后的
 * CaptureRecord 批次，且 PageTap 不做内容分类。
 *
 * 运行：npm run forward-test
 * 全程不落库、不连真实 ingest，只校验交接报文格式。
 */
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const FEEDS_URL = 'https://www.douban.com/api/v2/subjects/9999999000/interests?start=0&count=20';
const FEEDS_BODY = {
  data: [{
    object: {
      type: 'answer', id: 9999999001,
      question: { id: 9999999000 },
      content: '<p>forward regression</p>',
      excerpt: 'forward regression',
      author: { id: 'testauthor1', name: '测试作者' },
      voteup_count: 7, comment_count: 2,
    },
  }],
  paging: { is_end: false },
};

interface IngestPayload {
  records?: Array<{
    url?: string;
    method?: string;
    status?: number;
    source?: string;
    hasBody?: boolean;
    startedAt?: number;
    bodyBase64?: string | null;
    requestHeaders?: Record<string, string>;
    responseHeaders?: Record<string, string>;
  }>;
}

async function freePort(): Promise<number> {
  const s = http.createServer();
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
  const p = (s.address() as net.AddressInfo).port;
  await new Promise<void>((r) => s.close(() => r()));
  return p;
}

async function main(): Promise<void> {
  const ingestPort = await freePort();
  const wsPort = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-fwd-'));
  const received: Array<{ method?: string; url?: string; payload?: IngestPayload }> = [];

  const fakeIngest = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      let payload: IngestPayload | undefined;
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) { /* ignore */ }
      received.push({ method: req.method, url: req.url, payload });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  await new Promise<void>((r) => fakeIngest.listen(ingestPort, '127.0.0.1', r));

  const child = spawn(process.execPath, [
    '--import', 'tsx',
    path.join(ROOT, 'src/index.ts'),
    '--host', '127.0.0.1',
    '--port', String(wsPort),
    '--out', tmp,
    '--forward-url', `http://127.0.0.1:${ingestPort}/ingest`,
    '--quiet',
  ], { cwd: ROOT, stdio: 'ignore' });

  try {
    // 等 WS 端口能接受连接。
    let up = false;
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      try {
        const sock = net.connect(wsPort, '127.0.0.1');
        await new Promise((res, rej) => { sock.once('connect', res); sock.once('error', rej); });
        sock.destroy();
        up = true;
      } catch (_) { /* 还没起来 */ }
      if (up) break;
    }
    check('receiver listening', up, `wsPort=${wsPort}`);

    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}/pagetap`);
    const opened = await Promise.race([
      new Promise<boolean>((res) => ws.addEventListener('open', () => res(true), { once: true })),
      new Promise<boolean>((res) => setTimeout(() => res(false), 4000)),
    ]);
    check('WebSocket handshake', opened);

    const bodyBase64 = Buffer.from(JSON.stringify(FEEDS_BODY), 'utf8').toString('base64');
    const htmlBody = '<!doctype html><html><body>forward</body></html>';
    const now = Date.now();
    ws.send(JSON.stringify({
      type: 'event',
      payload: {
        records: [
        {
          id: 'fwd-json', url: FEEDS_URL,
          method: 'GET', status: 200, hasBody: true, bodyBase64,
          startedAt: now, source: 'fetch',
          requestHeaders: { cookie: 'a=1', authorization: 'Bearer t', 'content-type': 'application/json' },
          responseHeaders: { 'set-cookie': 'sid=1', 'content-type': 'application/json' },
        },
        {
          id: 'fwd-html', url: 'https://example.com/docs/page',
          method: 'GET', status: 200, hasBody: true,
          bodyBase64: Buffer.from(htmlBody, 'utf8').toString('base64'),
          startedAt: now, source: 'fetch',
        },
        {
          id: 'fwd-meta', url: 'https://example.com/img.png',
          method: 'GET', status: 200, hasBody: false,
          bodyBase64: null, startedAt: now, source: 'webRequest',
        },
        ],
      },
    }));

    // 转发是批量的（400ms）；留出批量窗口加 HTTP 往返的时间。
    for (let i = 0; i < 40 && received.length === 0; i++) await sleep(100);
    ws.close();

    check('ingest received one POST', received.length === 1, `count=${received.length}`);
    if (received.length) {
      const r = received[0]!;
      check('POST /ingest path', r.url === '/ingest', r.url);
      const recs = r.payload?.records || [];
      check('all three records forwarded (no JSON gate)', recs.length === 3);
      const rec = recs[0];
      check('CaptureRecord fields preserved',
        rec?.url === FEEDS_URL && rec?.method === 'GET' && rec?.status === 200 &&
        rec?.source === 'fetch' && rec?.hasBody === true && rec?.startedAt === now);
      const decoded = rec?.bodyBase64 ? Buffer.from(rec.bodyBase64, 'base64').toString('utf8') : '';
      let parsed: { data?: Array<{ object?: { id?: number } }> } = {};
      try { parsed = JSON.parse(decoded); } catch (_) { /* ignore */ }
      check('bodyBase64 intact and answer id preserved', parsed.data?.[0]?.object?.id === 9999999001);
      check('non-JSON body forwarded verbatim',
        recs[1]?.bodyBase64 ? Buffer.from(recs[1].bodyBase64, 'base64').toString('utf8') === htmlBody : false);
      check('bodyless record forwarded', recs[2]?.url === 'https://example.com/img.png' && recs[2]?.hasBody === false);
      check('sensitive headers stripped',
        !('cookie' in (rec?.requestHeaders || {})) &&
        !('authorization' in (rec?.requestHeaders || {})) &&
        !('set-cookie' in (rec?.responseHeaders || {})));
      check('non-sensitive headers preserved',
        rec?.requestHeaders?.['content-type'] === 'application/json' &&
        rec?.responseHeaders?.['content-type'] === 'application/json');
    }
  } finally {
    child.kill('SIGTERM');
    await sleep(300);
    if (!child.killed) child.kill('SIGKILL');
    await new Promise<void>((r) => fakeIngest.close(() => r()));
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
