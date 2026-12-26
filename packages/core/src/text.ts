/**
 * 纯文本处理小工具——零依赖，与 HTML 无关（见 html.ts）。
 *
 * 注：这里不含 `truncate`——它已在 format.ts 里（展示语义：加 '...'、默认 110）。
 * 本文件只放两个「数字/关键词」向的解析函数，与原 browser-pool 的 text.ts 里
 * 数据库截断版 truncate（null 透传、不加省略号）是两回事，勿混。
 */

/**
 * 人读计数解析：从 "赞同 1.2K" / "1,234" / "3万" 这类文案里取第一个数字，
 * 带 K/万 后缀的换算成整数；解析不到返回 0。
 */
export function parseHumanCount(text: string): number {
  const m = /(\d+(?:\.\d+)?)\s*([kK万])?/.exec(text);
  if (!m || !m[1]) return 0;
  const n = Number(m[1]);
  return m[2] ? Math.round(n * (m[2].toLowerCase() === 'k' ? 1000 : 10000)) : n;
}

/**
 * 关键词摘要：优先围绕 query 中最长的命中词截取 width 字符的片段（命中的词完整保留），
 * 两端加省略号；一个词都没命中则截头部。
 */
export function keywordSnippet(text: string, query: string, width = 90): string {
  const plain = (text || '').replace(/\s+/g, ' ').trim();
  if (!plain) return '';
  const terms = query
    .split(/[\s,，、]+/)
    .filter((t) => t.length >= 1)
    .sort((a, b) => b.length - a.length);
  for (const t of terms) {
    const at = plain.indexOf(t);
    if (at >= 0) {
      const start = Math.max(0, at - Math.floor(width / 3));
      const end = Math.min(plain.length, at + t.length + width);
      return `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`;
    }
  }
  return plain.length > width ? `${plain.slice(0, width)}…` : plain;
}
