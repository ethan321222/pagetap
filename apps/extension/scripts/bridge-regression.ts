'use strict';
/**
 * 针对一次真实现场故障的回归测试：
 *   [PageTap][BRIDGE] FATAL: PAGETAP global missing
 *
 * 在一个没有 globalThis.PAGETAP 的沙箱里加载 content-bridge.ts
 * （正是 Chrome 在 ISOLATED world 里造出的状态），然后验证 bridge
 * 仍能安装、仍能接受 event.source 与沙箱全局不同的 MAIN world
 * postMessage、仍能把 body 以 base64 转发出去。
 *
 *   node scripts/bridge-regression.ts
 *
 * 零依赖，无需浏览器。
 */
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const esbuild = require('esbuild');
// content-bridge.ts 现在 `import './protocol.js'`（协议内联），transformSync
// 不解析 import，必须 bundle 成单个 IIFE——与浏览器产物同构。
const src = esbuild.buildSync({
  entryPoints: [path.join(ROOT, 'src/content-bridge.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  logLevel: 'silent'
}).outputFiles[0].text;

const logs = [];
const sent = [];
const timers = [];
let messageHandler = null;

const sandbox: Record<string, any> = {
  console: {
    log: (...a) => logs.push(a.map(String).join(' ')),
    error: (...a) => logs.push('ERR ' + a.map(String).join(' ')),
    warn: () => {}
  },
  location: { href: 'https://example.com/page' },
  postMessage: () => {},
  document: {
    title: 'Test', readyState: 'complete',
    addEventListener() {}, querySelectorAll() { return []; }
  },
  btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
  setTimeout: (fn) => { timers.push(fn); return timers.length; },
  clearTimeout: () => {},
  addEventListener: (type, fn) => { if (type === 'message') messageHandler = fn; },
  chrome: {
    storage: {
      local: { get: (defaults, cb) => cb(defaults) },
      onChanged: { addListener() {} }
    },
    runtime: {
      sendMessage: (msg) => {
        sent.push(msg);
        return Promise.resolve({ ok: true, accepted: msg.records.length });
      }
    }
  },
  crypto: { randomUUID: () => 'test-uuid' }
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
// 执行前确认沙箱没有 PAGETAP——协议只能来自 bundle 内联，不能凭空出现。
const preRunNoP = typeof sandbox.PAGETAP === 'undefined';
vm.runInContext(src, sandbox, { filename: 'content-bridge.ts' });

let failures = 0;
function check(name, ok) {
  process.stdout.write((ok ? 'PASS  ' : 'FAIL  ') + name + '\n');
  if (!ok) failures++;
}

const bridge = sandbox.PAGETAP_BRIDGE;
check('sandbox starts without PAGETAP (no phantom global)', preRunNoP);
check('bridge installed', !!bridge);
check('no FATAL log', !logs.some((l) => l.includes('FATAL')));
check('protocolSource=BUNDLED-PROTOCOL reported',
  logs.some((l) => l.includes('protocolSource=BUNDLED-PROTOCOL')));
check('PAGETAP global installed by bundled protocol', typeof sandbox.PAGETAP === 'object' && !!sandbox.PAGETAP);
check('P exported on PAGETAP_BRIDGE', !!(bridge && bridge.P));
const fields = ['TAG', 'MSG_RECORDS', 'DEFAULTS', 'DEFAULT_RULES', 'MAIN_CONFIG_KEYS',
  'BODY_HARD_CAP', 'VERDICT', 'logger', 'shortUrl', 'uid', 'VERSION',
  'lowerHeaders', 'valueMatches', 'evalHeaders', 'evalCondition', 'decide'];
check('fallback P has every required field',
  !!bridge && fields.every((k) => bridge.P[k] !== undefined));
check('fallback defaults match protocol (batchMs=60, debug=true)',
  !!bridge && bridge.P.DEFAULTS.batchMs === 60 && bridge.P.DEFAULTS.debug === true);
check('fallback DEFAULTS.maxBodyBytes restored (1MB, clamped by 8MB cap)',
  !!bridge && bridge.P.DEFAULTS.maxBodyBytes === 1024 * 1024 &&
  bridge.P.BODY_HARD_CAP === 8 * 1024 * 1024);
check('MAIN_CONFIG_KEYS carries maxBodyBytes to MAIN world',
  !!bridge && bridge.P.MAIN_CONFIG_KEYS.indexOf('maxBodyBytes') >= 0);
check('fallback has declarative default rules (json send + fallback skip)',
  !!bridge && Array.isArray(bridge.P.DEFAULT_RULES) && bridge.P.DEFAULT_RULES.length === 2 &&
  bridge.P.DEFAULT_RULES[0].action === 'send' && bridge.P.DEFAULT_RULES[1].action === 'skip');

// 规则引擎语义：两阶段、header key 小写化、fail-open。
const rules = bridge.P.DEFAULT_RULES;
const decider = bridge.P.decide;
check('rule: JSON response => send',
  decider(rules, { url: 'https://api.example.com/x', method: 'GET', responseHeaders: { 'content-type': 'application/json; charset=utf-8' } }).action === 'send');
check('rule: POST JSON => skip (v1 GET-only)',
  decider(rules, { url: 'https://api.example.com/x', method: 'POST', responseHeaders: { 'content-type': 'application/json' } }).action === 'skip');
check('rule: HTML response => skip (fallback rule)',
  decider(rules, { url: 'https://example.com/page', method: 'GET', responseHeaders: { 'content-type': 'text/html' } }).action === 'skip');
check('rule: missing header => UNKNOWN => fail-open send',
  (() => { const d = decider(rules, { url: 'https://api.example.com/x', method: 'GET' }); return d.action === 'send' && d.verdict === 'unknown'; })());
check('rule: header key case-insensitive (Content-Type)',
  decider(rules, { url: 'https://x.com/a', method: 'GET', responseHeaders: { 'Content-Type': 'application/json' } }).action === 'send');
check('rule: request-phase url/method rule wins early',
  (() => {
    const rs = [{ id: 'block', enabled: true, match: { url: 'private', method: ['POST'] }, action: 'skip' }];
    return decider(rs, { url: 'https://x.com/private', method: 'post' }).action === 'skip';
  })());

// 模拟一条 MAIN world 记录。event.source 刻意不等于沙箱全局，
// 用来走一遍放宽后的 ISOLATED realm source 检查。
const ab = vm.runInContext('new Uint8Array([123, 34, 111, 107, 34, 125]).buffer', sandbox);
const payload = {
  source: 'xhr', url: 'https://api.example.com/data',
  status: 200, hasBody: true, bodySize: 6, body: ab
};
check('message listener registered', typeof messageHandler === 'function');
messageHandler({
  source: null,
  data: { [bridge.P.TAG]: true, direction: 'main->isolated', type: 'record', payload }
});
check('source mismatch now accepted (not rejected)',
  logs.some((l) => l.includes('NOTE: event.source !== window')) &&
  !logs.some((l) => l.includes('REJECTED:')));
check('RECORD enqueued', logs.some((l) => l.includes('RECORD xhr hasBody=true')));

bridge.flush();
check('chrome.runtime.sendMessage called once', sent.length === 1);
const rec = sent[0] && sent[0].records[0];
check('body forwarded as base64', !!rec && rec.bodyBase64 === Buffer.from('{"ok"}', 'utf8').toString('base64'));
check('ArrayBuffer field removed', !!rec && !('body' in rec));
check('message type is PAGETAP_RECORDS', !!sent[0] && sent[0].type === 'PAGETAP_RECORDS');

// 服务白名单已单源于 @pagetap/protocol 的 SERVICE_NAMES 减去 4 个接收端
// 查询服务（offscreen 与 service-worker 都按同一公式派生 RPC_ALLOWED），
// 不再有两份字面量可漂移。这里锁的是「两处都必须引用单源、不得私藏副本」。
function srcOf(file: string): string {
  return require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src', file), 'utf8');
}
const offSrc = srcOf('offscreen.ts');
const swSrc = srcOf('service-worker.ts');
check('offscreen imports SERVICE_NAMES from @pagetap/protocol',
  /import\s*\{[^}]*SERVICE_NAMES[^}]*\}\s*from\s*'@pagetap\/protocol'/.test(offSrc));
check('service-worker imports SERVICE_NAMES from @pagetap/protocol',
  /import\s*\{[^}]*SERVICE_NAMES[^}]*\}\s*from\s*'@pagetap\/protocol'/.test(swSrc));
check('offscreen derives whitelist from SERVICE_NAMES (no literal copy)',
  /SERVICE_NAMES\.filter/.test(offSrc) && !/RPC_ALLOWED\s*=\s*new Set\(\[/.test(offSrc));
check('service-worker derives whitelist from SERVICE_NAMES (no literal copy)',
  /SERVICE_NAMES\.filter/.test(swSrc) && !/RPC_ALLOWED\s*=\s*new Set\(\[/.test(swSrc));
check('both gates exclude the same receiver-local services',
  /RECEIVER_SERVICES/.test(offSrc) && /RECEIVER_SERVICES/.test(swSrc));
check('both gates still reference the same RPC_ALLOWED name',
  /RPC_ALLOWED/.test(offSrc) && /RPC_ALLOWED/.test(swSrc));
const protocolPkg = require('node:path').join(__dirname, '..', '..', '..', 'packages', 'protocol', 'dist', 'index.js');
const { SERVICE_NAMES } = require(protocolPkg);
check('SERVICE_NAMES includes getPageState (historic drift case)',
  Array.isArray(SERVICE_NAMES) && SERVICE_NAMES.includes('getPageState'));
check('SERVICE_NAMES is frozen (runtime drift impossible)',
  Array.isArray(SERVICE_NAMES) && Object.isFrozen(SERVICE_NAMES));

process.stdout.write('\nRESULT: ' + (failures ? failures + ' FAILURES' : 'ALL PASS') + '\n');
process.exit(failures ? 1 : 0);
