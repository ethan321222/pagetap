/**
 * 记录查询服务的端到端回归。
 *
 * 起一个真实接收端进程，经 WebSocket 推入事件帧，
 * 再用统一的 POST /call 调用 records / recordStates 服务逐项验证过滤器：
 *   tabId / since / pattern / limit + 最新在前排序 + 仅元信息。
 *
 *   npm run records-test
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PROTOCOL_VERSION } from '@pagetap/protocol';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const port = 20000 + (process.pid % 10000);
const outDir = path.join(os.tmpdir(), `pagetap-records-test-${process.pid}`);

const results: Array<[string, boolean]> = [];
function check(label: string, ok: boolean): void {
  results.push([label, ok]);
  if (!ok) process.exitCode = 1;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface CallResult<T> {
  ok: boolean;
  data?: T;
  error?: { name: string; message: string };
}

async function callService<T>(name: string, request: Record<string, unknown> = {}, p = port): Promise<CallResult<T>> {
  const res = await fetch(`http://127.0.0.1:${p}/call`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, request }),
  });
  return (await res.json()) as CallResult<T>;
}

async function waitHealth(p = port, timeoutMs = 6000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await callService<{ clients: number }>('health', {}, p);
      if (r.ok) return true;
    } catch (_) { /* 还没起来 */ }
    await sleep(100);
  }
  return false;
}

interface RecData {
  count: number;
  matched: number;
  buffered: number;
  records: Array<Record<string, unknown>>;
}
interface StatesData {
  records: number;
  bySource: Record<string, number>;
  byMethod: Record<string, number>;
  byDecision: Record<string, number>;
  firstAt: number | null;
  lastAt: number | null;
  totalBodyBytes: number;
  withBody: number;
  buffered: number;
  entityCount: number;
  entityCounter: string;
}

async function pull(filter: Record<string, unknown> = {}, p = port): Promise<CallResult<RecData>> {
  return callService<RecData>('records', filter, p);
}

async function states(filter: Record<string, unknown> = {}): Promise<CallResult<StatesData>> {
  return callService<StatesData>('recordStates', filter);
}

function helloFrame(): string {
  return JSON.stringify({
    type: 'hello',
    payload: { client: 'records-test', version: PROTOCOL_VERSION, token: '' },
  });
}

function eventFrame(records: unknown[]): string {
  return JSON.stringify({ type: 'event', payload: { records } });
}

async function main(): Promise<void> {
  const child: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/index.ts', '--port', String(port), '--out', outDir, '--quiet'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let stderr = '';
  child.stderr?.on('data', (d) => { stderr += String(d); });

  try {
    check('receiver started (health ok)', await waitHealth());

    const ws = new WebSocket(`ws://127.0.0.1:${port}/pagetap`);
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error('ws error'));
    });
    ws.send(helloFrame());

    const base = Date.parse('2026-12-20T12:00:00Z');
    const body1 = JSON.stringify({ a: 1, list: [1, 2, 3] });
    const batch = [
      { id: 'r1', source: 'fetch', url: 'https://api.example.com/q/205/answers?limit=20', method: 'GET', status: 200, tabId: 7, startedAt: base + 1000, hasBody: true, bodySize: body1.length, bodyBase64: Buffer.from(body1, 'utf8').toString('base64') },
      { id: 'r2', source: 'xhr', url: 'https://api.example.com/q/205/answers?limit=20&offset=20', method: 'GET', status: 200, tabId: 7, startedAt: base + 2000, hasBody: true, bodySize: 120, bodyBase64: Buffer.from('second-body', 'utf8').toString('base64') },
      { id: 'r3', source: 'fetch', url: 'https://api.example.com/members/abc', method: 'GET', status: 200, tabId: 7, startedAt: base + 3000, hasBody: false },
      { id: 'r4', source: 'fetch', url: 'https://api.example.com/q/999/answers', method: 'GET', status: 404, tabId: 9, startedAt: base + 4000, hasBody: false },
    ];
    ws.send(eventFrame(batch));
    await sleep(400);
    ws.close();

    // 1) 全量拉取
    const all = await pull();
    check('records: ok=true', all.ok === true);
    check('records: buffered all 4', all.data?.buffered === 4);
    check('records: count is 4', all.data?.count === 4);
    check('records: newest first', all.data?.records?.[0]?.id === 'r4' && all.data?.records?.[3]?.id === 'r1');
    check('records: raw fields absent (no bodyBase64/headers)',
      all.data?.records?.every((r) => !('bodyBase64' in r) && !('requestHeaders' in r)) === true);
    check('records: tabId present', all.data?.records?.some((r) => r.tabId === 7) === true);

    // 1b) body 回放
    const r1 = all.data?.records?.find((r) => r.id === 'r1');
    check('records: body replay (r1 body round-trips)', r1?.body === body1);
    const r3 = all.data?.records?.find((r) => r.id === 'r3');
    check('records: bodyless record has no body field', r3 !== undefined && !('body' in r3));
    const noBody = await pull({ body: false });
    check('records: body=false strips bodies, keeps metadata',
      noBody.data?.count === 4 && noBody.data?.records?.every((r) => !('body' in r)) === true &&
      noBody.data?.records?.[0]?.id === 'r4');

    // 2) tabId 过滤
    const byTab = await pull({ tabId: 7 });
    check('records: tabId=7 -> 3', byTab.data?.count === 3 && byTab.data?.matched === 3);
    check('records: tabId=7 excludes r4', byTab.data?.records?.every((r) => r.tabId === 7) === true);

    // 3) pattern 过滤（不区分大小写）
    const byPattern = await pull({ pattern: 'answers' });
    check('records: pattern=answers -> 3', byPattern.data?.count === 3);
    const byPatternUpper = await pull({ pattern: 'ANSWERS' });
    check('records: pattern case-insensitive', byPatternUpper.data?.count === 3);

    // 4) since 过滤
    const bySince = await pull({ since: base + 2500 });
    check('records: since -> r3,r4', bySince.data?.count === 2 &&
      bySince.data?.records?.some((r) => r.id === 'r3') === true &&
      bySince.data?.records?.some((r) => r.id === 'r4') === true);

    // 5) limit
    const limited = await pull({ limit: 2 });
    check('records: limit=2 -> 2', limited.data?.count === 2);
    check('records: limit keeps newest', limited.data?.records?.[0]?.id === 'r4' && limited.data?.records?.[1]?.id === 'r3');

    // 6) 组合过滤
    const combined = await pull({ tabId: 7, pattern: 'members' });
    check('records: combined tabId+pattern -> 1 (r3)', combined.data?.count === 1 && combined.data?.records?.[0]?.id === 'r3');

    // 7) 非法参数由共享校验器拒绝
    const invalid = await callService('records', { tabId: 'abc' });
    check('records: invalid param rejected with invalid_call',
      invalid.ok === false && invalid.error?.name === 'invalid_call');

    // 8) recordStates 聚合
    const st = await states();
    check('recordStates: ok=true', st.ok === true);
    check('recordStates: records=4', st.data?.records === 4);
    check('recordStates: bySource fetch=3 xhr=1',
      st.data?.bySource.fetch === 3 && st.data?.bySource.xhr === 1);
    check('recordStates: byMethod GET=4', st.data?.byMethod.GET === 4);
    check('recordStates: totalBodyBytes=body1+120', st.data?.totalBodyBytes === body1.length + 120);
    check('recordStates: withBody=2', st.data?.withBody === 2);
    check('recordStates: time span first<last',
      st.data?.firstAt === base + 1000 && st.data?.lastAt === base + 4000);
    check('recordStates: buffered=4', st.data?.buffered === 4);
    check('recordStates: records is a count, no bodies leaked',
      typeof st.data?.records === 'number' && !('bodyBase64' in (st.data ?? {})));

    // 9) recordStates 遵守同样的过滤器
    const stTab = await states({ tabId: 7 });
    check('recordStates: tabId=7 -> 3', stTab.data?.records === 3);
    check('recordStates: tabId=7 bySource fetch=2 xhr=1',
      stTab.data?.bySource.fetch === 2 && stTab.data?.bySource.xhr === 1);
    const stPattern = await states({ pattern: 'members' });
    check('recordStates: pattern=members -> 1', stPattern.data?.records === 1);
    const stSince = await states({ since: base + 2500 });
    check('recordStates: since -> 2', stSince.data?.records === 2);
    const stEmpty = await states({ tabId: 999 });
    check('recordStates: no match -> records=0, null times',
      stEmpty.data?.records === 0 && stEmpty.data?.firstAt == null && stEmpty.data?.lastAt == null);
  } finally {
    child.kill('SIGTERM');
    try { fs.rmSync(outDir, { recursive: true, force: true }); } catch (_) { /* 忽略清理失败 */ }
  }

  // 阶段 2：环形缓冲边界 —— --ring-size 逐出 + --ring-body-mb 预算。
  const port2 = port + 1;
  const outDir2 = outDir + '-ring';
  const child2: ChildProcess = spawn(
    process.execPath,
    ['--import', 'tsx', 'src/index.ts', '--port', String(port2), '--out', outDir2, '--quiet',
     '--ring-size', '3', '--ring-body-mb', '1'],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  let stderr2 = '';
  child2.stderr?.on('data', (d) => { stderr2 += String(d); });
  try {
    check('ring: receiver started (health ok)', await waitHealth(port2));
    const ws2 = new WebSocket(`ws://127.0.0.1:${port2}/pagetap`);
    await new Promise<void>((resolve, reject) => {
      ws2.onopen = () => resolve();
      ws2.onerror = () => reject(new Error('ws error'));
    });
    ws2.send(helloFrame());

    const batch2 = [1, 2, 3, 4, 5].map((n) => ({
      id: `e${n}`, source: 'fetch', url: `https://api.example.com/p/${n}`,
      method: 'GET', status: 200, tabId: 1, startedAt: Date.now() + n,
      hasBody: true, bodySize: 10,
      bodyBase64: Buffer.from(`body-${n}`, 'utf8').toString('base64')
    }));
    ws2.send(eventFrame(batch2));
    await sleep(400);
    ws2.close();

    const ring = await pull({}, port2);
    check('ring: size capped at --ring-size=3', ring.data?.buffered === 3 && ring.data?.count === 3);
    check('ring: newest kept (e5,e4,e3)',
      ring.data?.records?.[0]?.id === 'e5' && ring.data?.records?.[2]?.id === 'e3');
    check('ring: evicted records gone', ring.data?.records?.some((r) => r.id === 'e1') !== true);
    check('ring: surviving bodies still replayable',
      ring.data?.records?.[0]?.body === 'body-5');
  } finally {
    child2.kill('SIGTERM');
    try { fs.rmSync(outDir2, { recursive: true, force: true }); } catch (_) { /* 忽略清理失败 */ }
  }

  for (const [label, ok] of results) {
    process.stdout.write(`${ok ? 'PASS' : 'FAIL'}  ${label}\n`);
  }
  const failed = results.filter(([, ok]) => !ok).length;
  process.stdout.write(`\n[records-test] ${results.length - failed}/${results.length} passed\n`);
  if (failed) {
    process.stderr.write(`[records-test] stderr from receiver:\n${(stderr + stderr2).slice(-2000)}\n`);
  }
}

main().catch((err) => {
  process.stderr.write(`[records-test] FATAL: ${String(err)}\n`);
  process.exitCode = 1;
});
