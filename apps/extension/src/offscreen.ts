/**
 * PageTap offscreen WebSocket 桥接层。
 *
 * Service worker 约 30 秒不活动就可能被回收，WebSocket 会随之断掉。
 * offscreen document 是常驻扩展页，所以由它持有 socket、重连循环和
 * 离线队列。
 *
 * 线协议唯一形状是 @pagetap/protocol 的 WsFrame：
 *   - 连接控制：hello / welcome / ping / pong
 *   - 事件流层：event（单向批量 CaptureEvent）
 *   - 服务层：call（ServiceCall）/ callResult（ServiceResult）
 * offscreen 只做帧端点与配对中转，不解释任何业务语义；四个接收端查询
 * 服务由 server 本地执行，18 个浏览器能力经 MSG_RPC 交 SW 执行。
 */
import {
  SERVICE_NAMES, PROTOCOL_VERSION, isWsFrame, serializeError,
  CommandNotAllowedError, RpcTimeoutError, RelayFailedError, NoResponseError,
} from '@pagetap/protocol';
import type { ServiceResult } from '@pagetap/protocol';

function boot() {
  'use strict';

  const P = globalThis.PAGETAP;
  let cfg = { ...P.DEFAULTS };
  const log = P.logger('OFF', () => cfg.debug !== false);
  const short = P.shortUrl;
  const offStats = { pushes: 0, records: 0, withBody: 0, sentBatches: 0, bodyDropped: 0 };
  log('offscreen document BOOT', `wsUrl=${cfg.wsUrl}`, `debug=${cfg.debug}`);
  // 一次性诊断：在本 offscreen document 的 inspect 视图里打印一行
  // "生效 / 未生效"（真实的 set->get->remove 往返）。
  P.checkStoragePermission('OFF');

  let ws = null;
  const queue = [];
  let reconnectTimer = null;
  let reconnectDelay = 500;
  let connected = false;
  let paused = false;
  let lastReport = 0;

  // 服务调用中转 --------------------------------------------------------
  // 白名单从协议服务清单派生：去掉接收端本地执行的 4 个查询服务，
  // 剩下的 18 个浏览器能力全部交 SW 的 dispatchService。
  const RECEIVER_SERVICES = new Set(['health', 'records', 'recordStates', 'entityState']);
  const RPC_ALLOWED = new Set<string>(
    SERVICE_NAMES.filter((name) => !RECEIVER_SERVICES.has(name))
  );
  const RPC_TIMEOUT_MS = 45000;
  const rpcStats = { received: 0, replied: 0, rejected: 0, timedOut: 0 };

  const stats = {
    connected: false,
    paused: false,
    queued: 0,
    received: 0,
    sent: 0,
    dropped: 0,
    lastError: '',
    wsUrl: cfg.wsUrl
  };

  async function loadCfg() {
    try {
      const stored = await chrome.storage.local.get(P.DEFAULTS);
      cfg = { ...P.DEFAULTS, ...(stored || {}) };
      paused = !cfg.enabled;
    } catch (_) { /* keep defaults */ }
    return cfg;
  }

  function buildUrl() {
    const u = new URL(cfg.wsUrl);
    if (cfg.token) u.searchParams.set('token', cfg.token);
    return u.toString();
  }

  function report(force?: boolean) {
    const now = Date.now();
    if (!force && now - lastReport < 800) return;
    lastReport = now;
    stats.connected = connected;
    stats.paused = paused;
    stats.queued = queue.length;
    stats.wsUrl = cfg.wsUrl;
    try {
      Promise.resolve(chrome.runtime.sendMessage({ type: P.MSG_STATUS, status: { ...stats } }))
        .catch(() => { /* ignore */ });
    } catch (_) { /* ignore */ }
  }

  function sendNow(obj) {
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch (err) {
      stats.lastError = `send failed: ${String(err?.message || err)}`;
      log('WS SEND FAILED', stats.lastError);
      return false;
    }
  }

  const MAX_BATCH_CHARS = 1.5 * 1024 * 1024;
  const MAX_BUFFERED = 4 * 1024 * 1024;

  function flush() {
    if (!connected || paused || !ws || ws.readyState !== WebSocket.OPEN) return;
    while (queue.length) {
      if (ws.bufferedAmount > MAX_BUFFERED) break;
      const batch = [];
      let size = 0;
      while (queue.length && size < MAX_BATCH_CHARS) {
        const rec = queue.shift();
        size += JSON.stringify(rec).length + 2;
        batch.push(rec);
      }
      if (!batch.length) break;
      if (!sendNow({ type: 'event', payload: { records: batch } })) {
        queue.unshift.apply(queue, batch);
        log(`WS flush paused (sendNow returned false), ${queue.length} records still queued`);
        break;
      }
      stats.sent += batch.length;
      offStats.sentBatches++;
      log('WS SENT event', `records=${batch.length}`, `sentTotal=${stats.sent}`,
          `buffered=${ws.bufferedAmount}`);
    }
    report();
  }

  /** 用同一个 id 回 callResult 帧，接收端才能配对。 */
  function replyCall(id: string, result: ServiceResult<unknown>): boolean {
    const sent = sendNow({ type: 'callResult', id, payload: result });
    if (sent) rpcStats.replied++;
    else log('callResult FAILED (socket not open)', `id=${id}`);
    return sent;
  }

  function failResult(err: unknown): ServiceResult<unknown> {
    return { ok: false, error: serializeError(err) };
  }

  async function handleCall(frame: unknown) {
    if (!isWsFrame(frame) || frame.type !== 'call') return;
    rpcStats.received++;
    stats.received++;
    const { id, payload } = frame;
    const name = payload && typeof payload === 'object' ? (payload as any).name : undefined;

    if (!RPC_ALLOWED.has(name)) {
      rpcStats.rejected++;
      log('call rejected', `id=${id}`, `name=${String(name)}`);
      replyCall(id, failResult(new CommandNotAllowedError(`service not available on extension: ${String(name)}`)));
      return;
    }
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) {
      rpcStats.rejected++;
      replyCall(id, failResult(new RelayFailedError('call refused: receiver socket not open')));
      return;
    }

    log('call received', `id=${id}`, `name=${name}`);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      rpcStats.timedOut++;
      log('call TIMEOUT', `id=${id}`, `name=${name}`);
      replyCall(id, failResult(new RpcTimeoutError(`call timeout after ${RPC_TIMEOUT_MS}ms: ${name}`)));
    }, RPC_TIMEOUT_MS);

    try {
      const res = await chrome.runtime.sendMessage({ type: P.MSG_RPC, call: payload });
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!res || typeof res !== 'object' || typeof res.ok !== 'boolean') {
        log('call NO RESPONSE', `id=${id}`, `name=${name}`);
        replyCall(id, failResult(new NoResponseError('service returned no response')));
      } else if (res.ok === false) {
        log('call FAILED', `id=${id}`, `name=${name}`, String(res.error && res.error.message || ''));
        replyCall(id, { ok: false, error: res.error });
      } else {
        log('call OK', `id=${id}`, `name=${name}`);
        replyCall(id, { ok: true, data: res.data });
      }
    } catch (err) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      replyCall(id, failResult(new RelayFailedError(
        `call relay failed: ${String((err && err.message) || err)}`,
      )));
    }
  }

  function scheduleReconnect() {
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      loadCfg().then(connect);
    }, reconnectDelay);
    reconnectDelay = Math.min(Math.round(reconnectDelay * 2), 10000);
  }

  function connect() {
    if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;

    let url;
    try { url = buildUrl(); } catch (err) {
      stats.lastError = `invalid wsUrl: ${cfg.wsUrl}`;
      log('WS URL INVALID', stats.lastError);
      report(true);
      scheduleReconnect();
      return;
    }

    log('WS connecting', url);
    try {
      ws = new WebSocket(url);
    } catch (err) {
      stats.lastError = String(err?.message || err);
      log('WS constructor FAILED', stats.lastError);
      ws = null;
      report(true);
      scheduleReconnect();
      return;
    }

    ws.onopen = () => {
      connected = true;
      reconnectDelay = 500;
      stats.lastError = '';
      log('WS OPEN -> sending hello, flushing', queue.length, 'queued records');
      sendNow({
        type: 'hello',
        payload: {
          client: 'pagetap-extension',
          version: PROTOCOL_VERSION,
          token: cfg.token || '',
        },
      });
      flush();
      report(true);
    };

    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev && ev.data)); }
      catch (_) { log('WS invalid JSON from receiver'); return; }
      // call 是唯一需要动作的入站业务帧；ping 由传输层直接回 pong；
      // welcome / pong / callResult 只作日志。
      if (msg && msg.type === 'call') { void handleCall(msg); return; }
      if (msg && msg.type === 'ping') {
        sendNow({ type: 'pong', payload: { at: msg.payload && msg.payload.at } });
        return;
      }
      log('WS message from receiver', String(ev && ev.data).slice(0, 160));
    };

    ws.onerror = () => {
      stats.lastError = 'websocket error (is the receiver running?)';
      log('WS ERROR', stats.lastError);
    };

    ws.onclose = (ev) => {
      connected = false;
      ws = null;
      log('WS CLOSED', `code=${ev?.code}`, `reason=${ev?.reason}`);
      report(true);
      scheduleReconnect();
    };
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === P.MSG_PUSH) {
      if (!cfg.enabled) { log('MSG_PUSH ignored: cfg.enabled=false'); return; }
      const list = Array.isArray(msg.records) ? msg.records : [];
      const bodies = list.filter((r) => r && r.hasBody === true);
      offStats.pushes++;
      offStats.records += list.length;
      offStats.withBody += bodies.length;
      log('MSG_PUSH', `records=${list.length}`, `withBody=${bodies.length}`,
          `queue=${queue.length + list.length}`, `connected=${connected}`,
          `paused=${paused}`, `totals=${JSON.stringify(offStats)}`);
      for (const r of bodies) {
        log('  BODY REC', r.source || '?',
            `b64len=${r.bodyBase64 ? r.bodyBase64.length : 0}`,
            `status=${r.status}`, short(r.url));
      }
      for (const r of list) queue.push(r);
      const limit = Number(cfg.queueLimit) || P.DEFAULTS.queueLimit;
      if (queue.length > limit) {
        const over = queue.length - limit;
        queue.splice(0, over);
        stats.dropped += over;
        log('  QUEUE OVERFLOW, dropped', over, 'oldest records');
      }
      flush();
      report();
      return;
    }

    if (msg && msg.type === P.MSG_COMMAND) {
      switch (msg.cmd) {
        case 'reconnect':
          if (ws) ws.close();
          else loadCfg().then(connect);
          break;
        case 'pause':
          paused = true;
          report(true);
          break;
        case 'resume':
          paused = false;
          flush();
          report(true);
          break;
        case 'flush':
          flush();
          report(true);
          break;
        default:
          break;
      }
    }
  });

  // 防御性兜底：manifest 改过后未重载的未打包扩展，或被当成普通标签页
  // 打开的 offscreen.html，可能让 `chrome.storage` 为 undefined 而
  // `chrome.runtime` 仍可用。绝不能让它中断启动 —— 下面的心跳和重连
  // 循环必须照常起来，让 socket 用默认配置连上。
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      let needReconnect = false;
      for (const k of Object.keys(changes)) {
        cfg[k] = changes[k].newValue;
        if (k === 'wsUrl' || k === 'token') needReconnect = true;
        if (k === 'enabled') paused = !changes[k].newValue;
      }
      if (needReconnect) {
        if (ws) ws.close();
        else loadCfg().then(connect);
      }
      flush();
      report(true);
    });
  } else {
    log('chrome.storage.onChanged unavailable; config hot-reload disabled, using defaults');
  }

  setInterval(() => {
    if (connected) {
      sendNow({ type: 'ping', payload: { at: Date.now() } });
      flush();
    }
    log('HEARTBEAT', `connected=${connected}`, `paused=${paused}`,
        `queue=${queue.length}`, `sent=${stats.sent}`, `dropped=${stats.dropped}`,
        `call=${JSON.stringify(rpcStats)}`, `totals=${JSON.stringify(offStats)}`);
    report(true);
  }, 15000);

  loadCfg().then(connect);
}

boot();
