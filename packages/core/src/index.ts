/** @pagetap/core 统一出口：同构、零第三方依赖的通用工具。 */
export { dayName, timeStamp } from './datetime.js';
export { safeHost } from './url.js';
export { newId } from './id.js';
export { truncate } from './format.js';
export { getFlagValue, hasFlag } from './args.js';
export { htmlToText, extractImageUrls } from './html.js';
export { previewJson, deepFind, deepCollect } from './json.js';
export type { DeepSearchOptions } from './json.js';
export { parseHumanCount, keywordSnippet } from './text.js';
export { skewedRandom, withLongTail, randomBetween, resolveRange, resolveLength } from './random.js';
export type { Length, LengthRange, Range } from './random.js';
