/**
 * PageTap 点击能力（SW 侧）。
 *
 * 只收 tabId。委托给 ISOLATED 的 action-runner，对主 frame 里
 * CSS selector 匹配到的元素调用 `element.click()`。不 eval、不走
 * CDP、不派发合成鼠标事件、不导航、不写采集记录。
 * 成功返回 ClickElementData，失败抛 ServiceError 子类。
 */
function createClickElement() {
  'use strict';

  const C = globalThis.PAGETAP_ACTION_COMMON;
  const E = globalThis.PAGETAP.ERRORS;

  async function click(req) {
    const started = Date.now();
    const tabId = C.tabIdOf(req);
    await C.getPageTab(tabId);
    const res = await C.sendToTab(tabId, 'clickElement', {
      ref: req && req.ref,
      selector: req && req.selector ? String(req.selector) : '',
      index: req && req.index
    });
    return { ...res, tabId, elapsedMs: Date.now() - started };
  }

  return Object.freeze({ click });
}

globalThis.PAGETAP_CLICK_ELEMENT = createClickElement();
