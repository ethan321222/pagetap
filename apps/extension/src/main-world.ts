/**
 * PageTap MAIN world 钩子。
 *
 * 在 document_start 安装，早于任何页面脚本执行。
 * 包裹 window.fetch 与 XMLHttpRequest.prototype.open/send/setRequestHeader。
 *
 * 铁律：
 *   - 绝不重发请求，绝不碰 chrome.debugger / CDP
 *   - 原始 Response 原封不动、立即交还页面
 *   - send/skip 只由 P.decide(cfg.rules, ctx) 决定 —— 一个引擎、
 *     两个阶段（先 request 字段，后 response 字段）
 *   - 被跳过的请求什么都不发（无 record、不读 body）
 *   - 只有规则说 send 才读 body，且受内部硬上限约束
 *   - 这里每一行都做了异常隔离：任何失败都不能改变页面行为
 */
function boot() {
  'use strict';

  // 第一行无条件执行。如果页面 DevTools 控制台里从未出现这行，
  // 说明 Chrome 根本没注入 MAIN-world content script。
  try { console.log('[PageTap][MAIN] script evaluated', location.href); } catch (_) {}

  const P = globalThis.PAGETAP;
  if (!P) {
    try {
      console.error('[PageTap][MAIN] FATAL: PAGETAP global missing - protocol.js was NOT injected into MAIN world');
    } catch (_) {}
    return;
  }
  if (globalThis.__pagetap_main_installed__) {
    try { console.log('[PageTap][MAIN] already installed in this realm, skipping duplicate'); } catch (_) {}
    return;
  }
  Object.defineProperty(globalThis, '__pagetap_main_installed__', {
    value: true, enumerable: false, writable: false, configurable: false
  });

  // 配置在注入后不久由 ISOLATED bridge 推送进来。
  const cfg: Record<string, any> = {};
  for (const k of P.MAIN_CONFIG_KEYS) cfg[k] = P.DEFAULTS[k];

  const log = P.logger('MAIN', () => cfg.debug !== false);
  const short = P.shortUrl;
  const stats = {
    fetch: 0, xhr: 0, sent: 0, skipped: 0, cloned: 0, emitted: 0,
    buffered: 0, postOk: 0, postFail: 0, skip: {}
  };
  function skip(reason) { stats.skip[reason] = (stats.skip[reason] || 0) + 1; }

  log(`installing hooks  fetch=${typeof globalThis.fetch} xhr=${typeof globalThis.XMLHttpRequest} debug=${cfg.debug} rules=${Array.isArray(cfg.rules) ? cfg.rules.length : 0}`);

  let lastSnapshot = '';
  function summary() {
    try {
      if (cfg.debug !== false) {
        const snap = JSON.stringify(stats);
        if (snap !== lastSnapshot) { log('stats', snap); lastSnapshot = snap; }
      }
    } catch (_) {}
    setTimeout(summary, 4000);
  }
  setTimeout(summary, 4000);

  const TAG = P.TAG;
  const NativeRequest = globalThis.Request;
  const NativeHeaders = globalThis.Headers;
  const NativeTextEncoder = globalThis.TextEncoder;

  // ---------------------------------------------------------------- 辅助函数

  let bridgeReady = false;
  const early = [];

  function post(payload) {
    try {
      globalThis.postMessage(
        { [TAG]: true, direction: 'main->isolated', type: 'record', payload },
        '*'
      );
      stats.postOk++;
      if (cfg.debug !== false) {
        log('postMessage OK', payload.decision || '-',
            `hasBody=${!!payload.hasBody}`, `bytes=${payload.bodySize || 0}`, short(payload.url));
      }
    } catch (err) {
      stats.postFail++;
      try { console.error('[PageTap][MAIN] postMessage FAILED', String(err?.message || err)); } catch (_) {}
    }
  }

  function emit(payload) {
    stats.emitted++;
    if (!bridgeReady) {
      if (early.length < 200) { early.push(payload); stats.buffered++; }
      else skip('early-buffer-overflow');
      return;
    }
    post(payload);
  }

  function markReady(reason) {
    if (bridgeReady) return;
    bridgeReady = true;
    log('BRIDGE READY via', reason, '| flushing', early.length, 'early records');
    for (const p of early) post(p);
    early.length = 0;
  }
  setTimeout(() => markReady('500ms-timeout-fallback'), 500);

  function cloak(fn, name, arity) {
    const text = 'function ' + name + '() { [native code] }';
    try {
      Object.defineProperty(fn, 'name', { value: name, configurable: true });
      Object.defineProperty(fn, 'length', { value: arity, configurable: true });
      Object.defineProperty(fn, 'toString', { value: () => text, configurable: true });
    } catch (_) { /* ignore */ }
    return fn;
  }

  function isHttp(url) {
    try { return /^https?:\/\//i.test(String(url)); } catch (_) { return false; }
  }

  /** 非字符串请求 body 的短标签，例如 "[FormData]"。 */
  function bodyLabel(b) {
    return `[${(b?.constructor?.name) || typeof b}]`;
  }

  /** 规范化错误文本，绝不抛出。 */
  function errText(err) {
    return String(err?.message || err);
  }

  function shouldCapture(source, url) {
    try {
      if (!cfg.enabled || !isHttp(url)) return false;
      if (source === 'fetch' && !cfg.captureFetch) return false;
      if (source === 'xhr' && !cfg.captureXhr) return false;
      return true;
    } catch (_) { return false; }
  }

  // ------------------------------------------------------- 规则引擎接线

  /**
   * 唯一的 send/skip 决策点。阶段决定有哪些字段：
   *   request  -> url + method + requestHeaders
   *   response -> url + method + requestHeaders + responseHeaders + status
   * 引擎任何失败都 fail-open（发送），绝不丢数据。
   */
  function ruleDecision(phase, url, method, requestHeaders, responseHeaders?, status?) {
    try {
      const ctx: Record<string, any> = { url, method, requestHeaders };
      if (phase === 'response') {
        ctx.responseHeaders = responseHeaders;
        ctx.status = status;
      }
      return P.decide(cfg.rules, ctx);
    } catch (_) {
      return { action: 'send', rule: 'engine-error', verdict: 'unknown' };
    }
  }

  function lowerBag(bag) {
    try { return P.lowerHeaders(bag || {}); } catch (_) { return {}; }
  }

  /** 可配置上限（被硬天花板钳制）：content-length 预跳过 + 读取限额。 */
  function bodyBudget(responseHeaders) {
    // cfg.maxBodyBytes 经 MAIN_CONFIG_KEYS 从 options UI 传来。钳到绝对
    // 天花板，防止误填的巨大值把整个 body 缓冲进来。
    let configured = Number(cfg.maxBodyBytes);
    if (!Number.isFinite(configured) || configured <= 0) configured = P.DEFAULTS.maxBodyBytes;
    const cap = Math.min(configured, P.BODY_HARD_CAP);
    try {
      const raw = responseHeaders && (responseHeaders['content-length'] || responseHeaders['Content-Length']);
      const n = parseInt(String(raw), 10);
      if (Number.isFinite(n) && n > cap) return { cap, preSkip: true, declared: n };
    } catch (_) { /* ignore */ }
    return { cap, preSkip: false, declared: 0 };
  }

  /**
   * 以硬字节上限抽干克隆出来的 body 流。getReader() + cancel() 保证
   * 持有不超过 `limit` 字节，遇到超大输入提前止损。
   */
  async function readClonedBody(clone, limit) {
    let reader;
    try {
      if (!clone.body || !clone.body.getReader) return null;
      reader = clone.body.getReader();
    } catch (_) { return null; }

    const chunks = [];
    let total = 0;
    let truncated = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        const u8 = value instanceof Uint8Array ? value : new Uint8Array(value);
        total += u8.byteLength;
        if (total > limit) {
          const keep = u8.byteLength - (total - limit);
          if (keep > 0) chunks.push(u8.slice(0, keep));
          truncated = true;
          try { reader.cancel(); } catch (_) { /* ignore */ }
          break;
        }
        chunks.push(u8);
      }
    } catch (_) {
      truncated = true;
      try { reader.cancel(); } catch (_) { /* ignore */ }
    }

    if (!chunks.length) return { buffer: null, size: total, truncated };
    let len = 0;
    for (const c of chunks) len += c.byteLength;
    const out = new Uint8Array(len);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return { buffer: out.buffer, size: out.byteLength, truncated };
  }

  function baseRecord(source, desc, startedAt, t0, decision): import('./globals').PageTapRecord {
    return {
      id: P.uid(),
      version: P.VERSION,
      source,
      startedAt,
      finishedAt: Date.now(),
      method: desc.method || 'GET',
      url: desc.url || '',
      requestHeaders: desc.headers || {},
      requestBodyPreview: desc.bodyPreview || null,
      durationMs: Math.round((globalThis.performance ? performance.now() : Date.now()) - t0),
      decision: decision ? decision.action : 'send',
      rule: decision ? decision.rule : '',
      hasBody: false,
      bodySize: 0,
      bodyTruncated: false,
      bodyBase64: null
    };
  }

  function describeRequest(input, init) {
    const out = { url: '', method: 'GET', headers: {}, bodyPreview: null };
    try {
      if (NativeRequest && input instanceof NativeRequest) {
        out.url = input.url;
        out.method = input.method || 'GET';
        try { input.headers.forEach((v, k) => { out.headers[k] = v; }); } catch (_) { /* ignore */ }
      } else if (input && typeof input === 'object' && typeof input.href === 'string') {
        out.url = input.href;
      } else {
        out.url = String(input == null ? '' : input);
      }
      if (init) {
        if (init.method) out.method = String(init.method).toUpperCase();
        if (init.headers && NativeHeaders) {
          try { new NativeHeaders(init.headers).forEach((v, k) => { out.headers[k] = v; }); } catch (_) { /* ignore */ }
        }
        const b = init.body;
        if (typeof b === 'string') out.bodyPreview = b.slice(0, 4096);
        else if (b != null) out.bodyPreview = bodyLabel(b);
      }
    } catch (_) { /* ignore */ }
    return out;
  }

  function parseHeaders(raw) {
    const h = {};
    try {
      String(raw || '').split(/\r?\n/).forEach((line) => {
        const i = line.indexOf(':');
        if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      });
    } catch (_) { /* ignore */ }
    return h;
  }

  function attachBody(rec, u8, limit) {
    try {
      if (!u8) { rec.hasBody = false; return rec; }
      let bytes = u8;
      let truncated = false;
      if (bytes.byteLength > limit) { bytes = bytes.slice(0, limit); truncated = true; }
      rec.hasBody = bytes.byteLength > 0;
      rec.bodySize = bytes.byteLength;
      rec.bodyTruncated = truncated;
      if (rec.hasBody) rec.body = bytes.buffer; // ArrayBuffer：structured-clone 友好
      return rec;
    } catch (_) { rec.hasBody = false; return rec; }
  }

  // ---------------------------------------------------------------- fetch

  const nativeFetch = globalThis.fetch;
  if (typeof nativeFetch === 'function') {
    function hookedFetch() {
      const args = arguments;
      const startedAt = Date.now();
      const t0 = globalThis.performance ? performance.now() : Date.now();
      let desc = { url: '', method: 'GET', headers: {}, bodyPreview: null };
      try { desc = describeRequest(args[0], args[1]); } catch (_) { /* ignore */ }
      stats.fetch++;

      // REQUEST 阶段：只有 url + method + request header。跳过 => 什么都不发。
      let reqDecision = null;
      try {
        reqDecision = ruleDecision('request', desc.url, desc.method, lowerBag(desc.headers));
      } catch (_) { /* ignore */ }
      const reqSkip = reqDecision && reqDecision.action === 'skip';
      if (reqSkip) {
        stats.skipped++;
        skip('rule-skip-request');
        log('FETCH SKIP (request phase)', `rule=${reqDecision.rule || '-'}`, short(desc.url));
      } else {
        log(`FETCH #${stats.fetch}`, desc.method, short(desc.url));
      }

      let promise;
      try {
        promise = nativeFetch.apply(this, args);
      } catch (err) {
        if (!reqSkip) {
          try {
            const rec = baseRecord('fetch', desc, startedAt, t0, reqDecision);
            rec.failed = true;
            rec.error = errText(err);
            emit(rec);
          } catch (_) { /* ignore */ }
        }
        throw err;
      }

      if (reqSkip) return promise; // 不观察、不克隆、不发 record

      // 同步注册，所以会先于页面自己的 .then() 执行。
      try {
        Promise.resolve(promise).then((res) => {
          try { observeFetch(res, desc, startedAt, t0); } catch (_) { /* ignore */ }
        }).catch(() => { /* ignore */ });
      } catch (_) { /* ignore */ }

      return promise;
    }

    function observeFetch(res, desc, startedAt, t0) {
      if (!res || typeof res.clone !== 'function') return;
      const finalUrl = (res.url || desc.url || '');
      if (!shouldCapture('fetch', finalUrl)) return;

      const responseHeaders = {};
      try { res.headers.forEach((v, k) => { responseHeaders[k] = v; }); } catch (_) { /* ignore */ }
      const status = res.status;
      const mime = String(responseHeaders['content-type'] || '').split(';')[0].trim().toLowerCase();

      // RESPONSE 阶段：完整上下文。这里是 send/skip 的最终裁决。
      const decision = ruleDecision('response', finalUrl, desc.method,
        lowerBag(desc.headers), responseHeaders, status);
      if (decision.action === 'skip') {
        stats.skipped++;
        skip('rule-skip-response');
        log('FETCH SKIP (response phase)', `rule=${decision.rule}`, `status=${status}`,
            `mime=${mime || '-'}`, short(finalUrl));
        return;
      }
      stats.sent++;
      log('FETCH SEND', `rule=${decision.rule}`, `verdict=${decision.verdict}`,
          `status=${status}`, `mime=${mime || '-'}`, short(finalUrl));

      const rec = baseRecord('fetch', desc, startedAt, t0, decision);
      rec.url = finalUrl;
      rec.status = status;
      rec.statusText = res.statusText;
      rec.ok = res.ok;
      rec.redirected = !!res.redirected;
      rec.responseType = res.type;
      rec.responseHeaders = responseHeaders;

      if (res.type === 'opaque' || !res.body) {
        rec.skipReason = res.type === 'opaque' ? 'opaque-response' : 'no-response-body';
        skip(rec.skipReason);
        emit(rec);
        return;
      }

      const budget = bodyBudget(responseHeaders);
      if (budget.preSkip) {
        rec.skipReason = 'content-length-over-cap';
        rec.declaredBytes = budget.declared;
        skip(rec.skipReason);
        log('BODY PRE-SKIP via content-length', `declared=${budget.declared}`,
            `cap=${budget.cap}`, short(finalUrl));
        emit(rec);
        return;
      }

      let clone;
      try {
        clone = res.clone();
        stats.cloned++;
      } catch (err) {
        rec.skipReason = 'clone-failed';
        skip('clone-failed');
        emit(rec);
        return;
      }
      readClonedBody(clone, budget.cap).then((result) => {
        if (result) {
          rec.hasBody = !!result.buffer;
          rec.bodySize = result.size;
          rec.bodyTruncated = result.truncated;
          if (result.buffer) rec.body = result.buffer;
        }
        log('BODY READ', `bytes=${result ? result.size : 0}`,
            `truncated=${result ? result.truncated : false}`, short(finalUrl));
        emit(rec);
      }).catch(() => {
        rec.skipReason = 'read-failed';
        skip('read-failed');
        emit(rec);
      });
    }

    cloak(hookedFetch, 'fetch', nativeFetch.length);
    try {
      globalThis.fetch = hookedFetch;
      log(`fetch hook INSTALLED (native length=${nativeFetch.length})`);
    } catch (err) {
      try { console.error('[PageTap][MAIN] fetch hook INSTALL FAILED', errText(err)); } catch (_) {}
    }
  } else {
    log('fetch NOT AVAILABLE in this realm - hook skipped');
  }

  // ---------------------------------------------------------------- XHR

  const XP = globalThis.XMLHttpRequest && globalThis.XMLHttpRequest.prototype;
  if (XP && typeof XP.open === 'function' && typeof XP.send === 'function') {
    const nativeOpen = XP.open;
    const nativeSend = XP.send;
    const nativeSetRequestHeader = XP.setRequestHeader;

    XP.open = cloak(function open(method, url) {
      try {
        stats.xhr++;
        this.__pagetapMeta = {
          method: String(method || 'GET').toUpperCase(),
          url: String(url == null ? '' : url),
          requestHeaders: {},
          startedAt: Date.now(),
          t0: globalThis.performance ? performance.now() : Date.now()
        };
      } catch (_) { /* ignore */ }
      return nativeOpen.apply(this, arguments);
    }, 'open', nativeOpen.length);

    // 采集请求 header，让 requestHeaders 规则对 XHR 同样生效。
    if (typeof nativeSetRequestHeader === 'function') {
      XP.setRequestHeader = cloak(function setRequestHeader(name, value) {
        try {
          const meta = this.__pagetapMeta;
          if (meta && meta.requestHeaders) meta.requestHeaders[String(name).toLowerCase()] = String(value);
        } catch (_) { /* ignore */ }
        return nativeSetRequestHeader.apply(this, arguments);
      }, 'setRequestHeader', nativeSetRequestHeader.length);
    }

    XP.send = cloak(function send(body) {
      let meta = null;
      try {
        meta = this.__pagetapMeta;
        if (meta) {
          if (typeof body === 'string') meta.bodyPreview = body.slice(0, 4096);
          else if (body != null) meta.bodyPreview = bodyLabel(body);

          // XHR 的 REQUEST 阶段。页面之后还可能继续加 header，所以这里
          // 只是 url/method 规则的提前出口；最终裁决在 finishXhr。
          const reqDecision = ruleDecision('request', meta.url, meta.method, lowerBag(meta.requestHeaders));
          if (reqDecision.action === 'skip') {
            meta.reqSkip = true;
            stats.skipped++;
            skip('rule-skip-request');
            log('XHR SKIP (request phase)', `rule=${reqDecision.rule}`, short(meta.url));
          }

          this.addEventListener('loadend', function onLoadEnd() {
            try { finishXhr(this, meta); } catch (_) { /* ignore */ }
          }, { once: true });
        }
      } catch (_) { /* ignore */ }
      return nativeSend.apply(this, arguments);
    }, 'send', nativeSend.length);

    function finishXhr(xhr, meta) {
      const finalUrl = xhr.responseURL || meta.url;
      if (!shouldCapture('xhr', finalUrl)) return;
      if (meta.reqSkip) return; // request 阶段已跳过 => 什么都不发

      const responseHeaders = parseHeaders(xhr.getAllResponseHeaders ? xhr.getAllResponseHeaders() : '');
      const status = xhr.status;
      const mime = String(responseHeaders['content-type'] || '').split(';')[0].trim().toLowerCase();

      const decision = ruleDecision('response', finalUrl, meta.method,
        lowerBag(meta.requestHeaders), responseHeaders, status);
      if (decision.action === 'skip') {
        stats.skipped++;
        skip('rule-skip-response');
        log('XHR SKIP (response phase)', `rule=${decision.rule}`, `status=${status}`, short(finalUrl));
        return;
      }
      stats.sent++;
      log('XHR SEND', `rule=${decision.rule}`, `verdict=${decision.verdict}`,
          `status=${status}`, `mime=${mime || '-'}`, short(finalUrl));

      const rec = baseRecord('xhr', {
        method: meta.method, url: meta.url,
        headers: meta.requestHeaders, bodyPreview: meta.bodyPreview
      }, meta.startedAt, meta.t0, decision);
      rec.url = finalUrl;
      rec.status = status;
      rec.statusText = xhr.statusText;
      rec.responseHeaders = responseHeaders;
      rec.responseType = `xhr:${xhr.responseType || 'text'}`;

      const budget = bodyBudget(responseHeaders);
      if (budget.preSkip) {
        rec.skipReason = 'content-length-over-cap';
        rec.declaredBytes = budget.declared;
        skip(rec.skipReason);
        emit(rec);
        return;
      }

      const responseType = xhr.responseType || '';
      const limit = budget.cap;
      let u8 = null;
      try {
        if (responseType === '' || responseType === 'text') {
          u8 = new NativeTextEncoder().encode(xhr.responseText || '');
        } else if (responseType === 'arraybuffer' && xhr.response) {
          u8 = new Uint8Array(xhr.response.slice(0));
        } else if (responseType === 'json') {
          u8 = new NativeTextEncoder().encode(JSON.stringify(xhr.response == null ? null : xhr.response));
        } else if (responseType === 'blob' && xhr.response && xhr.response.arrayBuffer) {
          Promise.resolve(xhr.response.arrayBuffer())
            .then((ab) => { emit(attachBody(rec, new Uint8Array(ab), limit)); })
            .catch(() => { rec.skipReason = 'blob-read-failed'; emit(rec); });
          return;
        } else if (responseType === 'document') {
          rec.skipReason = 'document-response';
          emit(rec);
          return;
        } else {
          u8 = new NativeTextEncoder().encode(String(xhr.responseText || ''));
        }
      } catch (_) { u8 = null; }
      emit(attachBody(rec, u8, limit));
    }

    log('XHR hook INSTALLED (open/send/setRequestHeader patched)');
  } else {
    log('XHR NOT AVAILABLE in this realm - hook skipped');
  }

  // ---------------------------------------------------------------- 配置推送

  globalThis.addEventListener('message', (ev) => {
    try {
      const d = ev.data;
      if (!d || !d[TAG]) return;
      if (d.direction === 'isolated->main' && d.type === 'config') {
        log('config message received', `rules=${d.config && Array.isArray(d.config.rules) ? d.config.rules.length : '-'}`);
      }
      if (ev.source !== (globalThis as any)) skip('config-source-mismatch');
      if (d.direction !== 'isolated->main' || d.type !== 'config' || !d.config) return;
      for (const k of P.MAIN_CONFIG_KEYS) {
        if (Object.prototype.hasOwnProperty.call(d.config, k)) cfg[k] = d.config[k];
      }
      markReady('config-message');
    } catch (_) { /* ignore */ }
  }, false);

  log('install COMPLETE - decision via P.decide(cfg.rules, ctx)');
}

boot();
