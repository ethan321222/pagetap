/**
 * 采集记录落盘能力 —— 接口契约 + 默认文件实现。
 *
 * 与 @pagetap/media 的媒体落盘对称：
 *  - 能力本体：FileCaptureStore（写原始 HTTP 消息文件 + urls.log），root 由调用方传入；
 *  - 存储契约：CaptureStore 接口 —— 想存到别处（DB / 云 / 自定义格式）的调用方
 *    自己 implements CaptureStore 替换默认实现。
 *
 * v5 布局 —— 每个 URL 落一个原始 HTTP 消息文件（.txt），同一 URL 覆盖写：
 *   <root>/<YYYY-MM-DD>/<host>/<dir-seg-1>/.../<last-seg>[_query].txt
 *
 * 文件内容是线上的原始消息，不是重新序列化的 JSON 对象：
 *   # request  （只有页面 JS 能看见的 header）
 *   GET /api/v1/answer?limit=20 HTTP/1.1
 *   Host: api.example.com
 *   ...request headers...
 *
 *   # response
 *   HTTP/1.1 200 OK
 *   ...response headers...
 *
 *   <raw response body>
 *
 * 采什么由扩展的声明式规则说了算。本能力是被动的只写终点 ——
 * 不重新判断 JSON 与否、MIME 类型或资源类型。带 body 到达的记录
 * 说明扩展是有意发送的，原样落盘。不带 body 的记录写入 urls.log。
 *
 * 每个 URL path 段都经 `safeSegment(encodeSegment(s))` 编码。
 * 除最后一段外都成为目录；最后一段（+ 编码后的 query）成为 .txt 文件名。
 * 重复抓同一 URL 会覆盖那一个文件。
 *
 * 无 body 的记录（仅元信息、不透明、预跳过）写入：
 *   <root>/<YYYY-MM-DD>/urls.log    TSV: timestamp  source  status  method  url  [reason]
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { CaptureRecord } from '@pagetap/protocol';
import { dayName } from '@pagetap/core';
import { archivePath } from './archive-path.js';
import { decodeBodyText, utf8ByteLength } from './body.js';
import { formatUrlLogLine } from './url-log.js';
import { formatHttpMessage } from './http-message.js';

/**
 * 捕获记录的存储契约 —— 换存储时只需实现这个接口，替换默认实现。
 *
 * 入参是已统一脱敏的 CaptureRecord；save 不返回结果，
 * 失败通过内部日志与 stats 表达，绝不能把异常抛回接收链路。
 */
export interface CaptureStore {
  save(rec: CaptureRecord): void | Promise<void>;
  close?(): void | Promise<void>;
  /** 可选：后端自己的汇总指标，用于 [stats] / [done] 展示 */
  stats?(): Record<string, number>;
}

/** 文件落盘实现的详细处置结果；仅用于内部诊断与测试，不属于 CaptureStore 契约。 */
export type AppendOutcome =
  | { outcome: 'skipped'; url: string }
  | { outcome: 'logged';  url: string; reason: string }
  | { outcome: 'written'; url: string; file: string; bodyBytes: number };

export interface FileCaptureStoreOptions {
  /** 落盘根目录（与 @pagetap/media 的 root 语义一致），调用方传入 */
  root: string;
  storeBody?: boolean;
  logUrls?: boolean;
  /** 可选：把存储失败与跳过原因输出到调用方日志 */
  onError?: (message: string) => void;
  /** 可选：每条记录处置后的诊断回调，供默认文件实现输出既有日志 */
  onOutcome?: (outcome: AppendOutcome, rec: CaptureRecord) => void;
}

export interface StoreCounts {
  bodies: number;
  urls: number;
  bytes: number;
  skipped: number;
}

/** 接收端环境特有的说明：解释页面 JS 为何看不到浏览器自动添加的 header。 */
const BROWSER_HEADER_CAVEAT = [
  '# NOTE: headers added by the browser (User-Agent, Referer, Accept-Encoding, etc.)',
  '#       are not observable from page scripts and are not included here.',
  '#       Sensitive headers (Cookie, Authorization, ...) are ignored by rule.',
].join('\n');

/** 默认实现：把 CaptureRecord 落盘为原始 HTTP 消息文件 + urls.log。 */
export class FileCaptureStore implements CaptureStore {
  root: string;
  storeBody: boolean;
  logUrls: boolean;
  counts: StoreCounts;
  private onError?: (message: string) => void;
  private onOutcome?: (outcome: AppendOutcome, rec: CaptureRecord) => void;

  constructor(opts: FileCaptureStoreOptions) {
    this.root = opts.root;
    this.storeBody = opts.storeBody !== false;
    this.logUrls = opts.logUrls !== false;
    this.onError = opts.onError;
    this.onOutcome = opts.onOutcome;
    this.counts = { bodies: 0, urls: 0, bytes: 0, skipped: 0 };
    fs.mkdirSync(this.root, { recursive: true });
  }

  private reportError(message: string): void {
    this.onError?.(message);
  }

  private emit(outcome: AppendOutcome, rec: CaptureRecord): AppendOutcome {
    this.onOutcome?.(outcome, rec);
    return outcome;
  }

  /** 实现 CaptureStore：绝不把异常抛回接收链路。 */
  save(rec: CaptureRecord): void {
    try {
      this.saveOutcome(rec);
    } catch (err) {
      this.counts.skipped++;
      this.reportError('SKIPPED reason=' + String((err as { message?: string })?.message || err) +
        ' url=' + String(rec?.url || ''));
    }
  }

  /** 供 [stats] / [done] 展示的文件后端汇总指标。 */
  stats(): Record<string, number> {
    return {
      files: this.counts.bodies,
      urls: this.counts.urls,
      skipped: this.counts.skipped,
      bytes: this.counts.bytes,
    };
  }

  /** 写一行纯 URL 的 TSV；有 reason 时追加为第 6 列。 */
  private logUrl(day: string, rec: CaptureRecord, reason: string): void {
    if (!this.logUrls) return;
    try {
      fs.mkdirSync(day, { recursive: true });
      const line = formatUrlLogLine({
        startedAt: rec.startedAt,
        recordSource: rec.source,
        status: rec.status,
        method: rec.method,
        url: rec.url,
        reason,
      });
      fs.appendFileSync(path.join(day, 'urls.log'), line + '\n', 'utf8');
    } catch (err) {
      // 磁盘 I/O 出错绝不能拖垮接收端，但要留下可排查的线索。
      this.reportError('URL LOG FAILED reason=' + String((err as { message?: string })?.message || err) +
        ' url=' + rec.url);
    }
  }

  /** 文件落盘的详细处置结果，仅供内部诊断与测试使用。 */
  saveOutcome(rec: CaptureRecord): AppendOutcome {
    if (!rec || typeof rec !== 'object' || !rec.url) {
      this.counts.skipped++;
      this.reportError('SKIPPED invalid record');
      return this.emit({ outcome: 'skipped', url: '' }, rec);
    }

    const day = path.join(this.root, dayName(rec.startedAt || rec.receivedAt));
    // 唯一的判断标准是有没有 body 到达。不重新判断 MIME/类型/JSON：
    // 扩展的规则已经决定发什么。
    const hasBody = this.storeBody &&
      rec.hasBody === true && typeof rec.bodyBase64 === 'string' && rec.bodyBase64.length > 0;

    if (!hasBody) {
      let reason = 'ok';
      if (!this.storeBody) reason = '--no-body';
      else if (rec.hasBody !== true) reason = 'no-body(metadata-or-skipped)';
      else reason = 'bodyBase64-empty-or-missing';
      this.logUrl(day, rec, reason);
      this.counts.urls++;
      return this.emit({ outcome: 'logged', url: rec.url, reason }, rec);
    }

    try {
      const text = decodeBodyText(rec.bodyBase64!);
      const bodyBytes = utf8ByteLength(text);

      const p = archivePath({
        root: this.root,
        url: rec.url,
        startedAt: rec.startedAt || rec.receivedAt,
      });
      const message = formatHttpMessage({
        method: rec.method,
        url: rec.url,
        requestHeaders: rec.requestHeaders,
        status: rec.status,
        responseHeaders: rec.responseHeaders,
        bodyText: text,
      }, { headerNote: BROWSER_HEADER_CAVEAT });
      let file = p.absolutePath;
      // 同一 URL => 同一路径 => 覆盖写。文件是原始 HTTP 消息，不加自定义字段。
      try {
        fs.mkdirSync(p.dir, { recursive: true });
        fs.writeFileSync(file, message, 'utf8');
      } catch (writeErr) {
        // 即使每段 <=255，整条路径仍可能超过 Windows MAX_PATH（260）
        // —— 例如把很长的 query 拼进文件名的 URL。此时降级为日期目录下
        // 稳定的短 hash 文件名，保证 body 仍然落盘，而不是被静默丢弃。
        const hash = crypto.createHash('sha1').update(String(rec.url)).digest('hex').slice(0, 20);
        file = path.join(day, 'long-' + hash + '.txt');
        fs.mkdirSync(day, { recursive: true });
        fs.writeFileSync(file, message, 'utf8');
      }

      this.counts.bodies++;
      this.counts.bytes += bodyBytes;
      return this.emit({ outcome: 'written', url: rec.url, file, bodyBytes }, rec);
    } catch (err) {
      this.counts.skipped++;
      this.reportError('SKIPPED reason=' + String((err as { message?: string })?.message || err) +
        ' url=' + rec.url);
      return this.emit({ outcome: 'skipped', url: rec.url }, rec);
    }
  }
}
