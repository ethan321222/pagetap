/** 无 body 记录对应的 urls.log 行格式（TSV，纯函数，不触碰文件系统）。 */
import { timeStamp } from '@pagetap/core';
import type { RecordSource } from '@pagetap/protocol';

export interface UrlLogEntry {
  /** 请求开始时间戳（毫秒）；不传取当前时间 */
  startedAt?: number;
  /** 记录观察通道，直接对应协议里的 RecordSource */
  recordSource?: RecordSource;
  status?: number | string | null;
  method?: string;
  url: string;
  /** 'ok' 或空时省略第 6 列 */
  reason?: string;
}

/** 清洗会破坏 TSV 列对齐的控制字符。 */
function clean(value: unknown): string {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ');
}

/** 格式化一行 urls.log（不含末尾换行，由调用方追加）。 */
export function formatUrlLogLine(entry: UrlLogEntry): string {
  const cols = [
    timeStamp(entry.startedAt),
    clean(entry.recordSource || 'other'),
    entry.status == null ? '' : String(entry.status),
    clean(entry.method || 'GET'),
    clean(entry.url),
  ];
  if (entry.reason && entry.reason !== 'ok') cols.push(clean(entry.reason));
  return cols.join('\t');
}
