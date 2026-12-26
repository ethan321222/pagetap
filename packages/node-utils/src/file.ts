/**
 * 本地文件读写小工具——只用 node 内置模块（fs）。
 */
import fs from 'node:fs';

/**
 * 按行读文本文件（utf8）：trim 后返回，跳过空行。
 * 只按行读，不做其他处理；解析等业务逻辑留给调用方。
 */
export function readLines(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8');
  const out: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    out.push(line);
  }
  return out;
}
