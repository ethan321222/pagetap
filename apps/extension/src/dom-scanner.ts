/**
 * PageTap 媒体 URL 扫描器（ISOLATED world）。
 *
 * v1 范围：<img> / <video> / <audio> / <source> / poster / srcset 一律
 * 只取 URL。绝不尝试获取它们的字节（那需要重新发起请求，属于被禁止的行为）。
 */
function boot() {
  'use strict';

  const bridge = globalThis.PAGETAP_BRIDGE;
  // ISOLATED realm 可能没有自己的 PAGETAP 全局对象（见 content-bridge.js）。
  const P = globalThis.PAGETAP || (bridge && bridge.P);
  if (!P || !bridge) return;

  const SELECTOR = 'img,video,audio,source,track,iframe,embed,object,picture';
  const ATTRS = ['src', 'srcset', 'poster', 'data', 'href'];
  const seen = new Set();
  let enabled = P.DEFAULTS.captureMediaDom;
  let rules: any[] = P.DEFAULTS ? (P.DEFAULT_RULES as unknown as any[]) : [];
  function cfgRules() { return rules; }

  try {
    chrome.storage.local.get(P.DEFAULTS, (cfg) => {
      if (cfg && typeof cfg.captureMediaDom === 'boolean') enabled = cfg.captureMediaDom;
      if (cfg && Array.isArray(cfg.rules)) rules = cfg.rules;
    });
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      if (changes.captureMediaDom) enabled = changes.captureMediaDom.newValue !== false;
      if (changes.rules && Array.isArray(changes.rules.newValue)) rules = changes.rules.newValue;
    });
  } catch (_) { /* 忽略 storage 权限问题 */ }

  function absolute(value) {
    try { return new URL(value, document.baseURI).href; } catch (_) { return null; }
  }

  function emitUrl(tag, attr, url) {
    if (!/^https?:\/\//i.test(url)) return;
    const key = `${url}|${tag}|${attr}`;
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 8000) seen.clear();

    // 同一套规则引擎；DOM 记录没有响应头，基于 header 的规则会得到
    // UNKNOWN → fail-open 放行发送。url/method 规则仍然生效。
    let decision;
    try { decision = P.decide(cfgRules(), { url, method: 'GET' }); }
    catch (_) { decision = { action: 'send', rule: 'engine-error' }; }
    if (decision.action === 'skip') return;

    bridge.enqueue({
      id: P.uid(),
      version: P.VERSION,
      source: 'dom',
      decision: decision.action,
      rule: decision.rule,
      startedAt: Date.now(),
      finishedAt: Date.now(),
      method: 'GET',
      url,
      tag,
      attribute: attr,
      status: 0,
      durationMs: 0,
      requestHeaders: {},
      responseHeaders: {},
      hasBody: false,
      bodySize: 0,
      bodyTruncated: false,
      bodyBase64: null,
      skipReason: 'media-url-only'
    });
  }

  function handleElement(el) {
    if (!enabled || !el || el.nodeType !== 1 || !el.getAttribute) return;
    const tag = String(el.tagName || '').toLowerCase();
    for (const attr of ATTRS) {
      let raw;
      try { raw = el.getAttribute(attr); } catch (_) { continue; }
      if (!raw) continue;
      const values = attr === 'srcset'
        ? String(raw).split(',').map((part) => part.trim().split(/\s+/)[0])
        : [String(raw)];
      for (const value of values) {
        if (!value || value.startsWith('data:')) continue;
        const url = absolute(value);
        if (url) emitUrl(tag, attr, url);
      }
    }
  }

  function scan(root) {
    try {
      if (root.matches && root.matches(SELECTOR)) handleElement(root);
      const nodes = root.querySelectorAll ? root.querySelectorAll(SELECTOR) : [];
      for (const n of nodes) handleElement(n);
    } catch (_) { /* 忽略畸形节点 */ }
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      if (m.type === 'attributes') {
        handleElement(m.target);
      } else {
        for (const n of m.addedNodes) if (n && n.nodeType === 1) scan(n);
      }
    }
  });

  function start() {
    scan(document);
    try {
      observer.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ATTRS
      });
    } catch (_) { /* 忽略：无法 observe 时退化为仅首扫 */ }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
}

boot();
