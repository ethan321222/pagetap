/** 展示与日志用的纯格式化工具。 */

/** 截断过长的字符串（常用于 URL / 诊断日志），超长部分以 '...' 结尾。 */
export function truncate(value: unknown, max = 110): string {
  const s = String(value ?? '');
  const n = max || 110;
  return s.length > n ? `${s.slice(0, n)}...` : s;
}
