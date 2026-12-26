/**
 * PageTap 页面加载探针（ISOLATED content script）。
 *
 * 三个独立的 SW 等待能力共用的地基，提供三种应答：
 *   - probeLoad    ：同步返回当前加载状态
 *   - waitLoad     ：等 window load，之后可选再等 CSS selector
 *   - waitSelector ：只等 CSS selector（配合 tabs/navigation 信号使用）
 *
 * 只读：不注入脚本、不改 DOM、不发网络请求。在 document_start 注入，
 * 保证不会错过 load 事件。
 */
function boot() {
  'use strict';

  // 不依赖 protocol.js：陈旧页面可能没有 PAGETAP 全局对象。
  const P = globalThis.PAGETAP;
  const MSG_COMMAND = (P && P.MSG_COMMAND) || 'PAGETAP_COMMAND';
  const ok = (data) => P ? P.ok(data) : { ok: true, data };
  const failUnknown = (err) => P
    ? P.fail(err)
    : { ok: false, error: { name: 'unknown', message: String((err && err.message) || err) } };
  const LOAD_TIMEOUT_MS = 30000;
  const SELECTOR_TIMEOUT_MS = 15000;

  /** `readyState === complete` 是主判据；两个时间戳仅作参考信息。 */
  function loadState() {
    let loadEventEnd = 0;
    let domContentLoadedEventEnd = 0;
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      if (nav) {
        loadEventEnd = Number((nav as any).loadEventEnd) || 0;
        domContentLoadedEventEnd = Number((nav as any).domContentLoadedEventEnd) || 0;
      }
    } catch (_) { /* 旧浏览器 / 无 timing 条目 */ }
    return {
      readyState: document.readyState,
      loadEventEnd,
      domContentLoadedEventEnd,
      loaded: document.readyState === 'complete'
    };
  }

  function waitForLoadEvent(timeoutMs) {
    return new Promise((resolve) => {
      if (loadState().loaded) { resolve(true); return; }
      let done = false;
      let timer: any;
      let onLoad: any;
      const finish = (ok) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        window.removeEventListener('load', onLoad);
        resolve(ok);
      };
      onLoad = () => finish(true);
      timer = setTimeout(() => finish(false), timeoutMs);
      window.addEventListener('load', onLoad, { once: true });
    });
  }

  function waitForSelector(selector, timeoutMs) {
    return new Promise((resolve) => {
      const started = Date.now();
      if (!selector) {
        resolve({ matched: true, skipped: true, elapsedMs: 0 });
        return;
      }
      if (document.querySelector(selector)) {
        resolve({ matched: true, skipped: false, elapsedMs: 0 });
        return;
      }
      let done = false;
      let observer: any;
      let poll: any;
      let timer: any;
      const finish = (matched) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearInterval(poll);
        if (observer) observer.disconnect();
        resolve({ matched, skipped: false, elapsedMs: Date.now() - started });
      };
      const check = () => {
        if (document.querySelector(selector)) finish(true);
      };
      observer = new MutationObserver(check);
      observer.observe(document.documentElement || document, { childList: true, subtree: true });
      poll = setInterval(check, 100);
      timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  function pageInfo() {
    return { ...loadState(), url: location.href, title: document.title || '' };
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    try {
      if (!msg || msg.type !== MSG_COMMAND) return;
      const req = msg.request || {};

      if (msg.cmd === 'probeLoad') {
        sendResponse(ok(pageInfo()));
        return;
      }

      if (msg.cmd === 'waitLoad') {
        void (async () => {
          try {
            const loaded = await waitForLoadEvent(LOAD_TIMEOUT_MS);
            const sel: any = await waitForSelector(
              req.selector ? String(req.selector) : '', SELECTOR_TIMEOUT_MS,
            );
            sendResponse(ok({
              ...pageInfo(),
              loaded,
              selector: req.selector ? String(req.selector) : '',
              selectorMatched: !!sel.matched,
              selectorSkipped: !!sel.skipped,
              timedOut: !loaded || !sel.matched
            }));
          } catch (err) {
            sendResponse(failUnknown(err));
          }
        })();
        return true; // 保持消息通道打开，等待异步回包
      }

      if (msg.cmd === 'waitSelector') {
        void waitForSelector(req.selector ? String(req.selector) : '', SELECTOR_TIMEOUT_MS)
          .then((sel: any) => sendResponse(ok(sel)))
          .catch((err) => sendResponse(failUnknown(err)));
        return true;
      }
    } catch (err) {
      sendResponse(failUnknown(err));
    }
  });
}

boot();
