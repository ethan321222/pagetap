/**
 * PageTap 可交互元素快照 runner（ISOLATED content script）。
 *
 * 应答 service worker 发来的 `MSG_COMMAND {cmd:'getInteractives'}`。
 * 这是语义投影，不是 DOM 转储：
 *   - 候选按 tag / role 挑选，隐藏节点被丢弃
 *   - 每个幸存者拿到一个短寿命 ref（@e1、@e2……）
 *   - 除结构化列表外还产出一份紧凑的文本摘要
 *
 * 只读：不改 DOM、不派发合成事件、不导航、不发网络请求。
 * ref -> 元素映射发布在 globalThis 上，供之后 clickElement 把 ref 解析回
 * 节点。ref 每次调用都重建 —— 只对发出它的那次快照有效。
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

  // 写死的上限 —— 不是请求参数。与 get-interactives.ts 保持同步。
  const MAX_ELEMENTS = 300;
  const MAX_NAME_CHARS = 80;
  const MAX_TEXT_CHARS = 20000;
  const MAX_SNAPSHOT_CHARS = 30000;

  const CANDIDATE_SELECTOR = [
    'a[href]', 'button', 'input', 'select', 'textarea', 'summary',
    '[contenteditable]', '[role]', '[tabindex]'
  ].join(',');

  /** 先看 ARIA role，再从 tag / input type 做合理推断。 */
  function roleOf(el) {
    const explicit = (el.getAttribute && el.getAttribute('role') || '').trim();
    if (explicit) return explicit.toLowerCase();
    const tag = (el.tagName || '').toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'select') return 'combobox';
    if (tag === 'input') {
      const type = String(el.type || 'text').toLowerCase();
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
      if (type === 'range') return 'slider';
      if (type === 'file') return 'button';
      return 'textbox';
    }
    if (el.isContentEditable) return 'textbox';
    return tag || 'generic';
  }

  function textOf(node) {
    return String((node && (node.innerText || node.textContent)) || '').replace(/\s+/g, ' ').trim();
  }

  /** aria-label > labelledby > placeholder > title > value > alt > 文本。 */
  function nameOf(el, role) {
    const aria = String(el.getAttribute && el.getAttribute('aria-label') || '').trim();
    if (aria) return aria;
    const labelledBy = String(el.getAttribute && el.getAttribute('aria-labelledby') || '').trim();
    if (labelledBy) {
      const parts = [];
      for (const id of labelledBy.split(/\s+/)) {
        if (!id) continue;
        try {
          const ref = document.getElementById(id);
          if (ref) parts.push(textOf(ref));
        } catch (_) { /* 忽略无效 id */ }
      }
      const joined = parts.filter(Boolean).join(' ').trim();
      if (joined) return joined;
    }
    const placeholder = String(el.getAttribute && el.getAttribute('placeholder') || '').trim();
    if (placeholder) return placeholder;
    const title = String(el.getAttribute && el.getAttribute('title') || '').trim();
    if (title) return title;
    // 绝不把密码值回显进快照。
    const isPassword = String(el.type || '').toLowerCase() === 'password';
    if (!isPassword && (role === 'button' || role === 'checkbox' || role === 'radio')) {
      const value = String(el.value || '').trim();
      if (value) return value;
    }
    const alt = String(el.getAttribute && el.getAttribute('alt') || '').trim();
    if (alt) return alt;
    return textOf(el);
  }

  function isVisible(el) {
    try {
      if (el.hidden === true) return false;
      if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
      const cs = getComputedStyle(el);
      if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
      if (el.getClientRects && el.getClientRects().length === 0) return false;
      return true;
    } catch (_) {
      return false;
    }
  }

  function scan(req) {
    const r = req || {};
    let root: ParentNode = document;
    if (r.selector) {
      try {
        const found = document.querySelector(String(r.selector));
        if (!found) return fail('selector_timeout', `选择器未匹配到元素: ${r.selector}`);
        root = found;
      } catch (err) {
        return fail('invalid_call', `selector 无效：${String((err && err.message) || err)}`);
      }
    }

    let nodes;
    try { nodes = root.querySelectorAll(CANDIDATE_SELECTOR); }
    catch (err) { return failUnknown(err); }

    const elements = [];
    const refMap = new Map();
    const lines = [];
    let truncated = false;

    for (let i = 0; i < nodes.length; i++) {
      if (elements.length >= MAX_ELEMENTS) { truncated = true; break; }
      const el = nodes[i];
      if (!isVisible(el)) continue;

      const role = roleOf(el);
      const name = nameOf(el, role).slice(0, MAX_NAME_CHARS);
      const ref = '@e' + (elements.length + 1);
      const tag = (el.tagName || '').toLowerCase();
      const type = tag === 'input' ? String(el.type || 'text').toLowerCase() : undefined;
      const disabled = !!(el.disabled === true ||
        (el.getAttribute && el.getAttribute('aria-disabled') === 'true'));
      const checked = (role === 'checkbox' || role === 'radio' || role === 'switch')
        ? !!(el.checked === true || (el.getAttribute && el.getAttribute('aria-checked') === 'true'))
        : undefined;

      elements.push({
        ref, role, name, tag,
        ...(type ? { type } : {}),
        disabled,
        ...(checked !== undefined ? { checked } : {}),
        visible: true,
        frameId: 0
      });
      refMap.set(ref, el);

      const state = [];
      if (disabled) state.push('disabled');
      if (checked === true) state.push('checked');
      const suffix = state.length ? ' [' + state.join(', ') + ']' : '';
      lines.push('- ' + role + ' "' + name + '" [ref=' + ref + ']' + suffix);
    }

    // 发布 ref -> 元素映射供 clickElement(ref) 使用。每次调用重建。
    globalThis.PAGETAP_INTERACTIVE_REFS = refMap;

    let text = lines.join('\n');
    if (text.length > MAX_TEXT_CHARS) {
      text = text.slice(0, MAX_TEXT_CHARS);
      truncated = true;
    }

    let result = {
      elements,
      text,
      count: elements.length,
      truncated,
      title: document.title || '',
      url: location.href,
      frameId: 0
    };
    // 整个 payload 的硬上限，独立于上面两个上限。
    const asText = JSON.stringify(result);
    if (asText.length > MAX_SNAPSHOT_CHARS) {
      // 先丢 text 字段 —— 结构化元素才是主要数据。
      result.text = '';
      truncated = true;
    }
    return ok(result);
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    try {
      if (!msg || msg.type !== MSG_COMMAND || msg.cmd !== 'getInteractives') return;
      sendResponse(scan(msg.request));
    } catch (err) {
      sendResponse(failUnknown(err));
    }
  });
}

boot();
