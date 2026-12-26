/**
 * PageTap 滚动页面能力（service worker 侧）。
 *
 * 动作能力，与采集独立、和 open-page 同层。
 * 只收 tabId——持有 URL 的调用方必须先调 getTabIdByUrl。
 * 由 ISOLATED content script 执行实际的滚动位置移动。
 * 不改 DOM、不派发合成事件、不 eval、不走 CDP、不写采集记录。
 *
 * 挂载为 `globalThis.PAGETAP_SCROLL_PAGE`，由 SW 的 dispatchService 调用；
 * 成功返回 ScrollPageData，失败抛 ServiceError 子类。
 */
function createScrollPage() {
  'use strict';

  const P = globalThis.PAGETAP;
  const E = P.ERRORS;
  const MSG_COMMAND = P.MSG_COMMAND;
  const RETRIES = 3;
  const RETRY_MS = 250;
  const DIRECTIONS = ['top', 'bottom', 'down', 'up'];

  async function scrollPage(req) {
    const started = Date.now();
    const tabId = Number(req && req.tabId);
    if (!Number.isFinite(tabId) || tabId <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }

    const direction = DIRECTIONS.includes(req && req.direction) ? req.direction : 'down';
    const message = {
      type: MSG_COMMAND,
      cmd: 'scroll',
      request: {
        direction,
        pixels: req && req.pixels,
        selector: req && req.selector ? String(req.selector) : '',
        behavior: req && req.behavior === 'smooth' ? 'smooth' : 'auto'
      }
    };

    let res: any;
    let lastError = '';
    for (let attempt = 0; attempt < RETRIES; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
      try {
        res = P.unwrap(await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }));
        break;
      } catch (err) {
        if (err instanceof P.ServiceError) throw err;
        lastError = String((err && err.message) || err);
      }
    }

    if (!res) {
      throw new E.probe_unreachable(
        `滚动失败（重试 ${RETRIES} 次）：${lastError}。扩展重载后必须刷新目标页，旧页面里的 content script 不会自动更新。`,
        { tabId, via: 'content' },
      );
    }

    return {
      tabId,
      direction: res.direction,
      selector: res.selector || '',
      behavior: res.behavior,
      pixels: res.pixels || 0,
      before: res.before,
      scrollY: res.scrollY,
      maxScroll: res.maxScroll,
      viewportHeight: res.viewportHeight,
      docHeight: res.docHeight,
      elapsedMs: Date.now() - started
    };
  }

  return Object.freeze({ DIRECTIONS, RETRIES, scrollPage });
}

globalThis.PAGETAP_SCROLL_PAGE = createScrollPage();
