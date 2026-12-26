/**
 * PageTap 激活标签页能力（service worker 侧）。
 *
 * 激活已有标签页并聚焦其窗口。只收 tabId、不做 URL 匹配——
 * 持有 URL 的调用方先用 getTabIdByUrl 解析。
 * 挂载为 `globalThis.PAGETAP_ACTIVATE_TAB`，由 SW 的 dispatchService 调用；
 * 成功返回 ActivateTabData，失败抛 ServiceError 子类。
 */
function createActivateTab() {
  'use strict';

  const E = globalThis.PAGETAP.ERRORS;

  async function activateTab(req) {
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

    const updated = await chrome.tabs.update(tabId, { active: true });
    // 聚焦窗口让激活在标签页位于后台窗口时也可见。这一步失败不影响
    // 标签页激活本身，所以单独回报 focusError 而不是抛错。
    let focused = false;
    let focusError = '';
    if (Number.isFinite(tab.windowId)) {
      try {
        await chrome.windows.update(tab.windowId, { focused: true });
        focused = true;
      } catch (err) {
        focusError = String((err && err.message) || err);
      }
    }

    return {
      tabId,
      windowId: updated && updated.windowId != null ? updated.windowId : tab.windowId,
      url: (updated && updated.url) || tab.url || '',
      activated: !!(updated && updated.active),
      focused,
      ...(focusError ? { focusError } : {})
    };
  }

  return Object.freeze({ activateTab });
}

globalThis.PAGETAP_ACTIVATE_TAB = createActivateTab();
