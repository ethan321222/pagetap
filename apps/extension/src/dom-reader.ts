/**
 * PageTap DOM 读取器（ISOLATED content script）。
 *
 * 应答 service worker 发来的 `MSG_COMMAND {cmd:'getDom'}`。只读：
 * 不注入脚本、不改 DOM、不派发事件、不发网络请求。
 * 跑在 ISOLATED world，页面 JS 看不见也篡改不了它。
 *
 * 内部消息同样走统一 ServiceResult 信封与 ServiceErrorWire 错误形状。
 */
function boot() {
  'use strict';

  // 不依赖 protocol.js 一定存在：注入到已打开页面的 content script 在
  // 扩展重载后可能是陈旧的。回退到线上传输常量，让该能力仍能应答。
  const P = globalThis.PAGETAP;
  const MSG_COMMAND = (P && P.MSG_COMMAND) || 'PAGETAP_COMMAND';
  const ok = (data) => P ? P.ok(data) : { ok: true, data };
  const fail = (name, message) => P
    ? P.fail(new P.ERRORS[name](message))
    : { ok: false, error: { name, message } };
  const failUnknown = (err) => fail('unknown', String((err && err.message) || err));
  // 写死、不可配置的上限。不要暴露成请求参数。
  const MAX_CHARS = 1000000;

  function readDom(req) {
    const r = req || {};
    const selector = r.selector ? String(r.selector) : '';
    const root = selector ? document.querySelector(selector) : document.documentElement;
    if (!root) {
      return fail('selector_timeout', `选择器未匹配到元素: ${selector}`);
    }

    let content = '';
    if (r.format === 'text') {
      content = (('innerText' in root) && (root as HTMLElement).innerText)
        || root.textContent || '';
    } else {
      content = (root as Element).outerHTML || document.documentElement.outerHTML || '';
    }

    let truncated = false;
    if (content.length > MAX_CHARS) {
      content = content.slice(0, MAX_CHARS);
      truncated = true;
    }

    return ok({
      content,
      chars: content.length,
      truncated,
      title: document.title || '',
      url: location.href,
      format: r.format === 'text' ? 'text' : 'html'
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // 整个回调做异常隔离：这里任何抛错都会让发送方的 sendMessage Promise
    // 变成 rejected，看起来像能力坏了。
    try {
      if (!msg || msg.type !== MSG_COMMAND || msg.cmd !== 'getDom') return;
      sendResponse(readDom(msg.request));
    } catch (err) {
      sendResponse(failUnknown(err));
    }
  });
}

boot();
