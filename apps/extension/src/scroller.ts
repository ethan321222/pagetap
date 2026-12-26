/**
 * PageTap 滚动执行器（ISOLATED content script）。
 *
 * 应答 service worker 发来的 `MSG_COMMAND {cmd:'scroll'}`。对页面内容
 * 只读：不改 DOM、不派发合成事件、不注入脚本。唯一副作用是浏览器
 * 自身的滚动位置。内部消息走统一 ServiceResult / ServiceErrorWire。
 */
function boot() {
  'use strict';

  // 不依赖 protocol.js：陈旧页面可能没有该全局对象。
  const P = globalThis.PAGETAP;
  const MSG_COMMAND = (P && P.MSG_COMMAND) || 'PAGETAP_COMMAND';
  const ok = (data) => P ? P.ok(data) : { ok: true, data };
  const fail = (name, message) => P
    ? P.fail(new P.ERRORS[name](message))
    : { ok: false, error: { name, message } };
  const failUnknown = (err) => fail('unknown', String((err && err.message) || err));

  function position() {
    const doc = document.documentElement || document.body;
    const viewport = window.innerHeight;
    const maxScroll = Math.max(0, (doc && doc.scrollHeight ? doc.scrollHeight : 0) - viewport);
    return {
      scrollY: Math.round(window.scrollY || window.pageYOffset || 0),
      maxScroll: Math.round(maxScroll),
      viewportHeight: viewport,
      docHeight: doc && doc.scrollHeight ? doc.scrollHeight : 0
    };
  }

  function scrollPage(req) {
    const r = req || {};
    const behavior = r.behavior === 'smooth' ? 'smooth' : 'auto';
    const before = position();
    const direction = ['top', 'bottom', 'down', 'up'].includes(r.direction) ? r.direction : 'down';
    const pixels = Math.max(1, Math.min(Number(r.pixels) || 600, 100000));

    let selector = '';
    if (r.selector) {
      selector = String(r.selector);
      const el = document.querySelector(selector);
      if (!el) return fail('selector_timeout', `选择器未匹配到元素: ${selector}`);
      el.scrollIntoView({ block: 'start', behavior });
    } else if (direction === 'top') {
      window.scrollTo({ top: 0, behavior });
    } else if (direction === 'bottom') {
      window.scrollTo({ top: before.maxScroll, behavior });
    } else if (direction === 'up') {
      window.scrollTo({ top: Math.max(0, before.scrollY - pixels), behavior });
    } else {
      window.scrollTo({ top: Math.min(before.maxScroll, before.scrollY + pixels), behavior });
    }

    return ok({
      direction,
      selector,
      behavior,
      pixels: selector ? 0 : pixels,
      before: before.scrollY,
      ...position()
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    try {
      if (!msg || msg.type !== MSG_COMMAND || msg.cmd !== 'scroll') return;
      sendResponse(scrollPage(msg.request));
    } catch (err) {
      sendResponse(failUnknown(err));
    }
  });
}

boot();
