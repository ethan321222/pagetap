/**
 * PageTap 动作测试台。
 *
 * 能力测试一律放这里，绝不混进 popup 或 options。
 * 本页只负责收集参数并调用 service worker 的服务分发器；
 * 唯一实现在各 src/*.ts 能力模块。
 *
 * `call()` 是唯一的 UI 适配器：把统一 ServiceResult 拆成
 * { ok, data, errorText } 供 DOM 渲染；协议层始终保持单一信封。
 */
function boot() {
  'use strict';
  const P = globalThis.PAGETAP;
  const $ = (id) => document.getElementById(id);
  let lastTabId = 0;

  async function call(cmd, request) {
    let res: any;
    try {
      res = await chrome.runtime.sendMessage({
        type: P.MSG_COMMAND, cmd, request: request || {}
      });
    } catch (err) {
      res = { ok: false, error: { name: 'relay_failed', message: String((err && err.message) || err) } };
    }
    if (!res || typeof res.ok !== 'boolean') {
      return { ok: false, data: {}, errorText: '未知错误', timedOut: false };
    }
    if (res.ok) return { ok: true, data: res.data || {}, errorText: '', timedOut: false };
    const e = res.error || {};
    return {
      ok: false,
      data: {},
      errorText: e.message || '未知错误',
      errorName: e.name || 'unknown',
      timedOut: e.timedOut === true,
    };
  }

  async function go() {
    const input = $('url') as HTMLInputElement;
    const select = $('mode') as HTMLSelectElement;
    const box = $('result');
    box.hidden = false;
    box.className = 'result pending';
    box.textContent = '提交中…';

    const r = await call('open', { url: input.value, mode: select.value });
    if (!r.ok) {
      box.className = 'result bad';
      box.textContent = `打开失败：${r.errorText}`;
      return;
    }
    const res = r.data;
    // 串联 open -> getDom：记住刚打开的 tab。
    lastTabId = Number(res.tabId) || 0;
    if (lastTabId) {
      ($('targetTab') as HTMLInputElement).value = String(lastTabId);
      ($('waitTab') as HTMLInputElement).value = String(lastTabId);
      ($('scrollTab') as HTMLInputElement).value = String(lastTabId);
      ($('actTab') as HTMLInputElement).value = String(lastTabId);
      ($('toolTab') as HTMLInputElement).value = String(lastTabId);
    }

    box.className = 'result ok';
    const where = res.tabId ? `tab #${res.tabId}`
      : (res.windowId ? `window #${res.windowId}` : 'no id');
    box.textContent = [
      `OK  mode=${res.mode}  ${where}`,
      `url=${res.url}`
    ].join('\n');
  }

  async function lookupTabId() {
    const input = ($('lookupUrl') as HTMLInputElement).value.trim();
    const meta = $('domMeta');
    meta.hidden = false;
    if (!input) {
      meta.className = 'meta bad';
      meta.textContent = '请输入 URL 子串';
      return;
    }
    meta.className = 'meta';
    meta.textContent = '查询中…';
    const r = await call('getTabIdByUrl', { url: input });
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = r.errorText;
      return;
    }
    const res = r.data;
    ($('targetTab') as HTMLInputElement).value = String(res.tabId);
    ($('waitTab') as HTMLInputElement).value = String(res.tabId);
    ($('scrollTab') as HTMLInputElement).value = String(res.tabId);
    ($('actTab') as HTMLInputElement).value = String(res.tabId);
    ($('toolTab') as HTMLInputElement).value = String(res.tabId);
    const hit = res.matchedTabs > 1 ? ` · 命中 ${res.matchedTabs} 个，取第一个` : '';
    meta.className = 'meta';
    meta.textContent = `tabId=${res.tabId}${hit}\n${res.url}`;
  }

  async function readDom() {
    const tabInput = ($('targetTab') as HTMLInputElement).value.trim();
    const meta = $('domMeta');
    const out = $('domOut');
    out.hidden = true;

    if (!tabInput) {
      meta.hidden = false;
      meta.className = 'meta bad';
      meta.textContent = '请填写 tabId（可先用「查 tabId」从 URL 转换）';
      return;
    }

    meta.hidden = false;
    meta.className = 'meta';
    meta.textContent = '读取中…';

    const request: any = {
      format: ($('domFormat') as HTMLSelectElement).value,
      selector: ($('domSelector') as HTMLInputElement).value.trim(),
      tabId: Number(tabInput)
    };

    const r = await call('getDom', request);
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = r.errorText;
      return;
    }
    const res = r.data;
    const truncated = res.truncated ? ' · 已截断' : '';
    meta.className = 'meta';
    meta.textContent = `tab #${res.tabId} · ${res.chars} 字符 · ${res.elapsedMs}ms${truncated}\n${res.url}`;
    out.hidden = false;
    out.textContent = res.content || '(空)';
  }

  async function getInteractives() {
    const tabInput = ($('targetTab') as HTMLInputElement).value.trim();
    const meta = $('interMeta');
    const out = $('interOut');
    out.hidden = true;

    if (!tabInput) {
      meta.hidden = false;
      meta.className = 'meta bad';
      meta.textContent = '请填写 tabId（可先用「查 tabId」从 URL 转换）';
      return;
    }

    meta.hidden = false;
    meta.className = 'meta';
    meta.textContent = '生成快照中…';

    const r = await call('getInteractives', {
      tabId: Number(tabInput),
      selector: ($('interSelector') as HTMLInputElement).value.trim()
    });
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = r.errorText;
      return;
    }
    const res = r.data;
    const truncated = res.truncated ? ' · 已截断（达到元素/字符上限）' : '';
    meta.className = 'meta';
    meta.textContent = `tab #${res.tabId} · ${res.count} 个可交互元素 · ${res.elapsedMs}ms${truncated}\n${res.url}`;
    out.hidden = false;
    out.textContent = res.text || '(无可交互元素)';
  }

  async function waitLoad(cmd) {
    const tabInput = ($('waitTab') as HTMLInputElement).value.trim();
    const meta = $('waitMeta');
    meta.hidden = false;

    if (!tabInput) {
      meta.className = 'meta bad';
      meta.textContent = '请填写 tabId（先用上面的 open 或「查 tabId」）';
      return;
    }

    const selector = ($('waitSelector') as HTMLInputElement).value.trim();
    meta.className = 'meta';
    meta.textContent = `等待中（${cmd}）…`;

    const r = await call(cmd, { tabId: Number(tabInput), selector });
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = `失败：${r.errorText}${r.timedOut ? '（超时）' : ''}`;
      return;
    }
    const res = r.data;
    const sel = res.selectorSkipped ? ' · selector=未设置'
      : ` · selector=${res.selectorMatched ? '命中' : '未命中'}`;
    meta.className = 'meta';
    meta.textContent = [
      `via=${res.via} · tab #${res.tabId} · ${res.elapsedMs}ms · status=${res.status}${sel}`,
      res.url
    ].join('\n');
  }

  async function scrollPage() {
    const tabInput = ($('scrollTab') as HTMLInputElement).value.trim();
    const meta = $('scrollMeta');
    meta.hidden = false;

    if (!tabInput) {
      meta.className = 'meta bad';
      meta.textContent = '请填写 tabId（先用上面的 open 或「查 tabId」）';
      return;
    }

    meta.className = 'meta';
    meta.textContent = '滚动中…';
    const request: any = {
      direction: ($('scrollDir') as HTMLSelectElement).value,
      pixels: ($('scrollPixels') as HTMLInputElement).value.trim(),
      selector: ($('scrollSelector') as HTMLInputElement).value.trim(),
      behavior: ($('scrollBehavior') as HTMLSelectElement).value,
      tabId: Number(tabInput)
    };

    const r = await call('scroll', request);
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = r.errorText;
      return;
    }
    const res = r.data;
    meta.className = 'meta';
    const sel = res.selector ? ` · selector=${res.selector}` : '';
    meta.textContent = [
      `tab #${res.tabId} · ${res.direction} · ${res.behavior}${sel} · ${res.elapsedMs}ms`,
      `scrollY ${res.before} → ${res.scrollY} / max ${res.maxScroll} · viewport ${res.viewportHeight} · doc ${res.docHeight}`
    ].join('\n');
  }

  async function action(cmd, request, label) {
    const meta = $('actResult');
    const out = $('actOut');
    const shot = $('actShotImg') as HTMLImageElement;
    out.hidden = true;
    shot.hidden = true;
    meta.hidden = false;
    meta.className = 'meta';
    meta.textContent = `${label}…`;

    const r = await call(cmd, request);
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = `${label}失败：${r.errorText}`;
      return;
    }
    const res = r.data;
    if (cmd === 'captureScreenshot') {
      meta.textContent = `tab #${res.tabId} · ${res.format} · ${res.chars} chars · ${res.elapsedMs}ms${res.activated ? ' · 已激活该标签' : ''}`;
      shot.src = res.dataUrl;
      shot.hidden = false;
      return;
    }
    if (cmd === 'getPageMeta') {
      out.hidden = false;
      out.textContent = JSON.stringify(res, null, 2);
      meta.textContent = `tab #${res.tabId} · ${res.document && res.document.title || ''} · ${res.elapsedMs}ms`;
      return;
    }
    if (cmd === 'executeScript') {
      out.hidden = false;
      out.textContent = res.value || '(空)';
      meta.textContent = `tab #${res.tabId} · world=${res.world} · ${res.elapsedMs}ms${res.truncated ? ' · 已截断' : ''}`;
      return;
    }
    if (cmd === 'fetchPage') {
      out.hidden = false;
      out.textContent = res.body || '(空响应体)';
      meta.textContent = `tab #${res.tabId} · ${res.status} ${res.statusText} · ${res.chars} chars · ${res.elapsedMs}ms${res.truncated ? ' · 已截断' : ''}\n${res.url}`;
      return;
    }
    meta.textContent = `tab #${res.tabId} · ${res.tag || ''} ${res.text || res.id || ''} · 命中 ${res.matched || 0} 个 · ${res.elapsedMs}ms`;
  }

  function actRequest() {
    const tabInput = ($('actTab') as HTMLInputElement).value.trim();
    return tabInput ? Number(tabInput) : 0;
  }

  /** 把任何发现类结果填进共享的 tabId 输入框。 */
  function fillTabId(tabId) {
    const id = String(tabId);
    for (const key of ['targetTab', 'waitTab', 'scrollTab', 'actTab', 'toolTab']) {
      const el = $(key) as HTMLInputElement | null;
      if (el) el.value = id;
    }
    lastTabId = Number(tabId) || 0;
  }

  async function listTabs() {
    const out = $('tabListOut');
    const meta = $('toolMeta');
    meta.hidden = false;
    meta.className = 'meta';
    meta.textContent = '查询中…';

    const r = await call('getTabList', {
      url: ($('tabFilter') as HTMLInputElement).value.trim()
    });
    if (!r.ok) {
      out.hidden = true;
      meta.className = 'meta bad';
      meta.textContent = r.errorText;
      return;
    }
    const res = r.data;
    out.hidden = false;
    out.replaceChildren();
    for (const t of (res.tabs || [])) {
      const row = document.createElement('button') as HTMLButtonElement;
      row.type = 'button';
      row.className = 'tab-row';
      row.title = `${t.title}\n${t.url}`;

      const tid = document.createElement('span');
      tid.className = 'tid';
      tid.textContent = `#${t.tabId}`;
      const url = document.createElement('span');
      url.className = 'turl';
      url.textContent = t.url || '(无 URL)';
      const flag = document.createElement('span');
      flag.className = 'tflag';
      flag.textContent = `${t.active ? '●活动' : ''}${t.windowId ? ` w${t.windowId}` : ''}`;

      row.append(tid, url, flag);
      row.addEventListener('click', () => {
        fillTabId(t.tabId);
        meta.className = 'meta';
        meta.textContent = `已选中 tab #${t.tabId}，已填入所有 tabId 输入框`;
      });
      out.append(row);
    }
    meta.className = 'meta';
    meta.textContent = `共 ${res.count} 个标签 · 点任意行填入 tabId`;
  }

  async function tabTool(cmd) {
    const tabInput = ($('toolTab') as HTMLInputElement).value.trim();
    const meta = $('toolMeta');
    meta.hidden = false;
    if (!tabInput) {
      meta.className = 'meta bad';
      meta.textContent = '请填写 tabId（点上方列表行自动填入）';
      return;
    }
    meta.className = 'meta';
    meta.textContent = `${cmd === 'activateTab' ? '激活中' : '关闭中'}…`;

    const r = await call(cmd, { tabId: Number(tabInput) });
    if (!r.ok) {
      meta.className = 'meta bad';
      meta.textContent = `失败：${r.errorText}`;
      return;
    }
    const res = r.data;
    if (cmd === 'closeTab') {
      if (Number(tabInput) === lastTabId) lastTabId = 0;
      meta.className = 'meta';
      meta.textContent = `已关闭 tab #${res.tabId}\n${res.url}`;
    } else {
      meta.className = 'meta';
      meta.textContent = `tab #${res.tabId} · activated=${res.activated}${res.focused !== undefined ? ` · focused=${res.focused}` : ''}${res.focusError ? ` · focusError=${res.focusError}` : ''}`;
    }
  }

  function actBind(id, cmd, label, build) {
    $(id).addEventListener('click', () => {
      const tabId = actRequest();
      if (!tabId) {
        const meta = $('actResult');
        meta.hidden = false;
        meta.className = 'meta bad';
        meta.textContent = '请填写 tabId（先用上面的 open 或「查 tabId」）';
        return;
      }
      void action(cmd, { tabId, ...build() }, label);
    });
  }

  $('go').addEventListener('click', () => { void go(); });
  $('lookupGo').addEventListener('click', () => { void lookupTabId(); });
  $('lookupUrl').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void lookupTabId(); }
  });
  $('domGo').addEventListener('click', () => { void readDom(); });
  $('interGo').addEventListener('click', () => { void getInteractives(); });
  $('interSelector').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void getInteractives(); }
  });
  $('waitByTabs').addEventListener('click', () => { void waitLoad('waitTabs'); });
  $('waitByNavigation').addEventListener('click', () => { void waitLoad('waitNavigation'); });
  $('waitByContent').addEventListener('click', () => { void waitLoad('waitContent'); });
  $('scrollGo').addEventListener('click', () => { void scrollPage(); });
  $('scrollSelector').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void scrollPage(); }
  });
  $('scrollPixels').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void scrollPage(); }
  });

  actBind('actMeta', 'getPageMeta', '读取元信息', () => ({}));
  actBind('actShot', 'captureScreenshot', '截图中', () => ({ format: 'png' }));
  actBind('actClick', 'clickElement', '点击中', () => ({
    ref: ($('actRef') as HTMLInputElement).value.trim(),
    selector: ($('actSelector') as HTMLInputElement).value.trim()
  }));
  actBind('actEval', 'executeScript', '执行中', () => ({
    code: ($('actCode') as HTMLTextAreaElement).value,
    world: ($('actWorld') as HTMLSelectElement).value
  }));
  actBind('actFetch', 'fetchPage', '请求中', () => ({
    url: ($('actUrl') as HTMLInputElement).value.trim(),
    method: ($('actMethod') as HTMLSelectElement).value
  }));
  $('tabListGo').addEventListener('click', () => { void listTabs(); });
  $('tabFilter').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void listTabs(); }
  });
  $('tabActivate').addEventListener('click', () => { void tabTool('activateTab'); });
  $('tabClose').addEventListener('click', () => { void tabTool('closeTab'); });

  $('waitSelector').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void waitLoad('waitTabs'); }
  });
  $('domSelector').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void readDom(); }
  });
  $('url').addEventListener('keydown', (e: any) => {
    if (e.key === 'Enter') { e.preventDefault(); void go(); }
  });
  $('back').addEventListener('click', () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html') });
  });

  $('url').focus();
}

boot();
