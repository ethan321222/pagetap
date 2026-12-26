/**
 * PageTap fetch 能力（SW 侧）。
 *
 * 只收 tabId。在该 tab 的主 frame 里（默认 ISOLATED world）执行调用方
 * 给的 fetch，因此用的是页面自己的 origin/cookie。这是显式动作请求 ——
 * 不是对已捕获请求的重放。MAIN world 的采集 hook 只看得见来自 MAIN 的
 * fetch：ISOLATED fetch 完全绕过它，MAIN world fetch 受采集规则约束
 * （结果字段 `recorded` 会报告你处在哪种情况）。
 *
 * 固定护栏：30s 超时、100 万字符响应体、仅 http(s)。
 * 成功返回 FetchPageData，失败抛 ServiceError 子类。
 */
function createFetchPage() {
  'use strict';

  const C = globalThis.PAGETAP_ACTION_COMMON;
  const E = globalThis.PAGETAP.ERRORS;
  const TIMEOUT_MS = 30000;
  const MAX_BODY_CHARS = 1000000;

  /** 自包含：chrome.scripting 会序列化本函数。 */
  async function runner(payload) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), payload.timeoutMs);
    try {
      const init: any = {
        method: payload.method || 'GET',
        headers: payload.headers || {},
        credentials: payload.credentials || 'same-origin',
        signal: ctrl.signal
      };
      if (payload.body != null && !['GET', 'HEAD'].includes(String(init.method).toUpperCase())) {
        init.body = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body);
      }
      const res = await fetch(payload.url, init);
      clearTimeout(timer);
      const headers = {};
      res.headers.forEach((v, k) => { headers[String(k).toLowerCase()] = v; });
      const raw = await res.text();
      const truncated = raw.length > payload.cap;
      return {
        status: res.status,
        statusText: res.statusText || '',
        headers,
        body: truncated ? raw.slice(0, payload.cap) : raw,
        chars: Math.min(raw.length, payload.cap),
        truncated,
        url: res.url || payload.url
      };
    } catch (err) {
      clearTimeout(timer);
      const name = err && err.name || '';
      throw name === 'AbortError'
        ? new Error(`fetch 超时（${payload.timeoutMs}ms）`)
        : err;
    }
  }

  async function fetchPage(req) {
    const started = Date.now();
    const tabId = C.tabIdOf(req);
    const url = req && req.url ? String(req.url) : '';
    if (!/^https?:\/\//i.test(url)) throw new E.invalid_call('fetch 只接受 http(s) URL');
    const world: 'MAIN' | 'ISOLATED' = String(req.world || 'ISOLATED').toUpperCase() === 'MAIN'
      ? 'MAIN' : 'ISOLATED';

    await C.getPageTab(tabId);
    const res = await C.inject(tabId, runner, [{
      url,
      method: req.method || 'GET',
      headers: req.headers || {},
      body: req.body,
      credentials: req.credentials || 'same-origin',
      cap: MAX_BODY_CHARS,
      timeoutMs: TIMEOUT_MS
    }], world);
    return {
      tabId,
      world,
      // true = 该 fetch 跑在 MAIN，因此会穿过采集 hook（是否真的落成
      // record 仍取决于采集规则）；false = ISOLATED，hook 永远看不见。
      recorded: world === 'MAIN',
      status: res.status,
      statusText: res.statusText || '',
      headers: res.headers || {},
      body: res.body || '',
      chars: res.chars || 0,
      truncated: !!res.truncated,
      url: res.url || url,
      elapsedMs: Date.now() - started
    };
  }

  return Object.freeze({ TIMEOUT_MS, MAX_BODY_CHARS, fetchPage });
}

globalThis.PAGETAP_FETCH_PAGE = createFetchPage();
