/**
 * PageTap 标签页枚举能力（service worker 侧）。
 *
 * 跨所有窗口列出标签页，只回元数据、不碰页面内容。
 * 属于发现类工具（与 getTabIdByUrl 同类），所以不收 tabId。
 * 挂载为 `globalThis.PAGETAP_TAB_LIST`，由 SW 的 dispatchService 调用；
 * 成功返回 GetTabListData，失败抛 ServiceError 子类。
 */
function createTabList() {
  'use strict';

  const E = globalThis.PAGETAP.ERRORS;

  /** 把 chrome.tabs.Tab 裁剪成稳定、可序列化的元数据。 */
  function slim(tab) {
    return {
      tabId: tab.id,
      url: tab.url || '',
      title: tab.title || '',
      active: !!tab.active,
      windowId: tab.windowId,
      status: tab.status || ''
    };
  }

  /** 列出标签页，可用 URL 子串（不区分大小写）或 windowId 过滤。 */
  async function listTabs(req) {
    const r = req || {};
    const needle = String(r.url || '').trim().toLowerCase();
    const windowId = Number(r.windowId);
    const query: any = Number.isFinite(windowId) && windowId > 0 ? { windowId } : {};

    try {
      const tabs = await chrome.tabs.query(query);
      const rows = tabs
        .filter((t) => t && Number.isFinite(t.id))
        .filter((t) => !needle || String(t.url || '').toLowerCase().includes(needle))
        .map(slim)
        .sort((a, b) => (a.windowId - b.windowId) || (a.tabId - b.tabId));
      return { tabs: rows, count: rows.length };
    } catch (err) {
      throw new E.unknown(String((err && err.message) || err), { cause: err });
    }
  }

  return Object.freeze({ listTabs });
}

globalThis.PAGETAP_TAB_LIST = createTabList();
