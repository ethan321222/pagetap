/**
 * PageTap 等待能力 #2 —— webNavigation.onCompleted。
 *
 * 独立方法：PAGETAP_WAIT_NAV.waitByNavigation({tabId, selector?})
 * 信号：该 tab frame 0 的 chrome.webNavigation.onCompleted。
 * 若调用前导航已完成，用 tabs.get 做单向守卫防止永远等下去；
 * 不调用任何其他能力。需要 `webNavigation` 权限。30s 超时写死。
 * 成功返回 WaitLoadData，失败抛 ServiceError 子类。
 */
function createWaitNavigation() {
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

  function waitNavigation(tabId) {
    return new Promise<string>((resolve, reject) => {
      if (!chrome.webNavigation || !chrome.webNavigation.onCompleted) {
        reject(new E.unknown('webNavigation 权限未生效', { tabId }));
        return;
      }
      let done = false;
      let timer: any;
      const finish = (err, url) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        chrome.webNavigation.onCompleted.removeListener(onCompleted);
        if (err) reject(err);
        else resolve(url);
      };
      const onCompleted = (details) => {
        if (details.tabId !== tabId || details.frameId !== 0) return;
        if (isBlank(details.url)) return;
        finish(null, details.url);
      };
      void (async () => {
        try {
          const tab = await chrome.tabs.get(tabId);
          if (!tab) { finish(new E.no_tab(undefined, { tabId }), ''); return; }
          // about:blank 不算失败：open({url}) 可能先于 Chrome 提交导航就
          // 返回了。继续等 onCompleted；30s 定时器是唯一兜底。
          if (!isBlank(tab.url) && tab.status === 'complete') { finish(null, tab.url); return; }
          timer = setTimeout(
            () => finish(new E.timeout(`等待 webNavigation.onCompleted 超时（${TIMEOUT_MS}ms）`, { tabId, via: 'webNavigation' }), ''),
            TIMEOUT_MS,
          );
          chrome.webNavigation.onCompleted.addListener(onCompleted);
        } catch (err) {
          finish(kindFromTabsError(err, tabId), '');
        }
      })();
    });
  }

  async function waitByNavigation(req) {
    const started = Date.now();
    const tabId = Number(req && req.tabId);
    if (!Number.isFinite(tabId) || tabId <= 0) {
      throw new E.missing_tabid('缺少 tabId：请先用 getTabIdByUrl 获取');
    }

    const selector = req && req.selector ? String(req.selector) : '';
    const url = await waitNavigation(tabId);

    let probe: any;
    try {
      probe = P.unwrap(await chrome.tabs.sendMessage(tabId, {
        type: MSG_COMMAND, cmd: 'waitSelector', request: { selector }
      }, { frameId: 0 }));
    } catch (err) {
      if (err instanceof P.ServiceError) throw err;
      throw new E.probe_unreachable(
        `页面探针不可达：${String((err && err.message) || err)}。扩展重载后必须刷新目标页`,
        { tabId, via: 'webNavigation' },
      );
    }
    if (!probe.matched) {
      throw new E.selector_timeout(`selector 未在 ${SELECTOR_TIMEOUT_MS}ms 内出现：${selector}`, {
        tabId, via: 'webNavigation', details: { selector },
      });
    }

    return {
      via: 'webNavigation' as const,
      tabId,
      url,
      status: 'complete',
      selector,
      selectorMatched: true,
      selectorSkipped: !!probe.skipped,
      elapsedMs: Date.now() - started,
      timedOut: false
    };
  }

  return Object.freeze({ TIMEOUT_MS, SELECTOR_TIMEOUT_MS, waitByNavigation });
}

globalThis.PAGETAP_WAIT_NAV = createWaitNavigation();
