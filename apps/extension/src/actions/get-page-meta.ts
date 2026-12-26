/**
 * PageTap 页面元信息能力（SW 侧）。
 *
 * 只收 tabId。把 SW 已有的标签页事实与 ISOLATED action-runner 上报的
 * 文档事实合并。只读、无 eval，除一条普通 content-script 消息外
 * 不需要任何注入。
 * 成功返回 GetPageMetaData，失败抛 ServiceError 子类。
 */
function createGetPageMeta() {
  'use strict';

  const C = globalThis.PAGETAP_ACTION_COMMON;

  async function get(req) {
    const started = Date.now();
    const tabId = C.tabIdOf(req);
    const tab = await C.getPageTab(tabId);
    const doc = await C.sendToTab(tabId, 'getPageMeta', {});
    return {
      tabId,
      tab: {
        id: tab.id,
        windowId: tab.windowId,
        active: !!tab.active,
        status: tab.status || '',
        title: tab.title || '',
        faviconUrl: tab.favIconUrl || ''
      },
      document: doc,
      elapsedMs: Date.now() - started
    };
  }

  return Object.freeze({ get });
}

globalThis.PAGETAP_GET_PAGE_META = createGetPageMeta();
