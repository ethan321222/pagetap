/**
 * HTML 文本/资源提取小工具——纯字符串函数，零依赖。
 *
 * 通用语义（与业务无关）：
 *  - htmlToText：富文本 HTML → 可读纯文本（去标签、解实体、压空白）
 *  - extractImageUrls：富文本 HTML → 图片地址列表（补全协议、滤掉 data: 内嵌图）
 */

/** HTML → 纯文本：`<br>` 转空格、剥标签、解常用实体（含数字字符引用）、空白压成单空格 */
export function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCharCode(Number(d)))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * HTML → 图片地址列表（保持文档出现顺序）。
 * - `src="//host/..."` 补全为 `https:`；
 * - `data:` 内嵌图跳过（base64 不是可落盘的资源地址）。
 */
export function extractImageUrls(html: string): string[] {
  const out: string[] = [];
  const re = /<img[^>]+src="([^"]+)"/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const src = m[1];
    if (!src || src.startsWith('data:')) continue;
    out.push(src.startsWith('//') ? `https:${src}` : src);
  }
  return out;
}
