/**
 * PageTap 截图能力（仅 SW——不涉及 content script）。
 *
 * 只收 tabId。`chrome.tabs.captureVisibleTab` 只能截取窗口内的
 * 活动标签页，所以目标不活跃时会先激活它（这是唯一刻意的副作用）。
 * 不走 CDP、不用 debugger，纯浏览器 API。
 * 成功返回 CaptureScreenshotData，失败抛 ServiceError 子类。
 */
function createCaptureScreenshot() {
  'use strict';

  const C = globalThis.PAGETAP_ACTION_COMMON;
  const E = globalThis.PAGETAP.ERRORS;

  async function capture(req) {
    const started = Date.now();
    const tabId = C.tabIdOf(req);
    const tab = await C.getPageTab(tabId);

    let activated = false;
    try {
      if (!tab.active) {
        await chrome.tabs.update(tabId, { active: true });
        // 给窗口一帧时间切换可见标签页，再执行截图。
        await new Promise((resolve) => setTimeout(resolve, 150));
        activated = true;
      }
      const format: 'png' | 'jpeg' = req && req.format === 'jpeg' ? 'jpeg' : 'png';
      const opts: any = { format };
      if (format === 'jpeg') {
        opts.quality = Math.min(100, Math.max(1, Number(req.quality) || 80));
      }
      const dataUrl: string = await chrome.tabs.captureVisibleTab(tab.windowId, opts);
      return {
        tabId,
        windowId: tab.windowId,
        format,
        activated,
        dataUrl,
        chars: dataUrl ? dataUrl.length : 0,
        elapsedMs: Date.now() - started
      };
    } catch (err) {
      throw new E.unknown(`截图失败：${C.errText(err)}`, { tabId, cause: err });
    }
  }

  return Object.freeze({ capture });
}

globalThis.PAGETAP_CAPTURE_SCREENSHOT = createCaptureScreenshot();
