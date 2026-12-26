/**
 * PageTap 等待能力 #1 —— SW tabs API。
 *
 * 独立方法：PAGETAP_WAIT_TABS.waitByTabs({tabId, selector?})
 * 信号：chrome.tabs.onUpdated status === 'complete'（或本来就是 complete
 * 的 tab）。只收 tabId。30s 超时写死，不可配置。
 * 成功返回 WaitLoadData，失败抛 ServiceError 子类（id 由 Error.name 判别）。
 */
function createWaitTabs() {
  'use strict';

  const P = globalThis.PAGETAP;
  const E = P.ERRORS;
  const MSG_COMMAND = P.MSG_COMMAND;
  const TIMEOUT_MS = 30000;
  const SELECTOR_TIMEOUT_MS = 15000;

  function isBlank(url) {
    return !url || /^about:blank/i.test(String(url));
  }

  function kindFromTabsError(err, tabId) {
    if (/no tab with id/i.test(String((err && err.message) || err))) {
      return new E.no_tab(undefined, { tabId, cause: err });
    }
    return new E.unknown(String((err && err.message) || err), { tabId, cause: err });
  }

  function waitStatus(tabId) {
    return new Promise((resolve, reject) => {
      let done = false;
      let timer: any;
      const finish = (err, tab) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(onUpdated);
        if (err) reject(err);
        else resolve(tab);
      };
      const onUpdated = (id, changeInfo, tab) => {
        if (id !== tabId) return;
        if (tab && tab.status === 'complete' && !isBlank(tab.url)) finish(null, tab);
      };
      void (async () => {
        try {
          const tab = await chrome.tabs.get(tabId);
          if (!tab) { finish(new E.no_tab(undefined, { tabId }), null); return; }
          // about:blank 不算失败：open({url}) 可能先于 Chrome 提交导航就
          // 返回了。继续等 onUpdated（它本来就过滤空白 URL）；
          // 30s 定时器是唯一兜底。
          if (!isBlank(tab.url) && tab.status === 'complete') { finish(null, tab); return; }
          timer = setTimeout(
            () => finish(new E.timeout(`等待 tabs status=complete 超时（${TIMEOUT_MS}ms）`, { tabId, via: 'tabs' }), null),
            TIMEOUT_MS,
          );
          chrome.tabs.onUpdated.addListener(onUpdated);
        } catch (err) {
          finish(kindFromTabsError(err, tabId), null);
        }
      })();
    });
  }

  async function waitByTabs(req) {
    const started = Date.now();
    const tabId = Number(req && req.tabId);
    if (!Number.isFinite(tabId) || tabId <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }

    const selector = req && req.selector ? String(req.selector) : '';
    const tab: any = await waitStatus(tabId);

    let probe: any;
    try {
      probe = P.unwrap(await chrome.tabs.sendMessage(tabId, {
        type: MSG_COMMAND, cmd: 'waitSelector', request: { selector }
      }, { frameId: 0 }));
    } catch (err) {
      if (err instanceof P.ServiceError) throw err;
      throw new E.probe_unreachable(
        `页面探针不可达：${String((err && err.message) || err)}。扩展重载后必须刷新目标页`,
        { tabId, via: 'tabs' },
      );
    }
    if (!probe.matched) {
      throw new E.selector_timeout(`selector 未在 ${SELECTOR_TIMEOUT_MS}ms 内出现：${selector}`, {
        tabId, via: 'tabs', details: { selector },
      });
    }

    return {
      via: 'tabs' as const,
      tabId,
      url: tab.url || '',
      status: tab.status,
      selector,
      selectorMatched: true,
      selectorSkipped: !!probe.skipped,
      elapsedMs: Date.now() - started,
      timedOut: false
    };
  }

  return Object.freeze({ TIMEOUT_MS, SELECTOR_TIMEOUT_MS, waitByTabs });
}

globalThis.PAGETAP_WAIT_TABS = createWaitTabs();
