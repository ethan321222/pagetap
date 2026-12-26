/**
 * 服务调用回执回归：receiver 的 `Connection.resolveCallResult` 必须把
 * `callResult` 帧的 payload（统一 ServiceResult）原样转给等待中的 `call()`。
 *
 * 本测试用手工构造的 WebSocket 帧驱动真实 Connection，不走网络、
 * 不起扩展、不落库。
 *
 *   npm run rpc-test
 */
import type { Socket } from 'node:net';
import { Connection } from '../src/ws-server.js';
import { deserializeError, SelectorTimeoutError, WaitTimeoutError } from '@pagetap/protocol';
import type { ServiceCall, ServiceResult } from '@pagetap/protocol';

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { pass++; console.log(`  PASS  ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.error(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

/** 极简 socket 替身：Connection 只用到这五个成员。 */
function fakeSocket(): { sock: Socket; written: Buffer[] } {
  const written: Buffer[] = [];
  const s: Record<string, unknown> = {
    destroyed: false,
    setNoDelay: () => undefined,
    setTimeout: () => undefined,
    on: () => undefined,
    write: (chunk: Buffer) => { written.push(chunk); return true; },
    destroy: () => { s.destroyed = true; }
  };
  return { sock: s as unknown as Socket, written };
}

/** 解码 Connection 写出的服务端→客户端非掩码文本帧。 */
function serverFramePayload(buf: Buffer): string {
  const len = (buf[1] ?? 0) & 0x7f;
  let off = 2;
  let n = len;
  if (len === 126) { n = buf.readUInt16BE(2); off = 4; }
  else if (len === 127) { n = Number(buf.readBigUInt64BE(2)); off = 10; }
  return buf.subarray(off, off + n).toString('utf8');
}

/** 构造客户端→服务端的掩码文本帧（RFC 6455，与 Chrome 发送的一致）。 */
function clientFrame(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  let head: Buffer;
  if (payload.length < 126) {
    head = Buffer.alloc(2);
    head[0] = 0x81; // FIN + TEXT
    head[1] = 0x80 | payload.length;
  } else {
    head = Buffer.alloc(4);
    head[0] = 0x81;
    head[1] = 0x80 | 126;
    head.writeUInt16BE(payload.length, 2);
  }
  const masked = Buffer.from(payload);
  for (let i = 0; i < masked.length; i++) masked[i] = (masked[i] ?? 0) ^ (mask[i & 3] ?? 0);
  return Buffer.concat([head, mask, masked]);
}

/** 发起一个 call，返回 { id, promise }，id 取自实际写出的帧。 */
function startCall(conn: Connection, written: Buffer[], name: ServiceCall['name']): {
  id: string;
  promise: Promise<ServiceResult<unknown>>;
} {
  const before = written.length;
  const service = { name, request: { tabId: 42 } } as ServiceCall;
  const promise = conn.call(service, 5000);
  const frame = written[before];
  if (!frame) throw new Error('call() wrote no frame');
  const sent = JSON.parse(serverFramePayload(frame)) as { type?: string; id?: string };
  if (sent.type !== 'call' || typeof sent.id !== 'string') throw new Error('bad call frame');
  return { id: sent.id, promise };
}

function reply(conn: Connection, msg: Record<string, unknown>): void {
  conn.onData(clientFrame(JSON.stringify(msg)));
}

async function main(): Promise<void> {
  // --- 1. 结构化错误原样到达 ----------------------------------------------
  {
    const { sock, written } = fakeSocket();
    const conn = new Connection(sock, {});
    const { id, promise } = startCall(conn, written, 'waitContent');
    reply(conn, {
      type: 'callResult', id,
      payload: {
        ok: false,
        error: {
          name: 'selector_timeout',
          message: 'waitContent: selector never matched',
          timedOut: false, via: 'content', tabId: 42, elapsedMs: 523,
        },
      },
    });
    const r = await promise;
    check('failure reply resolves (not rejects)', true);
    check('failure ok=false', r.ok === false);
    if (r.ok) throw new Error('unexpected success');
    check('error name is the sole discriminator', r.error.name === 'selector_timeout', r.error.name);
    check('error keeps timedOut', r.error.timedOut === false, String(r.error.timedOut));
    check('error keeps via/tabId/elapsedMs',
      r.error.via === 'content' && r.error.tabId === 42 && r.error.elapsedMs === 523);
    check('error keeps message', /selector never matched/.test(r.error.message));
    check('transport envelope not leaked to payload', !('type' in r) && !('id' in r) && !('data' in r));
    check('deserializeError restores subclass', deserializeError(r.error) instanceof SelectorTimeoutError);
    conn.destroy();
  }

  // --- 2. 成功路径保留 data -----------------------------------------------
  {
    const { sock, written } = fakeSocket();
    const conn = new Connection(sock, {});
    const { id, promise } = startCall(conn, written, 'getPageState');
    reply(conn, {
      type: 'callResult', id,
      payload: { ok: true, data: { state: { scrollY: 1200 }, elapsedMs: 9 } },
    });
    const r = await promise;
    check('success ok=true', r.ok === true);
    if (!r.ok) throw new Error('unexpected failure');
    const data = r.data as { state?: { scrollY?: number }; elapsedMs?: number };
    check('success keeps data payload', data.state?.scrollY === 1200);
    check('success keeps elapsedMs', data.elapsedMs === 9);
    conn.destroy();
  }

  // --- 3. 未知 id 被忽略；真正的 pending 仍会 resolve ----------------------
  {
    const { sock, written } = fakeSocket();
    const conn = new Connection(sock, {});
    const first = startCall(conn, written, 'status');
    reply(conn, {
      type: 'callResult', id: 'call-does-not-exist',
      payload: { ok: false, error: { name: 'no_response', message: 'no response' } },
    });
    let settled = false;
    void first.promise.then(() => { settled = true; });
    await new Promise((r) => setImmediate(r));
    check('unknown id does not resolve the pending request', settled === false);
    reply(conn, {
      type: 'callResult', id: first.id,
      payload: { ok: true, data: { clients: 1 } },
    });
    const r = await first.promise;
    check('matching id resolves afterwards', r.ok === true);
    conn.destroy();
  }

  // --- 4. 错误名与 unicode 文案经 JSON 过线端到端存活 ----------------------
  {
    const { sock, written } = fakeSocket();
    const conn = new Connection(sock, {});
    const { id, promise } = startCall(conn, written, 'waitNavigation');
    reply(conn, {
      type: 'callResult', id,
      payload: {
        ok: false,
        error: {
          name: 'timeout',
          message: '等待 webNavigation.onCompleted 超时（30000ms）',
          timedOut: true, via: 'webNavigation', tabId: 7, elapsedMs: 30004,
        },
      },
    });
    const r = await promise;
    if (r.ok) throw new Error('unexpected success');
    check('error name survives the wire', r.error.name === 'timeout', r.error.name);
    check('deserializeError restores timeout subclass', deserializeError(r.error) instanceof WaitTimeoutError);
    check('diagnostics survive the wire',
      r.error.timedOut === true && r.error.elapsedMs === 30004);
    check('unicode error text intact', /超时/.test(r.error.message));
    conn.destroy();
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
