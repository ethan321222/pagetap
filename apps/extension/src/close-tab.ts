/**
 * PageTap 关闭标签页能力（service worker 侧）。
 *
 * 只按 tabId 关闭已有标签页。内部页（chrome:// 与
 * chrome-extension://）一律拒绝，防止调用方误关动作测试台
 * 或扩展自身的视图。
 * 挂载为 `globalThis.PAGETAP_CLOSE_TAB`，由 SW 的 dispatchService 调用；
 * 成功返回 CloseTabData，失败抛 ServiceError 子类。
 */
function createCloseTab() {
  'use strict';

  const E = globalThis.PAGETAP.ERRORS;
  const INTERNAL = /^(chrome-extension:|chrome:|edge-extension:|about:|moz-extension:)/i;

  async function closeTab(req) {
    const tabId = Number(req && req.tabId);
    if (!Number.isFinite(tabId) || tabId <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }

    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (err) {
      throw new E.no_tab(`tab #${tabId} 不存在`, { tabId, cause: err });
    }
    if (!tab) throw new E.no_tab(`tab #${tabId} 不存在`, { tabId });

    const url = tab.url || '';
    if (INTERNAL.test(url)) {
      throw new E.command_not_allowed('拒绝关闭扩展内部页 / chrome:// 页面', { tabId });
    }

    await chrome.tabs.remove(tabId);
    return { tabId, url, closed: true };
  }

  return Object.freeze({ closeTab });
}

globalThis.PAGETAP_CLOSE_TAB = createCloseTab();
