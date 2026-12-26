/**
 * 原始 body 字节的还原与度量。
 *
 * 与扩展侧 toBase64(ab) 配对：扩展把响应体原始字节编码成 base64，
 * 接收端解码为 UTF-8 文本供落盘与回放；字节数用于统计与内存预算。
 * 两个函数各自单一职责，不判断内容类型、不做转发策略。
 */
import { Buffer } from 'node:buffer';

/** base64 → UTF-8 文本；坏输入不抛错，沿用 Buffer.from 的容错行为。 */
export function decodeBodyText(bodyBase64: string): string {
  return Buffer.from(bodyBase64, 'base64').toString('utf8');
}

/** UTF-8 文本占用的字节数（不是字符数）。 */
export function utf8ByteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}
