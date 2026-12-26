/**
 * PageTap execute-script 能力（SW 侧）。
 *
 * 只收 tabId。经 chrome.scripting.executeScript 把调用方给的 JavaScript
 * 注入主 frame（world 默认 MAIN），返回可 JSON 序列化的结果。这是显式
 * 动作 —— 与被动采集 hook 不同，它不发 record，也不受"不重发"约束。
 *
 * 注意：CSP 严格的页面可能在 MAIN world 拦 eval/Function；
 * 调用方可改传 world:'ISOLATED' 兜底，那里看不到页面 JS。
 * 成功返回 ExecuteScriptData，失败抛 ServiceError 子类。
 */
function createExecuteScript() {
  'use strict';

  const C = globalThis.PAGETAP_ACTION_COMMON;
  const E = globalThis.PAGETAP.ERRORS;
  const MAX_RESULT_CHARS = 1000000;

  /**
   * 自包含：chrome.scripting 会序列化本函数源码，所以绝不能闭包引用
   * 外层变量。所有输入都经 `args` 传入。
   */
  async function runner(payload) {
    // 间接 eval：在目标 world 的全局作用域执行。
    const value = await (0, eval)(payload.code);
    let out = value;
    if (value === undefined) out = null;
    else if (typeof value !== 'string') {
      try { out = JSON.stringify(value); } catch (_) { out = String(value); }
    }
    let text = out === null || out === undefined ? '' : String(out);
    const truncated = text.length > payload.cap;
    if (truncated) text = text.slice(0, payload.cap);
    return { value: text, truncated };
  }

  async function execute(req) {
    const started = Date.now();
    const tabId = C.tabIdOf(req);
    const code = req && req.code ? String(req.code) : '';
    if (!code) throw new E.invalid_call('缺少 code');
    // world 已由 validateCall 锁成 MAIN / ISOLATED；这里仍做大小写归一。
    const world: 'MAIN' | 'ISOLATED' = String(req.world || 'MAIN').toUpperCase() === 'ISOLATED'
      ? 'ISOLATED' : 'MAIN';

    await C.getPageTab(tabId);
    const res = await C.inject(tabId, runner, [{ code, cap: MAX_RESULT_CHARS }], world);
    return {
      tabId,
      world,
      value: res.value || '',
      truncated: !!res.truncated,
      elapsedMs: Date.now() - started
    };
  }

  return Object.freeze({ MAX_RESULT_CHARS, execute });
}

globalThis.PAGETAP_EXECUTE_SCRIPT = createExecuteScript();
