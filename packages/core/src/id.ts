/** 跨 realm / 跨运行时通用的唯一 ID 生成。 */

/** 优先使用 crypto.randomUUID；非安全上下文降级为时间戳 + 随机数。 */
export function newId(prefix = ''): string {
  try {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') {
      return prefix + c.randomUUID();
    }
  } catch (_) { /* 非安全上下文没有 randomUUID */ }
  return prefix + `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
