/**
 * 对外出口脱敏 —— CaptureRecord 的凭据 header 过滤。
 *
 * 落盘文件与下行转发共用这一份规则：两者都是 PageTap 的对外出口，
 * 绝不能把 Cookie / Authorization / set-cookie 等凭据写出去。
 * 入参不被修改；仅重建 requestHeaders / responseHeaders 两个对象，
 * 其余字段（含 bodyBase64、id、时间戳）原样保留。
 */
import type { CaptureRecord } from '@pagetap/protocol';
import { IGNORED_REQUEST_HEADERS, IGNORED_RESPONSE_HEADERS, filterHeaders } from './http-message.js';

/** 返回脱敏后的 CaptureRecord 浅拷贝，供落盘与转发共同使用。 */
export function sanitizeCaptureRecord(rec: CaptureRecord): CaptureRecord {
  const safe: CaptureRecord = { ...rec };
  if (rec.requestHeaders) {
    safe.requestHeaders = filterHeaders(rec.requestHeaders, IGNORED_REQUEST_HEADERS);
  }
  if (rec.responseHeaders) {
    safe.responseHeaders = filterHeaders(rec.responseHeaders, IGNORED_RESPONSE_HEADERS);
  }
  return safe;
}
