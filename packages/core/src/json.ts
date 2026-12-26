/**
 * JSON 纯函数：深搜（找节点 / 收集节点）与预览截断。
 * 纯函数——同样的输入永远得到同样的输出，无副作用。
 */

/** 深搜选项。 */
export interface DeepSearchOptions {
  /** 最大递归深度（默认 12；容器与子节点各占一层） */
  maxDepth?: number;
  /** 最多命中条数（`deepCollect` 用；默认不限） */
  maxHits?: number;
}

const DEFAULT_MAX_DEPTH = 12;

/**
 * 深度优先遍历对象节点（数组只是容器，谓词只对普通对象生效）。
 * 返回 true 表示提前停止。
 */
function traverse(
  node: unknown,
  depth: number,
  maxDepth: number,
  onObject: (value: Record<string, unknown>) => boolean,
): boolean {
  if (depth > maxDepth) return false;
  if (Array.isArray(node)) {
    for (const item of node) {
      if (traverse(item, depth + 1, maxDepth, onObject)) return true;
    }
    return false;
  }
  if (node === null || typeof node !== 'object') return false;
  if (onObject(node as Record<string, unknown>)) return true;
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (traverse(value, depth + 1, maxDepth, onObject)) return true;
  }
  return false;
}

/**
 * 深度优先找第一个满足谓词的对象，找不到返回 null。
 *
 *   deepFind(json, (o) => String(o.id) === qid && typeof o.title === 'string')
 */
export function deepFind<T = unknown>(
  node: unknown,
  predicate: (value: Record<string, unknown>) => boolean,
  options?: DeepSearchOptions,
): T | null {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  let found: T | null = null;
  traverse(node, 0, maxDepth, (value) => {
    if (!predicate(value)) return false;
    found = value as T;
    return true;
  });
  return found;
}

/**
 * 深度优先收集所有满足谓词的对象，按 DFS 顺序返回新数组；达到 `maxHits` 后停止。
 *
 *   const hits = deepCollect<ApiQuestion>(json, (o) => typeof o.title === 'string', { maxHits: 500 });
 */
export function deepCollect<T = unknown>(
  node: unknown,
  predicate: (value: Record<string, unknown>) => boolean,
  options?: DeepSearchOptions,
): T[] {
  const maxDepth = options?.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxHits = options?.maxHits ?? Number.POSITIVE_INFINITY;
  const out: T[] = [];
  if (maxHits <= 0) return out;
  traverse(node, 0, maxDepth, (value) => {
    if (!predicate(value)) return false;
    out.push(value as T);
    return out.length >= maxHits;
  });
  return out;
}

/** 字符串超过这个长度截断并标注原长 */
const MAX_STRING = 220;
/** 超过这个深度不再展开 */
const MAX_DEPTH = 3;
/** 数组最多展示前几项 */
const MAX_ARRAY_ITEMS = 2;

/**
 * 把任意值裁成适合打印的预览：
 *   - 长字符串 → 截断并标注原长：`'aaa…(1024)'`
 *   - 数组     → 只留前 2 项，超深显示 `[Array(n)]`
 *   - 对象     → 逐字段递归裁剪，超深显示 `{…}`
 *
 *   previewJson({ text: 'x'.repeat(500) })  // { text: 'xxx…(500)' }
 */
export function previewJson(value: unknown): unknown {
  return preview(value, 0);
}

function preview(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return v.length > MAX_STRING ? `${v.slice(0, MAX_STRING)}…(${v.length})` : v;
  if (Array.isArray(v)) {
    if (depth > MAX_DEPTH) return `[Array(${v.length})]`;
    return v.slice(0, MAX_ARRAY_ITEMS).map((x) => preview(x, depth + 1));
  }
  if (v && typeof v === 'object') {
    if (depth > MAX_DEPTH) return '{…}';
    const o: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) o[k] = preview(val, depth + 1);
    return o;
  }
  return v;
}
