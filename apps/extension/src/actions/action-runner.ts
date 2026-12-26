/**
 * PageTap 动作执行器（ISOLATED content script）。
 *
 * 执行不需要代码注入的轻量 DOM 动作：
 *   - getPageMeta ：文档级元信息（title、lang、viewport 等）
 *   - getPageState：页面运行时状态（可见性、焦点、滚动位置）
 *   - clickElement：点击 CSS selector 或 ref 匹配到的元素
 *
 * 不注入脚本、不 eval、不导航，除刻意的 .click() 外不改 DOM。
 * 绝不触碰采集流水线。内部消息走统一 ServiceResult / ServiceErrorWire。
 */
function boot() {
  'use strict';

  // 不依赖 protocol.js：陈旧页面可能没有 PAGETAP 全局对象。
  const P = globalThis.PAGETAP;
  const MSG_COMMAND = (P && P.MSG_COMMAND) || 'PAGETAP_COMMAND';
  const ok = (data) => P ? P.ok(data) : { ok: true, data };
  const fail = (name, message) => P
    ? P.fail(new P.ERRORS[name](message))
    : { ok: false, error: { name, message } };
  const failUnknown = (err) => fail('unknown', String((err && err.message) || err));
  const MAX_TEXT = 300;

  function metaValue(sel) {
    const el = document.querySelector(sel);
    return el ? String(el.getAttribute('content') || '').slice(0, MAX_TEXT) : '';
  }

  function getPageMeta() {
    const de = document.documentElement;
    const dim = {
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      scrollWidth: de ? de.scrollWidth : 0,
      scrollHeight: de ? de.scrollHeight : 0,
      scrollY: Math.round(window.scrollY || window.pageYOffset || 0)
    };
    return ok({
      title: document.title || '',
      lang: de && de.lang ? de.lang : '',
      charset: document.characterSet || '',
      readyState: document.readyState,
      url: location.href,
      description: metaValue('meta[name="description"]'),
      ogTitle: metaValue('meta[property="og:title"]'),
      ogImage: metaValue('meta[property="og:image"]'),
      canonical: (() => {
        const el = document.querySelector('link[rel="canonical"]');
        return el ? String((el as HTMLLinkElement).href || '') : '';
      })(),
      viewport: dim
    });
  }

  function getPageState() {
    const de = document.documentElement;
    const scrollY = Math.round(window.scrollY || window.pageYOffset || 0);
    const docHeight = de ? de.scrollHeight : 0;
    const viewportHeight = window.innerHeight || 0;
    const maxScroll = Math.max(0, docHeight - viewportHeight);
    return ok({
      url: location.href,
      title: document.title || '',
      readyState: document.readyState,
      visibilityState: document.visibilityState,
      hidden: document.hidden === true,
      hasFocus: document.hasFocus() === true,
      scrollY,
      docHeight,
      viewportHeight,
      maxScroll
    });
  }

  function clickElement(req) {
    const r = req || {};

    // 最近一次 getInteractives 快照给出的 ref 优先。它经由同一 realm 里
    // runner 发布的 ref map 解析。
    let el;
    let ref = '';
    if (r.ref) {
      ref = String(r.ref);
      const refMap = globalThis.PAGETAP_INTERACTIVE_REFS;
      if (!refMap || typeof refMap.get !== 'function') {
        return fail('no_response', 'ref 不可用：请先调用 getInteractives，并刷新目标页（旧 content script 无 ref map）');
      }
      const target = refMap.get(ref);
      if (!target) {
        return fail('no_tab', `ref 已失效或不存在：${ref}（页面变化后需重新 getInteractives）`);
      }
      el = target as HTMLElement;
    } else {
      const selector = r.selector ? String(r.selector) : '';
      if (!selector) return fail('invalid_call', '缺少 selector 或 ref');

      let nodes;
      try {
        nodes = document.querySelectorAll(selector);
      } catch (err) {
        return fail('invalid_call', `selector 无效：${String((err && err.message) || err)}`);
      }
      if (!nodes.length) return fail('selector_timeout', `selector 未匹配到元素：${selector}`);

      const index = Number.isInteger(r.index) && r.index >= 0 ? Math.min(r.index, nodes.length - 1) : 0;
      el = nodes[index] as HTMLElement;
    }
    const info = {
      tag: el.tagName ? el.tagName.toLowerCase() : '',
      id: el.id || '',
      href: (el as HTMLAnchorElement).href || '',
      text: String(el.textContent || '').trim().slice(0, MAX_TEXT)
    };
    el.click();
    return ok({
      ...(ref ? { ref } : { index: Number.isInteger(r.index) && r.index >= 0 ? r.index : 0 }),
      ...info
    });
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    try {
      if (!msg || msg.type !== MSG_COMMAND) return;
      if (msg.cmd === 'getPageMeta') {
        sendResponse(getPageMeta());
      } else if (msg.cmd === 'getPageState') {
        sendResponse(getPageState());
      } else if (msg.cmd === 'clickElement') {
        sendResponse(clickElement(msg.request));
      }
    } catch (err) {
      sendResponse(failUnknown(err));
    }
  });
}

boot();
