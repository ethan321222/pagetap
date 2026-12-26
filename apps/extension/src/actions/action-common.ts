/**
 * PageTap 动作公共地基（只在 service worker）。
 *
 * 所有能力动作共享的 plumbing：tabId 守卫、page-tab 查找、带重试的
 * content-script 投递、MAIN world 注入、错误辅助函数。这里不放任何
 * capability 的实现逻辑 —— 每个能力是独立模块，各自拥有自己的
 * Request / Data 形状。失败一律抛 ServiceError 子类。
 */
function createActionCommon() {
  'use strict';

  const P = globalThis.PAGETAP;
  const E = P.ERRORS;
  const MSG_COMMAND = P.MSG_COMMAND;
  const RETRIES = 3;
  const RETRY_MS = 250;
  const UNINJECTABLE = /^(chrome-extension:|chrome:|edge-extension:|about:|moz-extension:)/i;

  function errText(err) {
    return String((err && err.message) || err);
  }

  /** 所有入参已由 validateCall 锁过类型，这里只做防穿透的 tabId 守卫。 */
  function tabIdOf(req) {
    const tabId = Number(req && req.tabId);
    if (!Number.isFinite(tabId) || tabId <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }
    return tabId;
  }

  async function getPageTab(tabId) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (err) {
      throw new E.no_tab(`tab #${tabId} 不存在`, { tabId, cause: err });
    }
    if (!tab) throw new E.no_tab(`tab #${tabId} 不存在`, { tabId });
    if (UNINJECTABLE.test(String(tab.url || ''))) {
      throw new E.no_tab(`tab #${tabId} 不是可注入的网页（扩展页 / chrome:// 不支持）`, { tabId });
    }
    return tab;
  }

  /** 向主 frame 里的 ISOLATED content script 发命令，解包统一 ServiceResult。 */
  async function sendToTab(tabId, cmd, request) {
    let res;
    let lastError = '';
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        res = await chrome.tabs.sendMessage(tabId, {
          type: MSG_COMMAND, cmd, request: request || {}
        }, { frameId: 0 });
        break;
      } catch (err) {
        lastError = errText(err);
      }
    }
    if (res === undefined) {
      throw new E.probe_unreachable(
        `页面脚本不可达（重试 ${RETRIES} 次）：${lastError}。扩展重载后必须刷新目标页`,
        { tabId, via: 'content' },
      );
    }
    return P.unwrap(res);
  }

  /**
   * 在页面 world 里跑一个自包含函数。`func` 绝不能闭包引用外层变量 ——
   * chrome.scripting 会序列化它。输入走 `args`。
   */
  async function inject(tabId, func, args, world) {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      world: world === 'MAIN' ? 'MAIN' : 'ISOLATED',
      func,
      args: args || []
    });
    // runner 是自包含注入函数（chrome.scripting 会序列化其源码），
    // 返回纯数据；异常由 executeScript 的 rejection 表达，不走 ServiceResult。
    const res: any = results && results[0] && results[0].result;
    if (!res) throw new E.no_response('注入脚本没有返回结果', { tabId });
    return res;
  }

  return Object.freeze({
    MSG_COMMAND, RETRIES, RETRY_MS, errText, tabIdOf, getPageTab, sendToTab, inject
  });
}

globalThis.PAGETAP_ACTION_COMMON = createActionCommon();
