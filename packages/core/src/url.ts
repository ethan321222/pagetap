/** URL 相关的纯工具。 */

/** 从 URL 取可用于目录名的 hostname；非法 URL 一律落 'unknown'。 */
export function safeHost(url: unknown): string {
  try {
    const h = new URL(String(url)).hostname || 'unknown';
    return (h.replace(/[^a-zA-Z0-9.-]/g, '_').replace(/\.\.+/g, '.').slice(0, 120) || 'unknown');
  } catch (_) {
    return 'unknown';
  }
}
