/**
 * PageTap 等待能力 #3 —— content script 路线。
 *
 * 独立方法：PAGETAP_WAIT_CONTENT.waitByContent({tabId, selector?})
 * 信号源：页面自身（document.readyState === 'complete' + window load），
 * 由 ISOLATED 的 load-probe 读取。不用 tabs API 状态轮询、不用 webNavigation。
 * 发送重试 3 次；load 超时 30s、selector 超时 15s 均为写死值。
 * 成功返回 WaitLoadData，失败抛 ServiceError 子类。
 */
function createWaitContent() {
  'use strict';

  const P = globalThis.PAGETAP;
  const E = P.ERRORS;
  const MSG_COMMAND = P.MSG_COMMAND;
  const RETRIES = 3;
  const RETRY_MS = 250;

  async function waitByContent(req) {
    const started = Date.now();
    const tabId = Number(req && req.tabId);
    if (!Number.isFinite(tabId) || tabId <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }

    const selector = req && req.selector ? String(req.selector) : '';
    const message = { type: MSG_COMMAND, cmd: 'waitLoad', request: { selector } };

    let probe: any;
    let lastError = '';
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        probe = P.unwrap(await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }));
        break;
      } catch (err) {
        if (err instanceof P.ServiceError) throw err;
        lastError = String((err && err.message) || err);
      }
    }
    if (!probe) {
      throw new E.probe_unreachable(
        `页面探针不可达（重试 ${RETRIES} 次）：${lastError}。扩展重载后必须刷新目标页`,
        { tabId, via: 'content' },
      );
    }
    if (!probe.loaded) {
      throw new E.timeout('页面 load 等待超时（30000ms）', { tabId, via: 'content' });
    }
    if (!probe.selectorMatched) {
      throw new E.selector_timeout(`selector 未在 15000ms 内出现：${selector}`, {
        tabId, via: 'content', details: { selector },
      });
    }

    return {
      via: 'content' as const,
      tabId,
      url: probe.url || '',
      status: probe.readyState || '',
      selector,
      selectorMatched: true,
      selectorSkipped: !!probe.selectorSkipped,
      elapsedMs: Date.now() - started,
      timedOut: false
    };
  }

  return Object.freeze({ RETRIES, waitByContent });
}

globalThis.PAGETAP_WAIT_CONTENT = createWaitContent();
