/**
 * PageTap get-dom 能力（service worker 侧）。
 *
 * 新能力 —— 独立于采集，与 open-page.ts 同层。
 * 只收 tabId —— 只有 URL 的调用方必须先调 getTabIdByUrl。
 * 向该 tab 里的 ISOLATED content script 索取 DOM 快照。
 * 无 eval、无 CDP、无网络重放、不发采集 record、不走 WebSocket。
 *
 * 以 `globalThis.PAGETAP_GET_DOM` 暴露，由 SW 的 dispatchService 调用；
 * 成功返回 GetDomData，失败抛 ServiceError 子类。
 */
function createGetDom() {
  'use strict';

  const P = globalThis.PAGETAP;
  const E = P.ERRORS;
  const RETRIES = 3;
  const RETRY_MS = 250;

  /** 扩展页和 chrome:// 没有 content script —— 绝不选中它们。 */
  function isUninjectable(url) {
    return /^(chrome-extension:|chrome:|edge-extension:|about:|moz-extension:)/i.test(String(url || ''));
  }

  /** 只收 tabId。URL 查找属于 PAGETAP_TAB_LOOKUP.getTabIdByUrl。 */
  async function resolveTab(req) {
    const wanted = Number(req && (req as any).tabId);
    if (!Number.isFinite(wanted) || wanted <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }
    let tab;
    try {
      tab = await chrome.tabs.get(wanted);
    } catch (err) {
      throw new E.no_tab(`tab #${wanted} 不存在`, { tabId: wanted, cause: err });
    }
    if (!tab || isUninjectable(tab.url)) {
      throw new E.no_tab(`tab #${wanted} 不是可读取的网页（扩展页 / chrome:// 没有 content script）`, { tabId: wanted });
    }
    return tab;
  }

  async function getDom(req): Promise<any> {
    const started = Date.now();
    const r = req || {};
    const tab = await resolveTab(r);
    const frameId = Number.isInteger(r.frameId) && r.frameId >= 0 ? r.frameId : 0;
    const message = {
      type: P.MSG_COMMAND,
      cmd: 'getDom',
      request: {
        format: r.format === 'text' ? 'text' : 'html',
        selector: r.selector ? String(r.selector) : ''
      }
    };

    let lastError = '';
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        const res = await chrome.tabs.sendMessage(tab.id, message, { frameId });
        const data: any = P.unwrap(res);
        return {
          tabId: tab.id,
          url: tab.url || '',
          frameId,
          title: data.title || '',
          content: data.content || '',
          chars: data.chars || 0,
          truncated: !!data.truncated,
          elapsedMs: Date.now() - started
        };
      } catch (err) {
        // 内容侧抛出的 ServiceError（如 selector 无匹配）是明确业务失败，立即上抛。
        if (err instanceof P.ServiceError) throw err;
        lastError = String((err && err.message) || err);
      }
    }

    throw new E.probe_unreachable(
      `读取 DOM 失败（重试 ${RETRIES} 次）：${lastError}。目标页可能无 content script 或 frameId=${frameId} 不存在。扩展重载后必须刷新目标页，旧页面里的 content script 不会自动更新。`,
      { tabId: tab.id, via: 'content' },
    );
  }

  return Object.freeze({ RETRIES, isUninjectable, resolveTab, getDom });
}

globalThis.PAGETAP_GET_DOM = createGetDom();
