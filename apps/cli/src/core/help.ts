/**
 * 帮助文本拼装 —— 通用排版工具，不含任何业务命令名。
 *
 * 字段帮助完全由协议的 SERVICE_FIELD_SPECS（FieldSpec）生成：
 * 类型、必填、枚举、范围、默认值都从单源推导，协议新增字段时帮助自动跟上。
 */

import type { FieldSpec, ServiceFieldSpecs } from '@pagetap/protocol';
import { displayWidth, padDisplay } from './text.js';

export interface HelpBlock {
  title?: string;
  body: string;
}

const TYPE_PLACEHOLDER: Readonly<Record<string, string>> = {
  string: 'text',
  number: 'number',
  boolean: 'bool',
  object: 'json',
  array: '[json]',
};

/** 枚举直接展开为 `a|b|c`，否则把类型映射为占位符。 */
export function typeText(spec: FieldSpec): string {
  if (spec.enum) return spec.enum.join('|');
  const types = typeof spec.type === 'string' ? [spec.type] : spec.type;
  return types.map((type) => TYPE_PLACEHOLDER[type] ?? type).join('|');
}

/** 选项签名：`--field <type>`。 */
export function fieldSignature(field: string, spec: FieldSpec): string {
  return `--${field} <${typeText(spec)}>`;
}

/** 约束说明：必填 / 范围 / 默认值。 */
export function fieldNotes(spec: FieldSpec): string {
  const notes: string[] = [];
  if (spec.required) notes.push('required');
  if (spec.min !== undefined || spec.max !== undefined) {
    if (spec.min !== undefined && spec.max !== undefined) notes.push(`range ${spec.min}..${spec.max}`);
    else if (spec.min !== undefined) notes.push(`>= ${spec.min}`);
    else notes.push(`<= ${spec.max}`);
  }
  if (spec.default !== undefined) notes.push(`default ${JSON.stringify(spec.default)}`);
  return notes.join(', ');
}

/** 两列对齐（左列按显示宽度补齐）；帮助与命令清单共用。 */
export function alignColumns(rows: ReadonlyArray<readonly [string, string]>, indent = '  '): string {
  const width = rows.reduce((max, [left]) => Math.max(max, displayWidth(left)), 0);
  return rows
    .map(([left, right]) => `${indent}${padDisplay(left, width)}  ${right}`.trimEnd())
    .join('\n');
}

/**
 * 字段规格 → 对齐的选项帮助。
 * descriptions 为可选业务语义说明（按字段名）；缺省只显示约束。
 */
export function formatFieldHelp(
  specs: ServiceFieldSpecs,
  descriptions?: Readonly<Record<string, string>>,
): string {
  const rows = Object.entries(specs);
  if (rows.length === 0) return '  (no options)';
  const table = rows.map(([field, spec]) => {
    const signature = fieldSignature(field, spec);
    const notes = fieldNotes(spec);
    const hint = descriptions?.[field];
    const right = [notes, hint].filter((part) => part && part.length > 0).join(' — ');
    return [signature, right] as const;
  });
  return alignColumns(table);
}

/** 多段帮助页：`Title:\nbody` 以空行分隔，结尾保留换行。 */
export function helpPage(blocks: readonly HelpBlock[]): string {
  return blocks
    .filter((block) => block.body.trim().length > 0)
    .map((block) => (block.title ? `${block.title}:\n${block.body}` : block.body))
    .join('\n\n') + '\n';
}
