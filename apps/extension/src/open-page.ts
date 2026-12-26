/**
 * PageTap open-page 能力。
 *
 * 新能力 —— 刻意独立于被动网络采集流水线。它经 chrome.* API 在真实的
 * 浏览器 tab/window 里打开 URL。绝不重发请求、绝不碰 fetch/XHR hook、
 * 绝不使用 debugger / CDP。
 *
 * 经 `importScripts('protocol.js', 'open-page.js')` 装进 service worker，
 * 所有调用方（本地动作测试台、HTTP /call、WS call）都走同一份实现。
 * 成功只返回 OpenPageData，失败抛 ServiceError 子类；统一信封由
 * service-worker.ts 的 dispatchService 构造。
 */
function createOpenPage() {
  'use strict';

  const E = globalThis.PAGETAP.ERRORS;

  const MODES = Object.freeze({
    TAB: 'tab',
    BACKGROUND: 'background',
    WINDOW: 'window',
    REUSE: 'reuse'
  });

  const ALLOWED_SCHEMES = Object.freeze(['http:', 'https:']);

  /**
   * 既接受裸 host 也接受完整 URL。拒绝 javascript:、data:、file:、
   * chrome:// 等 —— 扩展绝不能成为通用协议启动器。返回规范 href。
   */
  function normalizeUrl(raw) {
    let s = String(raw ?? '').trim();
    if (!s) throw new E.invalid_call('URL 为空');
    if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = `https://${s}`;
    const u = new URL(s);
    if (!ALLOWED_SCHEMES.includes(u.protocol)) {
      throw new E.invalid_call(`不支持的协议: ${u.protocol}`);
    }
    return u.href;
  }

  function modeOf(raw): any {
    const m = String(raw ?? MODES.TAB).toLowerCase();
    if (!(Object.values(MODES) as string[]).includes(m)) {
      throw new E.invalid_call(`未知打开方式: ${m}`);
    }
    return m;
  }

  async function openPage(req): Promise<any> {
    const r = req || {};
    const mode = modeOf(r.mode);
    const url = normalizeUrl(r.url);

    try {
      if (mode === MODES.WINDOW) {
        const win = await chrome.windows.create({ url, focused: r.active !== false });
        const tab = win && win.tabs && win.tabs[0];
        return { url, mode, tabId: tab && tab.id, windowId: win && win.id };
      }

      if (mode === MODES.REUSE) {
        const wanted = Number(r.tabId);
        const tab = (Number.isFinite(wanted) && wanted > 0)
          ? await chrome.tabs.get(wanted)
          : (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
        if (!tab || !tab.id) throw new E.no_tab('找不到可复用的标签页');
        const updated = await chrome.tabs.update(tab.id, { url, active: r.active !== false });
        return {
          url, mode,
          tabId: (updated && updated.id) || tab.id,
          windowId: (updated && updated.windowId) || tab.windowId
        };
      }

      const tab = await chrome.tabs.create({
        url,
        active: mode === MODES.BACKGROUND ? false : r.active !== false,
        index: Number.isInteger(r.index) ? r.index : undefined
      });
      return { url, mode, tabId: tab && tab.id, windowId: tab && tab.windowId };
    } catch (err) {
      if (err instanceof globalThis.PAGETAP.ServiceError) throw err;
      throw new E.unknown(`打开页面失败：${String((err && err.message) || err)}`, { cause: err });
    }
  }

  return Object.freeze({ MODES, normalizeUrl, modeOf, openPage });
}

globalThis.PAGETAP_OPEN_PAGE = createOpenPage();
