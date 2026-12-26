'use strict';
/**
 * 扩展侧线协议与失败回执回归：
 *
 *   - offscreen 发出的帧必须是统一 WsFrame（hello / ping / event / callResult）
 *   - 入站 `call` 帧经 MSG_RPC 到 SW，结果以 `callResult` 帧原样回传
 *   - 错误只以 ServiceErrorWire 传输，`name` 是唯一判别字段，
 *     结构化诊断字段（timedOut / via / tabId / elapsedMs / message）不丢失
 *
 * 方法：把真实的 protocol.ts + offscreen.ts 装进 vm 沙箱，配上 mock 的
 * chrome.* API 和 WebSocket，驱动真实帧穿过 handleCall，断言发出的帧。
 * 无需浏览器。
 *
 *   node scripts/rpc-failure-regression.ts
 */
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');

function loadTs(rel) {
  // 源码里有 `import '@pagetap/protocol'`，bundle 把依赖内联成单个
  // IIFE——与浏览器产物同构。
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, rel)],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    logLevel: 'silent'
  });
  return out.outputFiles[0].text;
}

// ---- 宿主侧替身 ----------------------------------------------------------

const wsSent = [];      // offscreen 写给接收端的所有帧
const rpcCalls = [];    // 到达 service worker 的 PAGETAP_RPC 消息
const logs = [];
const store = {};
let rpcReply = null;    // 配置的 SW ServiceResult 回复（值或函数）
let rpcThrow = null;    // 配置的 sendMessage 传输错误
let lastWs = null;
let runtimeListener = null; // offscreen 注册的 chrome.runtime.onMessage 监听器

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  url: string;
  readyState: number;
  bufferedAmount: number;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  constructor(url) {
    this.url = String(url);
    this.readyState = MockWebSocket.CONNECTING;
    this.bufferedAmount = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    lastWs = this;
  }
  send(data) {
    try { wsSent.push(JSON.parse(String(data))); } catch (_) { /* 忽略 */ }
    return true;
  }
  close() { this.readyState = MockWebSocket.CLOSED; }
}

const chromeMock = {
  runtime: {
    lastError: undefined,
    sendMessage(msg) {
      if (msg && msg.type === 'PAGETAP_RPC') {
        rpcCalls.push(msg);
        if (rpcThrow) {
          const e = rpcThrow;
          rpcThrow = null;
          return Promise.reject(e);
        }
        return Promise.resolve(typeof rpcReply === 'function' ? rpcReply(msg) : rpcReply);
      }
      return Promise.resolve({ ok: true });
    },
    onMessage: { addListener(fn) { runtimeListener = fn; } }
  },
  storage: {
    local: {
      get(key, cb) {
        if (typeof cb === 'function') {
          cb(typeof key === 'string' && key in store ? { [key]: store[key] } : {});
          return undefined;
        }
        return Promise.resolve({});
      },
      set(obj, cb) { Object.assign(store, obj || {}); if (cb) cb(); },
      remove(key, cb) { delete store[key]; if (cb) cb(); }
    },
    onChanged: { addListener() {} }
  }
};

const sandbox: Record<string, any> = {
  console: {
    log: (...a) => logs.push(a.map(String).join(' ')),
    error: (...a) => logs.push('ERR ' + a.map(String).join(' ')),
    warn: () => {}
  },
  URL,
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id),
  setInterval: () => 0,        // 心跳不能把测试进程拖住不退出
  clearInterval: () => {},
  WebSocket: MockWebSocket,
  chrome: chromeMock,
  crypto: { randomUUID: () => 'test-uuid-' + Math.random() }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);

vm.runInContext(loadTs('src/protocol.ts'), sandbox, { filename: 'protocol.ts' });
vm.runInContext(loadTs('src/offscreen.ts'), sandbox, { filename: 'offscreen.ts' });

// ---- 测试夹具 ------------------------------------------------------------

let failures = 0;
function check(name, ok, detail = '') {
  process.stdout.write((ok ? 'PASS  ' : 'FAIL  ') + name + (detail ? ' — ' + detail : '') + '\n');
  if (!ok) failures++;
}

const tick = () => new Promise((r) => setImmediate(r));
let seq = 0;

/** 经 ws.onmessage 送入一帧真实 call，返回它的 callResult 回包。 */
async function runCall(name, request) {
  const id = 'call-test-' + (++seq);
  lastWs.onmessage({ data: JSON.stringify({ type: 'call', id, payload: { name, request: request || {} } }) });
  await tick();
  await tick();
  for (let i = wsSent.length - 1; i >= 0; i--) {
    const m = wsSent[i];
    if (m && m.type === 'callResult' && m.id === id) return m;
  }
  return null;
}

function sendFrame(frame) {
  lastWs.onmessage({ data: JSON.stringify(frame) });
}

async function main() {
  await tick();
  check('offscreen booted and opened a socket', !!lastWs);
  if (!lastWs) throw new Error('boot failed');
  // Chrome 在派发 onopen *之前*就把 readyState 翻成 OPEN；照做。
  lastWs.readyState = MockWebSocket.OPEN;
  lastWs.onopen();
  check('socket marked OPEN after onopen', lastWs.readyState === MockWebSocket.OPEN);

  const P = sandbox.PAGETAP;
  check('protocol PAGETAP global installed', !!(P && P.ERROR_NAMES && P.ERRORS));
  const hello = wsSent.find((m) => m.type === 'hello');
  check('hello uses unified frame payload',
    !!hello && hello.payload && hello.payload.client === 'pagetap-extension' &&
    typeof hello.payload.version === 'string' && typeof hello.payload.token === 'string');
  check('hello has no flat top-level fields', !!hello && !('version' in hello) && !('token' in hello));

  // ping/pong 对称
  sendFrame({ type: 'ping', payload: { at: 123 } });
  await tick();
  const pong = wsSent.find((m) => m.type === 'pong');
  check('ping answered with pong frame', !!pong && pong.payload && typeof pong.payload.at === 'number');

  // 采集事件走 event 帧
  const beforeEvent = wsSent.length;
  runtimeListener({ type: 'PAGETAP_PUSH', records: [{ url: 'https://x.com/a', hasBody: false }] });
  await tick();
  const eventFrame = wsSent.slice(beforeEvent).find((m) => m.type === 'event');
  check('capture records sent as event frame',
    !!eventFrame && Array.isArray(eventFrame.payload.records) && eventFrame.payload.records.length === 1);
  check('event frame has no records at top level', !!eventFrame && !('records' in eventFrame));

  // --- 场景 1：SW 的结构化 ServiceErrorWire 原样透传 ----------------------
  rpcReply = {
    ok: false,
    error: {
      name: 'selector_timeout',
      message: 'waitContent: selector never matched',
      timedOut: false, via: 'content', tabId: 42, elapsedMs: 523,
    },
  };
  const r1 = await runCall('waitContent', { tabId: 42 });
  check('failure reply emitted', !!r1);
  check('failure reply uses unified callResult envelope',
    r1 && r1.type === 'callResult' && !!r1.id && !('at' in r1) && !('errorKind' in r1));
  check('failure payload ok=false', r1 && r1.payload && r1.payload.ok === false);
  const e1 = r1 && r1.payload && r1.payload.error;
  check('error.name is the sole discriminator', e1 && e1.name === 'selector_timeout');
  check('error keeps timedOut', e1 && e1.timedOut === false);
  check('error keeps via/tabId/elapsedMs', e1 && e1.via === 'content' && e1.tabId === 42 && e1.elapsedMs === 523);
  check('error keeps message text', e1 && /selector never matched/.test(e1.message));
  check('deserializeError restores subclass',
    e1 && P.deserializeError(e1) instanceof P.ERRORS.selector_timeout);

  // --- 场景 2：成功路径只带 data -----------------------------------------
  rpcReply = { ok: true, data: { via: 'content', tabId: 42, elapsedMs: 12 } };
  const r2 = await runCall('getPageState', { tabId: 42 });
  check('success payload ok=true', r2 && r2.payload && r2.payload.ok === true);
  check('success keeps data', r2 && r2.payload.data && r2.payload.data.elapsedMs === 12);
  check('success has no result/error field',
    r2 && r2.payload && !('result' in r2.payload) && !('error' in r2.payload));

  // --- 场景 3：白名单拒绝（未知服务 + 接收端本地服务）---------------------
  rpcReply = { ok: true, data: 'must not be reached' };
  const before3 = rpcCalls.length;
  const r3 = await runCall('stealCookies', {});
  check('unknown service rejected', !!r3 && r3.payload.ok === false);
  check('unknown service error.name=command_not_allowed',
    r3 && r3.payload.error.name === 'command_not_allowed');
  check('unknown service never reaches service worker', rpcCalls.length === before3);
  const r3b = await runCall('records', {});
  check('receiver-local service rejected on extension',
    !!r3b && r3b.payload.ok === false && r3b.payload.error.name === 'command_not_allowed');
  check('receiver-local service never reaches service worker', rpcCalls.length === before3);

  // --- 场景 4：接收端 socket 已关闭 ---------------------------------------
  const logBefore4 = logs.length;
  lastWs.readyState = MockWebSocket.CLOSED;
  const r4 = await runCall('status', {});
  lastWs.readyState = MockWebSocket.OPEN;
  check('closed socket: no reply frame escapes', r4 === null);
  check('closed socket: reply failure logged',
    logs.slice(logBefore4).some((l) => l.includes('callResult FAILED')));

  // --- 场景 5：SW 什么都没返回 --------------------------------------------
  rpcReply = undefined;
  const r5 = await runCall('getDom', { tabId: 42 });
  check('empty capability reply error.name=no_response',
    r5 && r5.payload.ok === false && r5.payload.error.name === 'no_response');

  // --- 场景 6：sendMessage 被拒（SW 消失 / context 失效） ------------------
  rpcThrow = new Error('Receiving end does not exist');
  const r6 = await runCall('getDom', { tabId: 42 });
  check('transport rejection error.name=relay_failed',
    r6 && r6.payload.ok === false && r6.payload.error.name === 'relay_failed');
  check('transport rejection keeps cause text',
    r6 && /Receiving end does not exist/.test(r6.payload.error.message));

  // --- 静态契约：错误名单源于协议，两处都不私藏字面量 -----------------------
  const extSrc = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
  const offSrc = extSrc('offscreen.ts');
  const swSrc = extSrc('service-worker.ts');
  check('offscreen imports serializeError from @pagetap/protocol',
    /import\s*\{[^}]*serializeError[^}]*\}\s*from\s*'@pagetap\/protocol'/.test(offSrc));
  check('service-worker imports serializeError from @pagetap/protocol',
    /import\s*\{[^}]*serializeError[^}]*\}\s*from\s*'@pagetap\/protocol'/.test(swSrc));
  check('offscreen has no legacy errorKind / commandResult string',
    !offSrc.includes('errorKind') && !offSrc.includes("'commandResult'"));
  check('service-worker has no legacy errorKind / dispatchCommand',
    !swSrc.includes('errorKind') && !swSrc.includes('dispatchCommand'));
  check('offscreen declares rpc_timeout for the 45s path',
    /RpcTimeoutError/.test(offSrc) && /call timeout after/.test(offSrc));
  check('ERROR_NAMES includes all historic classified failures',
    ['missing_tabid', 'no_tab', 'timeout', 'selector_timeout', 'probe_unreachable',
      'probe_failed', 'command_not_allowed', 'rpc_timeout', 'relay_failed',
      'no_response', 'invalid_call', 'unknown'].every((k) => P.ERROR_NAMES.includes(k)));
  check('ERROR_NAMES is frozen (cannot drift at runtime)', Object.isFrozen(P.ERROR_NAMES));

  process.stdout.write('\nRESULT: ' + (failures ? failures + ' FAILURES' : 'ALL PASS') + '\n');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
