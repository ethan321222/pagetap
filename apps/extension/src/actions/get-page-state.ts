/**
 * PageTap 页面运行时状态能力（SW 侧）。
 *
 * 只收 tabId。报告 ISOLATED content script 观察到的页面实时运行状态 ——
 * 可见性、焦点、加载状态、滚动位置。只读、无 eval、与站点无关：
 * 不同于 getPageMeta（文档元数据），它回答的是"页面此刻是否处于调用方
 * 想交互的状态"，而不是"页面自述是什么"。
 * 成功返回 GetPageStateData，失败抛 ServiceError 子类。
 */
function createGetPageState() {
  'use strict';

  const C = globalThis.PAGETAP_ACTION_COMMON;

  async function get(req) {
    const started = Date.now();
    const tabId = C.tabIdOf(req);
    const tab = await C.getPageTab(tabId);

    // 窗口级焦点：把"活窗口里的隐藏 tab"（activateTab 能救回来）与
    // "窗口本身未聚焦/最小化"（activateTab 回报 activated:true 但
    // visibilityState 仍是 hidden）区分开。
    let windowFocused = false;
    try {
      const win = await chrome.windows.get(tab.windowId);
      windowFocused = win && win.focused === true;
    } catch {
      // 窗口中途消失：保持 false，tab 探测已经成功过了
    }

    const state = await C.sendToTab(tabId, 'getPageState', {});
    return {
      tabId,
      state: {
        url: state.url || '',
        title: state.title || '',
        readyState: state.readyState || '',
        visibilityState: state.visibilityState || '',
        hidden: state.hidden === true,
        hasFocus: state.hasFocus === true,
        windowFocused,
        scrollY: typeof state.scrollY === 'number' ? state.scrollY : 0,
        docHeight: typeof state.docHeight === 'number' ? state.docHeight : 0,
        viewportHeight: typeof state.viewportHeight === 'number' ? state.viewportHeight : 0,
        maxScroll: typeof state.maxScroll === 'number' ? state.maxScroll : 0
      },
      elapsedMs: Date.now() - started
    };
  }

  return Object.freeze({ get });
}

globalThis.PAGETAP_GET_PAGE_STATE = createGetPageState();
