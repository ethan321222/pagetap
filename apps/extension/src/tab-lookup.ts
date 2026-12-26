/**
 * PageTap URL→tabId 解析能力（service worker 侧）。
 *
 * 全仓唯一一处把 URL 解析成 tabId 的地方。其余能力一律只收 tabId；
 * 持有 URL 的调用方必须先调这里。
 *
 * 挂载为 `globalThis.PAGETAP_TAB_LOOKUP`，由 SW 的 dispatchService 调用；
 * 成功返回 GetTabIdByUrlData，失败抛 ServiceError 子类。
 */
function createTabLookup() {
  'use strict';

  const E = globalThis.PAGETAP.ERRORS;

  /** 跨所有窗口做不区分大小写的 URL 子串搜索。命中多个时取第一个。 */
  async function getTabIdByUrl(req): Promise<any> {
    const needle = String((req && req.url) || '').trim().toLowerCase();
    if (!needle) throw new E.invalid_call('缺少 url');

    try {
      const tabs = await chrome.tabs.query({});
      const hits = tabs.filter((t) => t && t.url && t.url.toLowerCase().includes(needle));
      if (!hits.length) {
        throw new E.no_tab(`找不到 URL 包含 "${needle}" 的标签页`);
      }
      return {
        tabId: hits[0].id,
        url: hits[0].url,
        matchedTabs: hits.length
      };
    } catch (err) {
      if (err instanceof globalThis.PAGETAP.ServiceError) throw err;
      throw new E.unknown(String((err && err.message) || err), { cause: err });
    }
  }

  return Object.freeze({ getTabIdByUrl });
}

globalThis.PAGETAP_TAB_LOOKUP = createTabLookup();
