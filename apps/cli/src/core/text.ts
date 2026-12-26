/**
 * 终端文本度量 —— 等宽终端里的对齐与截断。
 *
 * 纯函数、零依赖；渲染与帮助排版共用同一份宽度规则，
 * 业务层不感知（中文按 2 列宽处理）。
 */

/** 终端显示宽度：CJK 及全角字符近似占 2 列，其余 1 列。 */
export function displayWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    width += cp > 0x2e7f ? 2 : 1;
  }
  return width;
}

/** 按显示宽度右侧补空格。 */
export function padDisplay(text: string, width: number): string {
  return text + ' '.repeat(Math.max(0, width - displayWidth(text)));
}

/** 按显示宽度截断，超长时以省略号结尾。 */
export function clip(text: string, maxWidth: number): string {
  if (displayWidth(text) <= maxWidth) return text;
  if (maxWidth <= 1) return '…';
  let out = '';
  let width = 0;
  for (const ch of text) {
    const w = displayWidth(ch);
    if (width + w > maxWidth - 1) break;
    out += ch;
    width += w;
  }
  return out + '…';
}

/** 编辑距离（Levenshtein，插入 / 删除 / 替换各算 1）。 */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    prev = curr;
  }
  return prev[b.length]!;
}

/**
 * 在候选名里找最像的一个，用于「是不是打错了」的提示。
 * 拿不准就返回 undefined（宁可不猜，也不要乱猜）。
 */
export function suggestName(
  input: string,
  candidates: readonly string[],
  maxDistance = 2,
): string | undefined {
  const needle = input.toLowerCase();
  let best: string | undefined;
  let bestDistance = maxDistance + 1;
  for (const candidate of candidates) {
    const distance = editDistance(needle, candidate.toLowerCase());
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return bestDistance <= maxDistance ? best : undefined;
}
