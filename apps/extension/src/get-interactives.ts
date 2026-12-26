/**
 * PageTap getInteractives 能力（service worker 侧）。
 *
 * 页面可交互元素的语义化过滤视图——浏览器 agent 面向模型的主要观察
 * 手段。既不是完整 DOM 转储，也不是采集记录。只收 tabId；持有 URL 的
 * 调用方必须先调 getTabIdByUrl。只处理主 frame（frameId 0）。
 *
 * 挂载为 `globalThis.PAGETAP_GET_INTERACTIVES`，由 SW 的 dispatchService
 * 调用；成功返回 GetInteractivesData，失败抛 ServiceError 子类。
 */
function createGetInteractives() {
  'use strict';

  const P = globalThis.PAGETAP;
  const E = P.ERRORS;
  const RETRIES = 3;
  const RETRY_MS = 250;
  // 硬上限——与 interactives-runner.ts 保持镜像，不是可请求的参数。
  const MAX_ELEMENTS = 300;
  const MAX_TEXT_CHARS = 20000;

  function isUninjectable(url) {
    return /^(chrome-extension:|chrome:|edge-extension:|about:|moz-extension:)/i.test(String(url || ''));
  }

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

  async function getInteractives(req): Promise<any> {
    const started = Date.now();
    const r = req || {};
    const tab = await resolveTab(r);
    const message = {
      type: P.MSG_COMMAND,
      cmd: 'getInteractives',
      request: { selector: r.selector ? String(r.selector) : '' }
    };

    let lastError = '';
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        const res = await chrome.tabs.sendMessage(tab.id, message, { frameId: 0 });
        const data: any = P.unwrap(res);
        return {
          tabId: tab.id,
          url: tab.url || '',
          frameId: 0,
          title: data.title || '',
          elements: data.elements || [],
          text: data.text || '',
          count: data.count || 0,
          truncated: !!data.truncated,
          elapsedMs: Date.now() - started
        };
      } catch (err) {
        if (err instanceof P.ServiceError) throw err;
        lastError = String((err && err.message) || err);
      }
    }

    throw new E.probe_unreachable(
      `读取语义快照失败（重试 ${RETRIES} 次）：${lastError}。目标页可能无 content script 或已失效。扩展重载后必须刷新目标页，旧页面里的 content script 不会自动更新。`,
      { tabId: tab.id, via: 'content' },
    );
  }

  return Object.freeze({ RETRIES, MAX_ELEMENTS, MAX_TEXT_CHARS, isUninjectable, resolveTab, getInteractives });
}

globalThis.PAGETAP_GET_INTERACTIVES = createGetInteractives();
