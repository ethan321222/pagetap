/**
 * URL → 安全本地文件路径映射（纯计算，不触碰 Node API 与文件系统）。
 *
 * 归档布局：<out>/<YYYY-MM-DD>/<host>/<dir-seg-1>/.../<last-seg>[_query].txt
 * 每个 path 段经 `safeSegment(encodeSegment(s))` 编码，保证跨 Windows / POSIX
 * 的文件名安全、幂等可读，且不触发路径穿越或 DOS 设备名冲突。
 *
 * 日期目录名与 host 目录名由 `@pagetap/core` 的 `dayName` / `safeHost` 提供。
 */
import { dayName, safeHost } from '@pagetap/core';

/** 路径长度上限；加上日期/host 前缀后整条尾巴须落在 Windows MAX_PATH 内。 */
export const MAX_SEGMENT = 255;
export const MAX_REL_PATH = 200;

/**
 * 单个 URL path 段的幂等百分号编码。
 * canonical() 同时用于幂等判断和编码结果，保证重复执行时 `%2A`
 * 不会被二次编码；`*` 必须转义，因为它在 Windows 文件名中非法。
 */
export function encodeSegment(str: string): string {
  str = String(str);
  const canonical = (s: string) => encodeURIComponent(s).replace(/\*/g, '%2A');
  try {
    const enc = canonical(decodeURIComponent(str));
    return enc === str ? str : canonical(str);
  } catch {
    return canonical(str);
  }
}

/** 转义 Windows DOS 设备名与结尾点（顺带阻断路径穿越）。 */
export function safeSegment(enc: string): string {
  const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  if (RESERVED.test(enc)) return '+' + enc + '+';
  if (enc.endsWith('.')) return enc + '+';
  return enc;
}

/** 把 URL 的 path 编码为安全、可读的路径段。 */
export function encodedSegments(url: unknown): string[] {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch (_) {
    return [];
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return [];

  const raw = u.pathname.split('/').filter((s) => s.length > 0);
  if (!raw.length) return [];

  const segs: string[] = [];
  for (const s of raw) {
    const enc = safeSegment(encodeSegment(s));
    if (!enc || enc.length > MAX_SEGMENT) return [];
    segs.push(enc);
  }
  if (segs.join('/').length > MAX_REL_PATH) return [];
  return segs;
}

/** 目录段 = 除最后一段外的所有编码路径段。 */
export function urlDirSegments(url: unknown): string[] {
  const segs = encodedSegments(url);
  return segs.length ? segs.slice(0, -1) : [];
}

/** 文件名 = 最后一个 path 段 + 编码后的 query（如有），加 .txt 后缀。 */
export function captureFileName(url: unknown): string {
  let u: URL;
  try {
    u = new URL(String(url));
  } catch (_) {
    return 'index.txt';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'index.txt';

  const raw = u.pathname.split('/').filter((s) => s.length > 0);
  const last = raw.length ? raw[raw.length - 1]! : 'index';
  let name = safeSegment(encodeSegment(last));
  if (!name || name.length > MAX_SEGMENT) name = (name || 'index').slice(0, MAX_SEGMENT) || 'index';

  const q = u.search.replace(/^\?/, '');
  if (q) {
    const room = MAX_SEGMENT - name.length - 1; // 1 char for '_'
    if (room > 0) {
      const encQ = safeSegment(encodeSegment(q)).slice(0, room);
      if (encQ) name += '_' + encQ;
    }
  }
  return name + '.txt';
}

/**
 * 纯路径段计算：['YYYY-MM-DD', host, ...dirs, fileName]。
 * 不碰 Node API 与文件系统；startedAt 不传时取当前时间。
 */
export function archiveSegments(url: unknown, startedAt?: number): string[] {
  return [
    dayName(startedAt),
    safeHost(url),
    ...urlDirSegments(url),
    captureFileName(url),
  ];
}

/** Windows 传统绝对路径总长上限。 */
export const MAX_ABS_PATH = 260;

export type MediaPathErrorCode = 'BAD_URL' | 'EMPTY_LAST_SEGMENT' | 'PATH_TOO_LONG';

/** 媒体 URL 无法映射为安全路径时抛出，code 供调用方区分处理。 */
export class MediaPathError extends Error {
  constructor(
    public readonly code: MediaPathErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'MediaPathError';
  }
}

/**
 * 媒体纯路径段计算：[host, ...segs]，不含日期目录、丢弃 query 与 hash。
 * 与 `archiveSegments` 共用 `encodeSegment` / `safeSegment` / `MAX_SEGMENT`；
 * host 经同样编码修复，阻断 `..` 穿越与 DOS 设备名冲突，普通 hostname 结果不变。
 * 不碰 Node API 与文件系统；非法输入抛 `MediaPathError`。
 */
export function mediaSegments(url: unknown): string[] {
  const rawUrl = String(url);
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch (_) {
    throw new MediaPathError('BAD_URL', `无法解析 URL: ${rawUrl}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new MediaPathError('BAD_URL', `非 http(s) URL: ${rawUrl}`);
  }
  if (u.pathname.endsWith('/')) {
    throw new MediaPathError('EMPTY_LAST_SEGMENT', `URL 以 / 结尾，无文件名: ${rawUrl}`);
  }

  const host = safeSegment(encodeSegment(u.hostname.toLowerCase()));
  if (!host || host.length > MAX_SEGMENT) {
    throw new MediaPathError('PATH_TOO_LONG', `host 编码后超 ${MAX_SEGMENT} 字符: ${host.slice(0, 60)}…`);
  }

  const raw = u.pathname.split('/').filter((s) => s.length > 0);
  if (!raw.length) {
    throw new MediaPathError('EMPTY_LAST_SEGMENT', `URL 无文件名: ${rawUrl}`);
  }

  const segs: string[] = [];
  for (const s of raw) {
    const enc = safeSegment(encodeSegment(s));
    if (!enc || enc.length > MAX_SEGMENT) {
      throw new MediaPathError('PATH_TOO_LONG', `路径段编码后超 ${MAX_SEGMENT} 字符: ${enc.slice(0, 60)}…`);
    }
    segs.push(enc);
  }
  return [host, ...segs];
}
