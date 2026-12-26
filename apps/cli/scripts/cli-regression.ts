/**
 * CLI 回归：进程内用 node:http 桩接收端验证 run(argv, io) 的完整行为。
 *
 * 不 import 任何 apps/server 代码 —— CLI 与接收端之间只有 HTTP 契约：
 * 请求体必须是 ServiceCall，响应按 ServiceResult 渲染。这里锁死的是：
 * argv → ServiceCall 映射、本地字段校验、退出码、stdout/stderr 分流、
 * 缺省 tab 规则、传输错误折叠，以及帮助文本由协议规格生成。
 *
 *   npm run cli-test -w @pagetap/cli
 */
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { NoResponseError, PROTOCOL_VERSION, serializeError } from '@pagetap/protocol';
import { run } from '../src/index.js';
import type { RunHooks } from '../src/index.js';
import type { Io } from '../src/core/io.js';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

/** 键排序后的规范 JSON：与期望对象做顺序无关的深比较。 */
function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canon(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface StubReply {
  /** ServiceResult 响应体。 */
  body?: unknown;
  /** 原始响应文本（非 JSON 场景）。 */
  raw?: string;
  status?: number;
  delayMs?: number;
}

interface Stub {
  endpoint: string;
  calls: Array<Record<string, unknown>>;
  enqueue(...replies: StubReply[]): void;
  close(): Promise<void>;
}

/** 桩接收端：按入队顺序回包，记录每条 /call 请求体。 */
async function startStub(): Promise<Stub> {
  const queue: StubReply[] = [];
  const calls: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    res.on('error', () => undefined);
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let call: Record<string, unknown> = {};
      try { call = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { /* 保留 {} */ }
      calls.push(call);
      const reply = queue.shift() ?? {
        body: { ok: false, error: { name: 'unknown', message: 'stub: no reply queued' } },
      };
      void (async () => {
        if (reply.delayMs) await sleep(reply.delayMs);
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(reply.status ?? 200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(reply.raw !== undefined ? reply.raw : JSON.stringify(reply.body));
      })();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    calls,
    enqueue: (...replies) => { queue.push(...replies); },
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    }),
  };
}

interface Captured {
  code: number;
  stdout: string;
  stderr: string;
}

async function exec(
  argv: string[],
  env: Record<string, string | undefined> = {},
  hooks?: RunHooks,
): Promise<Captured> {
  let stdout = '';
  let stderr = '';
  const io: Io = {
    out: (text) => { stdout += text; },
    err: (text) => { stderr += text; },
    env,
    fetch: globalThis.fetch,
  };
  const code = await run(argv, io, hooks);
  return { code, stdout, stderr };
}

/** 取一个当前空闲的本地端口（listen 0 再关掉），用于模拟「接收端未运行」。 */
async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

function lastCall(stub: Stub): Record<string, unknown> {
  return stub.calls[stub.calls.length - 1] ?? {};
}

function parseJson(text: string): Record<string, any> {
  try { return JSON.parse(text) as Record<string, any>; } catch { return {}; }
}

async function main(): Promise<void> {
  const stub = await startStub();
  const env = { PAGETAP_ENDPOINT: stub.endpoint };
  try {
    // ── 0. 协议层：普通 Error 作为 cause 只压成叶子，不得无限递归 ────
    const wireWithCause = serializeError(new NoResponseError('boom', { cause: new TypeError('fetch failed') }));
    check('serializeError collapses plain-Error cause to a leaf',
      wireWithCause.cause?.name === 'unknown' && wireWithCause.cause?.message === 'fetch failed',
      JSON.stringify(wireWithCause));

    // ── 1. 别名 → ServiceCall；成功只写 stdout；退出码 0 ────────────
    stub.enqueue({ body: { ok: true, data: { tabs: [], count: 0 } } });
    let r = await exec(['tabs'], env);
    check('tabs → getTabList {}',
      r.code === 0 && canon(lastCall(stub)) === canon({ name: 'getTabList', request: {} }),
      canon(lastCall(stub)));
    check('success writes data JSON to stdout, stderr stays empty',
      r.stderr === '' && canon(parseJson(r.stdout)) === canon({ tabs: [], count: 0 }));

    // ── 2. 位置参数 + --tab 别名 + 命令默认字段 ─────────────────────
    stub.enqueue({ body: { ok: true, data: { tabId: 7, format: 'text', content: 'hi' } } });
    r = await exec(['read', 'h1', '--tab', '7'], env);
    check('read maps selector positional, --tab alias, format=text default',
      r.code === 0 && canon(lastCall(stub)) === canon({
        name: 'getDom', request: { tabId: 7, format: 'text', selector: 'h1', frameId: 0 },
      }),
      canon(lastCall(stub)));

    // ── 3. 通用 call：kebab-case 与 --flag=value ────────────────────
    stub.enqueue({ body: { ok: true, data: { content: '<p>' } } });
    r = await exec(['call', 'getDom', '--tab-id', '7', '--selector=h1'], env);
    check('call getDom accepts kebab-case and --flag=value',
      r.code === 0 && canon(lastCall(stub)) === canon({
        name: 'getDom', request: { tabId: 7, format: 'html', selector: 'h1', frameId: 0 },
      }),
      canon(lastCall(stub)));

    // ── 4. 布尔取反 --no-body 与数值字段 ────────────────────────────
    stub.enqueue({ body: { ok: true, data: { records: [], count: 0, matched: 0, buffered: 0 } } });
    r = await exec(['records', '--pattern', 'feeds', '--limit', '5', '--no-body', '--tab', '3'], env);
    check('records --no-body / limit / pattern / tab',
      r.code === 0 && canon(lastCall(stub)) === canon({
        name: 'records', request: { tabId: 3, pattern: 'feeds', limit: 5, body: false },
      }),
      canon(lastCall(stub)));

    // ── 5. JSON 对象字段（union string|object 优先解析 JSON）───────────
    stub.enqueue({ body: { ok: true, data: { status: 200 } } });
    r = await exec([
      'call', 'fetchPage', '--tab', '7', '--url', 'https://x.test/a',
      '--method', 'POST', '--headers', '{"x-a":"1"}', '--body', '{"k":1}',
    ], env);
    check('JSON-looking --headers / --body become objects',
      r.code === 0 && canon(lastCall(stub)) === canon({
        name: 'fetchPage',
        request: {
          tabId: 7, url: 'https://x.test/a', method: 'POST',
          headers: { 'x-a': '1' }, body: { k: 1 }, world: 'ISOLATED',
        },
      }),
      canon(lastCall(stub)));

    // ── 6. 类型错误在本地拒绝（不发请求），退出码 2 ───────────────────
    let before = stub.calls.length;
    r = await exec(['call', 'getDom', '--tab', 'abc'], env);
    const err6 = parseJson(r.stderr);
    check('non-numeric tabId rejected locally with exit 2',
      r.code === 2 && err6.name === 'invalid_call' && /tabId/.test(String(err6.message)) && stub.calls.length === before,
      r.stderr.trim());

    // ── 7. 未知字段 ────────────────────────────────────────────────
    r = await exec(['call', 'status', '--bogus', '1'], env);
    const err7 = parseJson(r.stderr);
    check('unknown field rejected locally',
      r.code === 2 && err7.name === 'invalid_call' && /bogus/.test(String(err7.message)), r.stderr.trim());

    // ── 8. 未知 / 缺失命令 ─────────────────────────────────────────
    r = await exec(['frobnicate'], env);
    const err8 = parseJson(r.stderr);
    check('unknown command → exit 2 + invalid_call',
      r.code === 2 && err8.name === 'invalid_call' && /unknown command/.test(String(err8.message)), r.stderr.trim());

    r = await exec(['readd', 'h1'], env);
    const err8b = parseJson(r.stderr);
    check('near-miss command suggests the right one',
      r.code === 2 && /did you mean "read"/.test(String(err8b.message)), r.stderr.trim());

    // 开头的 -- 只是「选项到此为止」，与 pt read 等价，仍然照常调用服务
    stub.enqueue({ body: { ok: true, data: { content: 'hi' } } });
    r = await exec(['--', 'read', 'h1', '--tab', '1'], env);
    check('leading -- is transparent to dispatch',
      r.code === 0 && canon(lastCall(stub)) === canon({
        name: 'getDom', request: { tabId: 1, format: 'text', selector: 'h1', frameId: 0 },
      }), canon(lastCall(stub)));

    r = await exec(['--', 'nope'], env);
    const err8c = parseJson(r.stderr);
    check('leading -- still reports unknown command (not missing)',
      r.code === 2 && /unknown command "nope"/.test(String(err8c.message)), r.stderr.trim());

    // 宿主自带命令名只用于拼写建议：`serve` → server，但 CLI 自身不认识 server
    r = await exec(['serve'], env, { extraCommandNames: ['server'] });
    const err8d = parseJson(r.stderr);
    check('host command names feed typo suggestions only',
      r.code === 2 && /did you mean "server"/.test(String(err8d.message)), r.stderr.trim());
    r = await exec(['server'], env, { extraCommandNames: ['server'] });
    check('host command names are not executed by CLI',
      r.code === 2 && /unknown command "server"/.test(String(parseJson(r.stderr).message)), r.stderr.trim());

    before = stub.calls.length;
    r = await exec([], env);
    check('no command → root help, exit 0, no HTTP',
      r.code === 0 && r.stdout.includes('pt call <service>') && r.stderr === '' && stub.calls.length === before,
      r.stdout.split('\n')[0] ?? '');

    // ── 9. --tab 与显式 tabId 冲突 / 位置参数缺失 ───────────────────
    r = await exec(['call', 'getDom', '--tab', '1', '--tabId', '2'], env);
    check('--tab conflict with explicit tabId → invalid_call',
      r.code === 2 && /conflicts/.test(String(parseJson(r.stderr).message)), r.stderr.trim());

    r = await exec(['open'], env);
    check('missing required positional → exit 2 + invalid_call',
      r.code === 2 && parseJson(r.stderr).name === 'invalid_call' && /required/.test(String(parseJson(r.stderr).message)),
      r.stderr.trim());

    // ── 10. 服务失败原样透传：退出码 1、stderr 输出 error、stdout 为空 ──
    stub.enqueue({ body: { ok: false, error: { name: 'no_tab', message: 'tab does not exist', tabId: 99 } } });
    r = await exec(['meta', '--tab', '99'], env);
    const err10 = parseJson(r.stderr);
    check('service failure → exit 1, error on stderr only',
      r.code === 1 && r.stdout === '' && err10.name === 'no_tab'
      && err10.message === 'tab does not exist' && err10.tabId === 99,
      r.stderr.trim());

    // ── 11. --envelope 输出完整 ServiceResult ──────────────────────
    stub.enqueue({ body: { ok: true, data: { tabId: 5 } } });
    r = await exec(['meta', '--tab', '5', '--envelope'], env);
    check('--envelope prints full ServiceResult',
      r.code === 0 && canon(parseJson(r.stdout)) === canon({ ok: true, data: { tabId: 5 } }), r.stdout.trim());

    // ── 12. 缺省 tab：只读命令回退到活动 tab（先 getTabList）──────────
    before = stub.calls.length;
    stub.enqueue(
      {
        body: {
          ok: true,
          data: {
            tabs: [{ tabId: 5, url: 'https://a.test', title: 'A', active: true, windowId: 1, status: 'complete' }],
            count: 1,
          },
        },
      },
      { body: { ok: true, data: { tabId: 5, elements: [], count: 0 } } },
    );
    r = await exec(['snapshot'], env);
    const autoCalls = stub.calls.slice(before).map(canon);
    check('read-only command resolves active tab via getTabList',
      r.code === 0 && autoCalls.length === 2
      && autoCalls[0] === canon({ name: 'getTabList', request: {} })
      && autoCalls[1] === canon({ name: 'getInteractives', request: { tabId: 5 } }),
      autoCalls.join(' | '));

    // ── 13. $PAGETAP_TAB 优先，不调用 getTabList ───────────────────
    before = stub.calls.length;
    stub.enqueue({ body: { ok: true, data: { tabId: 9, title: 'B' } } });
    r = await exec(['meta'], { ...env, PAGETAP_TAB: '9' });
    check('$PAGETAP_TAB supplies default tabId without getTabList',
      r.code === 0 && stub.calls.length === before + 1
      && canon(lastCall(stub)) === canon({ name: 'getPageMeta', request: { tabId: 9 } }),
      canon(lastCall(stub)));

    // ── 14. 写操作缺省 tab 不回退活动 tab ──────────────────────────
    before = stub.calls.length;
    r = await exec(['close'], env);
    const err14 = parseJson(r.stderr);
    check('write command without tab fails as missing_tabid with no request',
      r.code === 1 && err14.name === 'missing_tabid' && stub.calls.length === before, r.stderr.trim());

    // ── 15. 无法连接接收端 → no_response ───────────────────────────
    const dead = await startStub();
    const deadEndpoint = dead.endpoint;
    await dead.close();
    r = await exec(['health'], { PAGETAP_ENDPOINT: deadEndpoint });
    const err15 = parseJson(r.stderr);
    check('unreachable receiver → no_response with "pt server start" hint',
      r.code === 1 && err15.name === 'no_response' && /pt server start/.test(String(err15.message)), r.stderr.trim());

    // ── 16. 客户端超时 → rpc_timeout ───────────────────────────────
    stub.enqueue({
      delayMs: 200,
      body: { ok: true, data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 0, path: '/pagetap' } },
    });
    r = await exec(['health', '--timeout', '40'], env);
    check('client timeout → rpc_timeout exit 1',
      r.code === 1 && parseJson(r.stderr).name === 'rpc_timeout', r.stderr.trim());

    // ── 17. 非 JSON 与畸形信封 ─────────────────────────────────────
    stub.enqueue({ raw: '<html>oops</html>', status: 500 });
    r = await exec(['health'], env);
    check('non-JSON response → no_response',
      r.code === 1 && parseJson(r.stderr).name === 'no_response', r.stderr.trim());

    stub.enqueue({ body: { ok: true } });
    r = await exec(['health'], env);
    check('malformed ServiceResult → no_response',
      r.code === 1 && parseJson(r.stderr).name === 'no_response', r.stderr.trim());

    // ── 18. --pretty 表格 ─────────────────────────────────────────
    stub.enqueue({
      body: {
        ok: true,
        data: {
          tabs: [
            { tabId: 1, url: 'https://a.test', title: 'Alpha', active: true, windowId: 1, status: 'complete' },
            { tabId: 2, url: 'https://b.test', title: 'Beta', active: false, windowId: 1, status: 'loading' },
          ],
          count: 2,
        },
      },
    });
    r = await exec(['tabs', '--pretty'], env);
    check('--pretty renders tabs as aligned table',
      r.code === 0
      && /tabId\s+active\s+status\s+title\s+url\s+windowId/.test(r.stdout)
      && /Alpha/.test(r.stdout) && /Beta/.test(r.stdout) && !/\{/.test(r.stdout),
      r.stdout.split('\n')[0] ?? '');

    // ── 19. status 组合：有扩展连接调 health + status ───────────────
    before = stub.calls.length;
    stub.enqueue(
      { body: { ok: true, data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 1, path: '/pagetap' } } },
      { body: { ok: true, data: { enabled: true, connected: true, queued: 0, dropped: 0, sent: 1, received: 2 } } },
    );
    r = await exec(['status'], env);
    const statusData = parseJson(r.stdout);
    check('status = health + status when extension connected',
      r.code === 0 && stub.calls.length === before + 2
      && canon(statusData.receiver) === canon({ service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 1, path: '/pagetap' })
      && statusData.extension?.enabled === true,
      r.stdout.trim());

    // ── 20. status 无扩展连接：extension = null，只调一次 ────────────
    before = stub.calls.length;
    stub.enqueue({ body: { ok: true, data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 0, path: '/pagetap' } } });
    r = await exec(['status'], env);
    check('status with no extension → extension null, single call',
      r.code === 0 && stub.calls.length === before + 1 && parseJson(r.stdout).extension === null,
      r.stdout.trim());

    // ── 21. doctor：健康 / 不健康 ──────────────────────────────────
    stub.enqueue(
      { body: { ok: true, data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 1, path: '/pagetap' } } },
      { body: { ok: true, data: { enabled: true, connected: true, queued: 0, dropped: 0, sent: 0, received: 0 } } },
    );
    r = await exec(['doctor'], env);
    const healthy = parseJson(r.stdout);
    check('doctor healthy → exit 0, all checks pass',
      r.code === 0 && healthy.ok === true && Array.isArray(healthy.checks)
      && healthy.checks.length === 4 && healthy.checks.every((c: { ok: boolean }) => c.ok === true),
      r.stdout.trim());

    before = stub.calls.length;
    stub.enqueue({ body: { ok: true, data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 0, path: '/pagetap' } } });
    r = await exec(['doctor', '--pretty'], env);
    check('doctor unhealthy → exit 1, extension check fails, pretty table',
      r.code === 1 && /extension\s+false/.test(r.stdout) && stub.calls.length === before + 1,
      r.stdout.trim().split('\n').filter((l) => l.includes('extension')).join(' | '));

    // ── 22. --endpoint 覆盖 $PAGETAP_ENDPOINT ──────────────────────
    stub.enqueue({ body: { ok: true, data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 0, path: '/pagetap' } } });
    r = await exec(['health', '--endpoint', stub.endpoint], { PAGETAP_ENDPOINT: deadEndpoint });
    check('--endpoint flag overrides $PAGETAP_ENDPOINT', r.code === 0, r.stderr.trim());

    // ── 23. 帮助：根 / 别名 / 服务字段，且不发 HTTP ─────────────────
    before = stub.calls.length;
    r = await exec(['--help'], env);
    check('--help prints root help without HTTP',
      r.code === 0 && r.stdout.includes('pt call <service>') && r.stdout.includes('退出码')
      && stub.calls.length === before && r.stderr === '');

    r = await exec(['help', 'read'], env);
    check('help read shows positional and effective default format "text"',
      r.code === 0 && r.stdout.includes('--selector')
      && /--format <html\|text>\s+default "text"/.test(r.stdout),
      r.stdout.split('\n').find((line) => line.includes('--format')) ?? '');

    r = await exec(['call', 'records', '--help'], env);
    check('call records --help derived from protocol FieldSpec',
      r.code === 0 && r.stdout.includes('--limit') && r.stdout.includes('--body') && r.stdout.includes('--pattern'));

    r = await exec(['call', '--help'], env);
    check('call --help lists all services',
      r.code === 0 && ['getDom', 'executeScript', 'health', 'entityState'].every((name) => r.stdout.includes(name)));
    check('help never performs HTTP calls', stub.calls.length === before);

    // ── 23b. 版本查询：--version / -v / version，不发 HTTP ─────────────
    before = stub.calls.length;
    for (const flag of ['--version', '-v', 'version']) {
      r = await exec([flag], env);
      check(`version (${flag}) prints version without HTTP`,
        r.code === 0 && r.stdout.includes(PROTOCOL_VERSION) && r.stderr === '' && stub.calls.length === before,
        `code=${r.code} out=${r.stdout.trim()}`);
    }

    // ── 23c. 未知帮助目标：报错 + 拼写建议，不再静默打印根帮助 ──────────
    r = await exec(['help', 'raed'], env);
    check('help <typo> reports invalid_call with did-you-mean suggestion',
      r.code === 2 && parseJson(r.stderr).name === 'invalid_call'
      && /did you mean "read"/.test(String(parseJson(r.stderr).message)),
      r.stderr.trim());

    r = await exec(['help', 'serve'], env, { extraCommandNames: ['server'] });
    check('help <typo> suggestions include host command names',
      r.code === 2 && /did you mean "server"/.test(String(parseJson(r.stderr).message)),
      r.stderr.trim());

    r = await exec(['help', 'nothinglikethis'], env);
    check('help <unknown> without close candidate → invalid_call (exit 2)',
      r.code === 2 && parseJson(r.stderr).name === 'invalid_call', r.stderr.trim());

    r = await exec(['call', 'recrods', '--help'], env);
    check('unknown service in call <typo> --help suggests the right service',
      r.code === 2 && /did you mean "records"/.test(String(parseJson(r.stderr).message)), r.stderr.trim());

    // ── 24. ensureReachable 钩子：仅「连接被拒」触发，最多一次，失败不影响原错误 ──
    {
      const closedEndpoint = `http://127.0.0.1:${await freePort()}`;
      let hookCalls = 0;

      r = await exec(['health', '--endpoint', closedEndpoint], {});
      check('no hook → connection refused stays no_response (code 1)',
        r.code === 1 && parseJson(r.stderr).name === 'no_response', r.stderr.trim());

      r = await exec(['health', '--endpoint', closedEndpoint], {}, {
        ensureReachable: () => { hookCalls++; return false; },
      });
      check('hook returning false → original error kept, hook called once',
        r.code === 1 && parseJson(r.stderr).name === 'no_response' && hookCalls === 1, `calls=${hookCalls}`);

      hookCalls = 0;
      r = await exec(['health', '--endpoint', closedEndpoint], {}, {
        ensureReachable: () => { hookCalls++; throw new Error('boom'); },
      });
      check('hook throwing is swallowed → original error kept',
        r.code === 1 && parseJson(r.stderr).name === 'no_response' && hookCalls === 1, `calls=${hookCalls}`);

      // 钩子把服务拉起来后返回 true → 同一请求自动重试一次并成功
      const port = Number(new URL(closedEndpoint).port);
      let revived: http.Server | undefined;
      hookCalls = 0;
      r = await exec(['health', '--endpoint', closedEndpoint], {}, {
        ensureReachable: (endpoint) => {
          hookCalls++;
          if (endpoint !== closedEndpoint) return false;
          revived = http.createServer((req, res) => {
            req.resume();
            req.on('end', () => {
              res.writeHead(200, { 'content-type': 'application/json' });
              res.end(JSON.stringify({
                ok: true,
                data: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 0 },
              }));
            });
          });
          return new Promise<boolean>((resolve) => {
            revived!.listen(port, '127.0.0.1', () => resolve(true));
          });
        },
      });
      check('hook starts service → same call retried once and succeeds',
        r.code === 0 && parseJson(r.stdout).service === 'pagetap-receiver' && hookCalls === 1,
        `${r.stdout.trim()} / calls=${hookCalls}`);
      await new Promise<void>((resolve) => { revived ? revived.close(() => resolve()) : resolve(); });

      // 响应畸形（带 status）不是「连接被拒」：不得触发钩子
      hookCalls = 0;
      stub.enqueue({ raw: 'not json' });
      r = await exec(['tabs', '--endpoint', stub.endpoint], {}, {
        ensureReachable: () => { hookCalls++; return true; },
      });
      check('malformed response never triggers hook',
        r.code === 1 && hookCalls === 0, `calls=${hookCalls}`);
    }
  } finally {
    await stub.close();
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
