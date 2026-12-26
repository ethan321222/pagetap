/**
 * 随机数与区间解析小工具——纯函数（只依赖 Math.random / 入参，无外部状态）。
 *
 * 三个原语覆盖拟人节奏的常见需求：偏斜分布、长尾偶发、均匀取值；
 * Range / Length 两族参数类型 + resolve* 把「固定值或 [min, max] 区间」解析成具体数，
 * Length 还支持 CSS 单位（px / vh）——滚动距离可以按视口高写（'130vh' = 1.3 屏）。
 */

/**
 * 偏斜随机：结果落在 [min, max]，但更靠近 min。
 * skew 越大越偏（1 = 均匀，2 = 明显偏向 min）。
 */
export function skewedRandom(min: number, max: number, skew = 1.8): number {
  const r = Math.pow(Math.random(), skew);
  return Math.round(min + (max - min) * r);
}

/**
 * 长尾取值：大概率原样返回 base，小概率（chance）返回 [longMin, longMax] 里
 * 明显更长的值——模拟真人偶尔走神/停更久。
 */
export function withLongTail(base: number, chance = 0.12, longMin = 6000, longMax = 18000): number {
  if (Math.random() < chance) return skewedRandom(longMin, longMax, 1.4);
  return base;
}

/** 均匀随机：[a, b] 区间里的随机数（a 可大于 b，如 randomBetween(-18, 18)） */
export function randomBetween(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

/** 长度值：数字 = px；字符串带 CSS 单位（目前支持 px / vh，vh = 视口高百分比） */
export type Length = number | `${number}px` | `${number}vh`;

/** 距离参数：给一个值 = 固定；给 [min, max] = 每次用时在区间里随机取一个 */
export type LengthRange = Length | [Length, Length];

/** 数值参数（ms、次数等）：给一个值 = 固定；给 [min, max] = 每次用时在区间里随机取一个 */
export type Range = number | [number, number];

/** 解析数值区间：固定数原样返回，区间随机取一个 */
export function resolveRange(range: Range): number {
  return Array.isArray(range) ? randomBetween(range[0], range[1]) : range;
}

/** 解析长度成 px：数字 = px，'vh' 按视口高换算；区间先各自换算再随机取一个 */
export function resolveLength(range: LengthRange, viewportHeight: number): number {
  const toPx = (v: Length): number => {
    if (typeof v === 'number') return v;
    const n = parseFloat(v);
    return v.endsWith('vh') ? (n * viewportHeight) / 100 : n;
  };
  return Array.isArray(range) ? randomBetween(toPx(range[0]), toPx(range[1])) : toPx(range);
}
