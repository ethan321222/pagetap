/**
 * HTTP 交换 → 原始消息文本渲染。
 *
 * 纯函数、零 I/O、不依赖任何平台 API；输入是通用的 `HttpExchange`，
 * 不认识 PageTap 的线协议类型。落盘内容是原始消息，不做重新序列化，
 * 唯一改动是按规则剔除凭据 header。
 */

export interface HttpExchange {
  method?: string;
  url: string;
  status?: number | string | null;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  bodyText?: string;
}

export interface FormatOptions {
  /** 替换默认 header 说明；调用方可补充自身环境特有的注记（可含多行） */
  headerNote?: string;
}

/** 绝不能写进消息文件的请求 header 名；匹配不区分大小写。 */
export const IGNORED_REQUEST_HEADERS: string[] = [
  'cookie',
  'authorization',
  'proxy-authorization',
  'x-api-key',
];

/** 绝不能写进消息文件的响应 header 名；匹配不区分大小写。 */
export const IGNORED_RESPONSE_HEADERS: string[] = [
  'set-cookie',
];

function isIgnoredHeader(name: string, list: string[]): boolean {
  const lower = name.toLowerCase();
  return list.some((h) => h.toLowerCase() === lower);
}

/** 返回去掉凭据 header 后的新 header 集合；不修改入参。 */
export function filterHeaders(bag: Record<string, string>, ignore: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(bag)) {
    if (isIgnoredHeader(k, ignore)) continue;
    out[k] = String(bag[k]);
  }
  return out;
}

/** 输出一个 header 集合中未被忽略的 header，每行 name: value。 */
function renderHeaders(bag: Record<string, string>, ignore: string[], lines: string[]): number {
  let kept = 0;
  for (const k of Object.keys(bag)) {
    if (isIgnoredHeader(k, ignore)) continue;
    lines.push(`${k}: ${String(bag[k])}`);
    kept++;
  }
  return kept;
}

/**
 * 把一次 HTTP 交换渲染成原始 HTTP 消息文本。
 * header 按调用方提供的样子原样输出，除了忽略列表里的凭据项。
 */
export function formatHttpMessage(ex: HttpExchange, opts?: FormatOptions): string {
  const lines: string[] = [];
  const method = String(ex.method || 'GET');
  const url = String(ex.url || '');
  let target = url;
  try {
    const u = new URL(url);
    target = (u.pathname || '/') + u.search;
  } catch (_) { /* 解析失败就保留完整 url 作为 target */ }

  lines.push('# --- REQUEST ---');
  lines.push(`${method} ${target} HTTP/1.1`);
  const reqKept = renderHeaders(ex.requestHeaders || {}, IGNORED_REQUEST_HEADERS, lines);
  if (!reqKept) lines.push('# (no request headers to persist)');
  lines.push(...(opts?.headerNote
    ? opts.headerNote.split('\n')
    : [
      '# NOTE: only headers supplied by the caller are included.',
      '#       Sensitive headers (Cookie, Authorization, ...) are ignored by rule.',
    ]));

  lines.push('', '# --- RESPONSE ---');
  const status = ex.status == null ? '' : String(ex.status);
  lines.push(`HTTP/1.1 ${status}`.trimEnd());
  const resKept = renderHeaders(ex.responseHeaders || {}, IGNORED_RESPONSE_HEADERS, lines);
  if (!resKept) lines.push('# (no response headers to persist)');

  lines.push('', ex.bodyText || '');
  return lines.join('\n') + '\n';
}
