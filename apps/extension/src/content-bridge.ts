/**
 * PageTap ISOLATED world 桥接层。
 *
 * MAIN world 调不了 chrome.*，而页面 realm 必须保持干净，
 * 所以记录这样流转：MAIN --postMessage--> ISOLATED --runtime--> service worker。
 *
 * 还负责 ArrayBuffer → base64 转换，因为扩展消息通道是 JSON 序列化的，
 * 无法直接携带 ArrayBuffer。
 *
 * 协议（PAGETAP 全局）通过 import 打包进本文件，而不是依赖 manifest 先加载
 * protocol.js——Chrome 曾把同一路径的 content script 在 MAIN/ISOLATED 两个
 * world 间去重，导致 ISOLATED 侧 PAGETAP 缺失（FATAL）。内联之后本文件
 * 自带协议，注入顺序不再影响正确性，且协议源码只有一份（@pagetap/protocol
 * → protocol.ts → 本文件）。
 */
import './protocol.js';

function boot() {
  'use strict';

  /** 规范化错误文本，绝不抛出。 */
  const errText = (err: any): string => String(err?.message || err);

  // 无条件执行。这行缺失说明 ISOLATED content script 根本没被注入。
  try {
    console.log('[PageTap][BRIDGE] script evaluated', location.href,
      `pagetapGlobal=${typeof globalThis.PAGETAP}`);
  } catch (_) {}

  const P = globalThis.PAGETAP;
  // 协议已由上方 import 内联执行，这里必然有值。
  const protocolSource = 'BUNDLED-PROTOCOL';

  if (globalThis.__pagetap_bridge_installed__) {
    try { console.log('[PageTap][BRIDGE] already installed, skip'); } catch (_) {}
    return;
  }
  globalThis.__pagetap_bridge_installed__ = true;

  let debugOn = P.DEFAULTS.debug !== false;
  const log = P.logger('BRIDGE', () => debugOn);
  const short = P.shortUrl;
  const stats = {
    messages: 0, records: 0, withBody: 0, rejectedSource: 0,
    flushed: 0, sendOk: 0, sendFail: 0
  };
  log('bridge INSTALLED', `protocolSource=${protocolSource}`,
      '- now listening for MAIN-world postMessage');

  let lastSnapshot = '';
  function summary() {
    try {
      const snap = JSON.stringify(stats);
      if (debugOn && snap !== lastSnapshot) { log('stats', snap); lastSnapshot = snap; }
    } catch (_) {}
    setTimeout(summary, 4000);
  }
  setTimeout(summary, 4000);

  const TAG = P.TAG;
  const queue = [];
  let timer = null;

  function toBase64(ab) {
    const bytes = new Uint8Array(ab);
    const CHUNK = 0x8000;
    let s = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(s);
  }

  function normalize(payload: any): Record<string, any> | null {
    if (!payload || typeof payload !== 'object') return null;
    const rec: Record<string, any> = { ...payload };

    if (rec.body) {
      try {
        const ab = rec.body instanceof ArrayBuffer
          ? rec.body
          : (rec.body.buffer instanceof ArrayBuffer ? rec.body.buffer : null);
        if (ab) rec.bodyBase64 = toBase64(ab);
      } catch (_) { rec.bodyBase64 = null; }
      delete rec.body;
      log(`  body ArrayBuffer -> base64 length=${rec.bodyBase64 ? rec.bodyBase64.length : 0}`);
    } else {
      rec.bodyBase64 = null;
    }

    try { rec.documentUrl = location.href; } catch (_) { rec.documentUrl = ''; }
    try { rec.isTopFrame = (globalThis.top === (globalThis as any)); } catch (_) { rec.isTopFrame = false; }
    try { rec.frameTag = (globalThis.frameElement && globalThis.frameElement.tagName) || null; } catch (_) { rec.frameTag = null; }
    try { rec.documentTitle = document.title || ''; } catch (_) { rec.documentTitle = ''; }
    return rec;
  }

  function flush() {
    timer = null;
    if (!queue.length) return;
    const records = queue.splice(0, queue.length);
    const withBody = records.filter((r) => r.hasBody === true).length;
    stats.flushed += records.length;
    log('FLUSH -> chrome.runtime.sendMessage', `records=${records.length}`, `withBody=${withBody}`);
    try {
      Promise.resolve(chrome.runtime.sendMessage({ type: P.MSG_RECORDS, records }))
        .then((res) => {
          stats.sendOk += records.length;
          log('  sendMessage OK', JSON.stringify(res));
        })
        .catch((err) => {
          stats.sendFail += records.length;
          log('  sendMessage FAILED', errText(err));
        });
    } catch (err) {
      stats.sendFail += records.length;
      log('  sendMessage THREW', errText(err));
    }
  }

  function enqueue(payload: unknown) {
    const rec = normalize(payload);
    if (!rec) { log('  normalize returned null - payload dropped'); return; }
    stats.records++;
    if (rec.hasBody === true) stats.withBody++;
    log('RECORD', rec.source || '?',
        `hasBody=${!!rec.hasBody}`,
        `b64len=${rec.bodyBase64 ? rec.bodyBase64.length : 0}`,
        `skipReason=${rec.skipReason || '-'}`,
        `queue=${queue.length + 1}`, short(rec.url));
    queue.push(rec);
    if (queue.length >= 32) {
      if (timer) clearTimeout(timer);
      flush();
      return;
    }
    if (!timer) timer = setTimeout(flush, P.DEFAULTS.batchMs);
  }

  // dom-scanner.js 同处 ISOLATED realm，但不 import 协议；
  // 这里把 P 挂到 PAGETAP_BRIDGE 上供它读取，避免每个文件都内联一份协议。
  globalThis.PAGETAP_BRIDGE = Object.freeze({ enqueue, flush, P });

  globalThis.addEventListener('message', (ev) => {
    try {
      const d = ev.data;
      // 忽略我们自己发的 config 回声，以及无关的页面流量。
      if (!d || !d[TAG] || d.direction !== 'main->isolated') return;

      stats.messages++;
      const sourceMatch = ev.source === (globalThis as any);
      log('MESSAGE RECEIVED', `sourceMatch=${sourceMatch}`,
          `type=${d.type}`, `hasPayload=${!!d.payload}`);

      if (!sourceMatch) {
        stats.rejectedSource++;
        // Chrome 的 ISOLATED realm 在 event.source 上可能暴露不同的 window
        // proxy。私有 TAG 才是真正的守卫，所以照常接收而不是静默丢掉
        // 每一条 record。
        log('  NOTE: event.source !== window (ISOLATED realm boundary) - accepting via private TAG');
      }
      if (d.type !== 'record') { log('  ignored: type is not record'); return; }
      enqueue(d.payload);
    } catch (err) {
      log('  message handler threw', errText(err));
    }
  }, false);

  globalThis.addEventListener('pagehide', flush, { once: true });

  // 把生效配置推进 MAIN world（并保持同步）。
  function pushConfig(cfg: Record<string, any>) {
    const config: Record<string, any> = {};
    for (const k of P.MAIN_CONFIG_KEYS) config[k] = cfg[k];
    debugOn = config.debug !== false;
    log('config loaded, pushing to MAIN world', JSON.stringify(config));
    try {
      globalThis.postMessage(
        { [TAG]: true, direction: 'isolated->main', type: 'config', config },
        '*'
      );
      log('  config postMessage sent');
    } catch (err) {
      log('  config postMessage FAILED', errText(err));
    }
  }

  try {
    log('reading chrome.storage.local...');
    chrome.storage.local.get(P.DEFAULTS, (cfg) => pushConfig(cfg || P.DEFAULTS));
    chrome.storage.onChanged.addListener((_changes, area) => {
      if (area !== 'local') return;
      log('storage changed, re-pushing config');
      chrome.storage.local.get(P.DEFAULTS, (cfg) => pushConfig(cfg || P.DEFAULTS));
    });
  } catch (err) {
    log('storage access FAILED', errText(err));
  }

  // 把 storage 权限探针的红绿横幅顶到宿主页 DevTools 控制台。SW /
  // offscreen realm 的日志只活在扩展自身的 inspect 视图里，而 ISOLATED
  // content script 与页面共用控制台，所以这条大横幅正好出现在用户真正在
  // 看的地方。只在顶层 frame 打，这样每次页面加载只出一行而不是每个
  // iframe 一行。
  try {
    if (typeof window !== 'undefined' && window === window.top &&
        typeof P.checkStoragePermission === 'function') {
      P.checkStoragePermission('BRIDGE');
    }
  } catch (_) { /* 绝不能弄坏页面 */ }
}

boot();
