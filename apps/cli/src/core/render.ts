/**
 * 结果渲染 —— 把 ServiceResult 的 data / error 变成终端文本。
 *
 * 零业务知识：普通模式输出 JSON（机器消费优先）；--pretty 只按数据结构
 * （标量 / 对象 / 对象数组）选择版式。业务可经 columns 指定表格列。
 */

import type { ServiceErrorWire, ServiceResult } from '@pagetap/protocol';
import { clip, displayWidth, padDisplay } from './text.js';

export interface DataRenderOptions {
  pretty?: boolean;
  /** 对象数组成表格时的列顺序与裁剪；缺省用所有出现过的键。 */
  columns?: readonly string[];
}

const MAX_SCALAR = 200;
const MAX_CELL = 60;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function scalarText(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** 对象字段值：单行化后按显示宽度截断。 */
function scalarLine(value: unknown): string {
  return clip(scalarText(value), MAX_SCALAR);
}

/** 表格单元格：压成单行并截断。 */
function cellText(value: unknown): string {
  return clip(scalarText(value).replace(/\s+/g, ' ').trim(), MAX_CELL);
}

function unionKeys(rows: ReadonlyArray<Record<string, unknown>>): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
}

/**
 * 对象数组 → 等宽对齐表格（表头 + 分隔线 + 每行）。
 * columns 给出时只保留这些列（且只保留实际出现过的列）。
 */
export function formatTable(
  rows: ReadonlyArray<Record<string, unknown>>,
  columns?: readonly string[],
): string[] {
  if (rows.length === 0) return ['(empty)'];
  const picked = columns?.filter((col) => rows.some((row) => col in row)) ?? [];
  const cols = picked.length > 0 ? picked : unionKeys(rows);
  if (cols.length === 0) return ['(empty)'];

  const matrix = rows.map((row) => cols.map((col) => cellText(row[col])));
  const widths = cols.map((col, i) =>
    Math.max(displayWidth(col), ...matrix.map((line) => displayWidth(line[i] ?? ''))),
  );
  const renderRow = (cells: string[]): string =>
    cells.map((cell, i) => padDisplay(cell, widths[i] ?? 0)).join('  ').trimEnd();

  return [
    renderRow(cols),
    widths.map((width) => '-'.repeat(width)).join('  '),
    ...matrix.map(renderRow),
  ];
}

function prettyRecord(record: Record<string, unknown>, columns?: readonly string[]): string[] {
  const lines: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        lines.push(`${key}: (empty)`);
      } else if (value.every(isRecord)) {
        lines.push(`${key} (${value.length}):`);
        for (const line of formatTable(value, columns)) lines.push(`  ${line}`);
      } else {
        lines.push(`${key}: ${scalarLine(value)}`);
      }
    } else if (isRecord(value) && Object.keys(value).length > 0) {
      lines.push(`${key}:`);
      for (const [innerKey, innerValue] of Object.entries(value)) {
        lines.push(`  ${innerKey}: ${scalarLine(innerValue)}`);
      }
    } else {
      lines.push(`${key}: ${scalarLine(value)}`);
    }
  }
  return lines;
}

/** --pretty 版式：对象按键值行、对象数组按表格，其他按行输出。 */
export function formatPretty(data: unknown, columns?: readonly string[]): string {
  if (data === undefined || data === null) return '(empty)\n';
  if (typeof data !== 'object') return `${scalarLine(data)}\n`;
  if (Array.isArray(data)) {
    if (data.length === 0) return '(empty)\n';
    if (data.every(isRecord)) return formatTable(data, columns).join('\n') + '\n';
    return data.map((item) => `- ${scalarLine(item)}`).join('\n') + '\n';
  }
  const lines = prettyRecord(data as Record<string, unknown>, columns);
  return (lines.length > 0 ? lines.join('\n') : '(empty)') + '\n';
}

/** 严格 JSON 输出（2 空格缩进，以换行结尾）。 */
export function renderJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

/** 成功数据：默认 JSON，--pretty 人类可读。 */
export function renderData(data: unknown, options: DataRenderOptions = {}): string {
  return options.pretty ? formatPretty(data, options.columns) : renderJson(data);
}

/** 失败：ServiceErrorWire 的 JSON。 */
export function renderError(error: ServiceErrorWire): string {
  return renderJson(error);
}

/** 完整 ServiceResult 信封（--envelope）。 */
export function renderEnvelope(result: ServiceResult<unknown>): string {
  return renderJson(result);
}
