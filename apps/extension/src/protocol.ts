/**
 * PageTap 共享协议 + 声明式采集规则。
 *
 * 本文件刻意不含任何 chrome.* API 调用，以便加载进四个完全独立的
 * JS realm：
 *   - MAIN world content script      （页面 JS realm）
 *   - ISOLATED world content script  （扩展 realm）
 *   - service worker                 （importScripts）
 *   - offscreen document             （script tag）
 *
 * 规则引擎是"采什么"的唯一真源。各 realm 都拿自己手头有的字段调同一个
 * `decide(rules, ctx)`。两个阶段：
 *   - request  ctx = { url, method, requestHeaders }
 *   - response ctx = { url, method, requestHeaders, responseHeaders, status }
 *
 * 语义（刻意 fail-open）：
 *   - 规则按顺序求值，第一条命中即生效
 *   - `match` 内的字段之间是 AND
 *   - 必需 header 缺席 => UNKNOWN => fail-open 发送
 *   - UNKNOWN 一律等于发送（CORS 藏起来的 header 绝不能导致静默丢弃）
 *   - 没有规则命中 => 发送
 *   - 只有显式命中的 `action:'skip'` 规则才阻止发送
 *
 * 传输常量与服务/错误契约（wsUrl / 版本号 / SERVICE_NAMES / ERROR_NAMES /
 * ServiceError 类层级）一律从 `@pagetap/protocol` 导入，本文件不再存副本——
 * esbuild bundle 会把它们内联进四个 realm 各自的产物，源码层保持单一真源。
 *
 * `MSG_*` 是扩展内部消息总线（SW ↔ content script / popup / offscreen），
 * 与 WS 线协议 `WsFrame` 是两层，绝不混用：线协议由 offscreen 直接处理。
 */
import {
  DEFAULT_WS_URL,
  PROTOCOL_VERSION,
  ERROR_NAMES,
  ERROR_CTORS,
  SERVICE_NAMES,
  ServiceError,
  serializeError,
  deserializeError,
} from '@pagetap/protocol';
import { newId, truncate } from '@pagetap/core';

function createProtocol() {
  const DEFAULTS: any = Object.freeze({
    enabled: true,
    wsUrl: DEFAULT_WS_URL,
    token: '',

    // 诊断日志。在 options 页关掉即可完全静默。
    debug: true,

    /**
     * 决定 send/skip 的有序规则列表。
     * 默认只发 GET + JSON 响应；其余全部跳过。
     * header key 统一小写；header value 做子串匹配（不区分大小写），
     * 所以 'json' 能匹配 'application/json; charset=utf-8'。
     */
    rules: [
      { id: 'json', enabled: true, match: { method: ['GET'], responseHeaders: { 'content-type': 'json' } }, action: 'send' },
      { id: 'fallback', enabled: true, match: {}, action: 'skip' }
    ],

    // 采集行为开关（不是"采什么"的规则）。
    // v1 把链路压到最小：只采页内 fetch/XHR 的 GET+JSON。
    // 图片由下游服务从 JSON body 里提取；
    // DOM 媒体 URL 和 webRequest 元数据对那条链路只是噪音。
    captureFetch: true,
    captureXhr: true,
    captureMediaDom: false,
    captureWebRequestMeta: false,
    dedupeWebRequest: true,

    /**
     * 单条响应的 body 读取上限（字节），可在 options UI 配置。
     * 若响应声明（content-length）或实际读取超过该值，body 不发送 ——
     * record 仍以元数据形式转发。这是尺寸护栏，不是 HTTP header 采集规则。
     */
    maxBodyBytes: 1024 * 1024,

    batchMs: 60,
    queueLimit: 2000
  });

  const MAIN_CONFIG_KEYS = Object.freeze([
    'enabled', 'rules', 'captureFetch', 'captureXhr', 'debug', 'maxBodyBytes'
  ]);

  /**
   * maxBodyBytes 的绝对天花板。就算用户在 options UI 填了超大值，
   * 生效值也会被钳到这里。既保证 clone()/tee() 不会缓冲无界 body，
   * 也保证 base64 之后仍低于接收端 16MB 的 WebSocket 帧上限。
   * 不可由用户配置。
   */
  const BODY_HARD_CAP = 8 * 1024 * 1024;

  const VERDICT = Object.freeze({ MATCH: 'match', NOMATCH: 'nomatch', UNKNOWN: 'unknown' });

  function logger(realm, enabled) {
    const prefix = `[PageTap][${realm}]`;
    return function log() {
      try {
        if (typeof enabled === 'function' && !enabled()) return;
        console.log(prefix, ...arguments);
      } catch (_) { /* 日志绝不能引发新错误 */ }
    };
  }

  function shortUrl(u, max) {
    return truncate(u, max);
  }

  function uid() {
    return newId();
  }

  // -------------------------------------------------------- 内部请求-响应
  // 扩展内部（SW ↔ content script）同样只用 ServiceResult 一种信封，
  // 同样只用 ServiceErrorWire 一种错误线上形状；绝不另造 ok/error 变体。

  function ok(data: any): any {
    return { ok: true, data };
  }

  function fail(err: any): any {
    return { ok: false, error: serializeError(err) };
  }

  /** 把内部 ServiceResult 解包为 data；失败则还原为 ServiceError 子类抛出。 */
  function unwrap(raw) {
    if (!raw || typeof raw !== 'object') {
      throw new ERROR_CTORS.no_response();
    }
    if (raw.ok === true) return raw.data;
    const wire = raw.error && typeof raw.error === 'object'
      ? raw.error
      : { name: 'unknown', message: String(raw.error || 'service returned no response') };
    throw deserializeError(wire);
  }

  // ------------------------------------------------------------ 规则引擎

  function lowerHeaders(bag) {
    const out = {};
    if (!bag || typeof bag !== 'object') return out;
    for (const k of Object.keys(bag)) out[k.toLowerCase()] = bag[k];
    return out;
  }

  /** 子串匹配，不区分大小写。expected 可以是 string 或 string[]。 */
  function valueMatches(actual, expected) {
    const list = Array.isArray(expected) ? expected : [expected];
    const a = String(actual ?? '').toLowerCase();
    for (const e of list) {
      if (e == null) continue;
      if (a.indexOf(String(e).toLowerCase()) >= 0) return true;
    }
    return false;
  }

  /**
   * 把期望的 header 集合与本阶段可见的 header 对比。
   *   - 没有期望 key         => MATCH
   *   - 本阶段完全没有 header => UNKNOWN（该阶段看不到 header）
   *   - 期望 key 缺席         => UNKNOWN（CORS 藏了 / 没发）
   *   - value 不匹配          => NOMATCH
   */
  function evalHeaders(want, actualBag) {
    if (!want || typeof want !== 'object' || !Object.keys(want).length) return VERDICT.MATCH;
    if (actualBag == null) return VERDICT.UNKNOWN;
    const bag = lowerHeaders(actualBag);
    for (const rawKey of Object.keys(want)) {
      const key = rawKey.toLowerCase();
      if (!(key in bag)) return VERDICT.UNKNOWN;
      if (!valueMatches(bag[key], want[rawKey])) return VERDICT.NOMATCH;
    }
    return VERDICT.MATCH;
  }

  /** 所有字段之间是 AND。任一 NOMATCH 即胜出；否则任一 UNKNOWN 胜出。 */
  function evalCondition(spec, ctx) {
    if (!spec || typeof spec !== 'object') return VERDICT.MATCH;
    let unknown = false;

    if (spec.url != null && String(spec.url).length) {
      if (!valueMatches(ctx.url, spec.url)) return VERDICT.NOMATCH;
    }
    if (Array.isArray(spec.method) && spec.method.length) {
      const m = String(ctx.method || 'GET').toUpperCase();
      const hit = spec.method.some((x) => String(x).toUpperCase() === m);
      if (!hit) return VERDICT.NOMATCH;
    }

    const rh = evalHeaders(spec.requestHeaders, ctx.requestHeaders);
    if (rh === VERDICT.NOMATCH) return VERDICT.NOMATCH;
    if (rh === VERDICT.UNKNOWN) unknown = true;

    const resh = evalHeaders(spec.responseHeaders, ctx.responseHeaders);
    if (resh === VERDICT.NOMATCH) return VERDICT.NOMATCH;
    if (resh === VERDICT.UNKNOWN) unknown = true;

    return unknown ? VERDICT.UNKNOWN : VERDICT.MATCH;
  }

  /**
   * 对一个上下文决定 send/skip。两个阶段用同一个函数；
   * 阶段只是把手头有的字段传进来。返回 { action, rule, verdict }。
   */
  function decide(rules, ctx): any {
    const list = Array.isArray(rules) ? rules : [];
    const c = ctx || {};
    for (const r of list) {
      if (!r || r.enabled === false) continue;
      const v = evalCondition(r.match, c);
      if (v === VERDICT.MATCH) {
        return { action: r.action === 'skip' ? 'skip' : 'send', rule: r.id || '', verdict: v };
      }
      if (v === VERDICT.UNKNOWN) {
        // 无法判定（例如 CORS 藏了该 header）=> 转发，绝不丢弃。
        return { action: 'send', rule: r.id || '', verdict: v };
      }
    }
    return { action: 'send', rule: '', verdict: VERDICT.NOMATCH };
  }

  /**
   * 诊断 "storage" 权限在本 realm 是否真正生效。
   * 走一遍真实的 set -> get -> remove，每步都检查 lastError。
   */
  function checkStoragePermission(realm, cb) {
    const tag = '[PageTap][' + realm + '][storage]';
    const api = globalThis.chrome;
    let settled = false;
    let timer = null;
    const finish = (ok, detail) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      const line = `${tag} chrome.storage 权限：【${ok ? '生效' : '未生效'}】（${detail}）`;
      const css = ok
        ? 'background:#16a34a;color:#fff;font-size:14px;font-weight:700;padding:4px 10px;border-radius:4px;'
        : 'background:#d24b4b;color:#fff;font-size:14px;font-weight:700;padding:4px 10px;border-radius:4px;';
      try { console.log(`%c ${line} `, css); } catch (_) { /* console 不可用 */ }
      if (typeof cb === 'function') {
        try { cb({ ok: ok, detail: detail }); } catch (_) { /* 回调绝不能抛出 */ }
      }
    };
    timer = setTimeout(() => finish(false, '调用 2s 内无回调，可能被浏览器拦截'), 2000);
    try {
      if (!api || !api.storage || !api.storage.local) {
        finish(false, 'chrome.storage.local 不存在：扩展上下文无效或 manifest 权限未加载');
        return;
      }
      const KEY = '__pagetap_perm_probe__';
      const VAL = 'probe-' + Date.now();
      api.storage.local.set({ [KEY]: VAL }, () => {
        const e1 = api.runtime && api.runtime.lastError;
        if (e1) { finish(false, 'set 被拒：' + e1.message); return; }
        api.storage.local.get(KEY, (res) => {
          const e2 = api.runtime && api.runtime.lastError;
          if (e2) { finish(false, 'get 被拒：' + e2.message); return; }
          const ok = !!(res && res[KEY] === VAL);
          try { api.storage.local.remove(KEY); } catch (_) { /* 尽力清理 */ }
          finish(ok, ok ? 'local.set/get/remove 读写均成功' : '写入后读回值不一致');
        });
      });
    } catch (err) {
      finish(false, '调用抛错：' + String((err && err.message) || err));
    }
  }

  return Object.freeze({
    VERSION: PROTOCOL_VERSION,
    TAG: '__pagetap_v1__',
    MSG_RECORDS: 'PAGETAP_RECORDS',
    MSG_PUSH: 'PAGETAP_PUSH',
    MSG_STATUS: 'PAGETAP_STATUS',
    MSG_COMMAND: 'PAGETAP_COMMAND',
    MSG_RPC: 'PAGETAP_RPC',
    OFFSCREEN_URL: 'src/offscreen.html',
    // 服务与错误契约的唯一定义在 @pagetap/protocol，这里只是透出给各
    // importScripts / script-tag realm 共享同一份 Error 类层级。
    SERVICE_NAMES,
    ERROR_NAMES,
    ERRORS: ERROR_CTORS,
    ServiceError,
    serializeError,
    deserializeError,
    ok, fail, unwrap,
    DEFAULTS,
    DEFAULT_RULES: DEFAULTS.rules,
    MAIN_CONFIG_KEYS,
    BODY_HARD_CAP,
    VERDICT,
    logger, shortUrl, uid, checkStoragePermission,
    // 唯一的规则引擎
    lowerHeaders, valueMatches, evalHeaders, evalCondition, decide
  });
}

globalThis.PAGETAP = createProtocol();
