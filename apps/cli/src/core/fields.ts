/**
 * 字段归一 —— 把命令行原始值转成协议字段类型，再交给协议校验。
 *
 * 类型规则不在这里发明：全部来自 @pagetap/protocol 的 FieldSpec
 * （SERVICE_FIELD_SPECS）。本模块只解决两件 cac/mri 不负责的事：
 *   1. argv 值（string | number | boolean）→ FieldSpec 声明的类型；
 *   2. 报错文案带上是哪个 flag。
 * 必填、枚举、范围、默认值、未知字段的最终裁决仍是 validateCall。
 */

import {
  InvalidCallError,
  SERVICE_FIELD_SPECS,
  validateCall,
  type FieldSpec,
  type ServiceCall,
  type ServiceFieldSpecs,
  type ServiceName,
} from '@pagetap/protocol';

/** 看起来像 JSON 容器字面量的字符串。 */
const JSON_PREFIX = /^\s*[[{]/;

function reject(field: string, message: string): never {
  throw new InvalidCallError(message, { details: { field } });
}

function typeNames(spec: FieldSpec): readonly string[] {
  return typeof spec.type === 'string' ? [spec.type] : spec.type;
}

/**
 * 单个字段归一：raw === undefined 表示未提供（返回 undefined）。
 * 联合类型（如 string | object）遇到 JSON 字面量时优先解析为 object，
 * 其余情况按 boolean → number → string → object → array 的偏好取值。
 */
export function coerceField(field: string, spec: FieldSpec, raw: unknown): unknown {
  if (raw === undefined) return undefined;
  if (Array.isArray(raw)) reject(field, `--${field} was provided more than once`);

  const types = typeNames(spec);
  const allows = (type: string): boolean => types.includes(type);
  const expected = types.join('|');

  if (typeof raw === 'boolean') {
    if (allows('boolean')) return raw;
    // `--field` 后面没有值，mri 给的是 true；字符串字段不接受裸 flag。
    reject(field, allows('string') ? `--${field} requires a value` : `--${field} expects ${expected}, got a bare flag`);
  }
  if (typeof raw === 'number') {
    if (allows('number')) return raw;
    if (allows('string')) return String(raw);
    reject(field, `--${field} expects ${expected}, got a number`);
  }
  if (typeof raw !== 'string') reject(field, `--${field} has an unsupported value`);

  // 联合类型含 object / array 且长得像 JSON：按 JSON 解析。
  if ((allows('object') || allows('array')) && JSON_PREFIX.test(raw)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      reject(field, `--${field} is not valid JSON`);
    }
    if (allows('object') && parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    if (allows('array') && Array.isArray(parsed)) return parsed;
    if (!allows('string')) reject(field, `--${field} expects ${expected}`);
  }
  if (allows('boolean')) {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (!allows('string')) reject(field, `--${field} expects true or false, got "${raw}"`);
  }
  if (allows('number') && !allows('string')) {
    const trimmed = raw.trim();
    const value = Number(trimmed);
    if (trimmed === '' || !Number.isFinite(value)) reject(field, `--${field} expects a number, got "${raw}"`);
    return value;
  }
  if (allows('string')) return raw;
  if (allows('object')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      reject(field, `--${field} expects a JSON object, got "${raw}"`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) reject(field, `--${field} expects a JSON object`);
    return parsed;
  }
  if (allows('array')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      reject(field, `--${field} expects a JSON array, got "${raw}"`);
    }
    if (!Array.isArray(parsed)) reject(field, `--${field} expects a JSON array`);
    return parsed;
  }
  reject(field, `--${field} has an unsupported field type (${expected})`);
}

/** 某个服务的字段规格表。 */
export function specsOf(service: string): ServiceFieldSpecs {
  return SERVICE_FIELD_SPECS[service as ServiceName];
}

/** 提前拒绝未知字段：把「拼错 flag」的报错挡在任何网络行为之前。 */
export function assertKnownFields(service: ServiceName, rawFields: Record<string, unknown>): void {
  const specs = SERVICE_FIELD_SPECS[service];
  for (const field of Object.keys(rawFields)) {
    if (!(field in specs)) {
      throw new InvalidCallError(`unknown option --${field} for service ${service}`, {
        details: { name: service, field },
      });
    }
  }
}

/**
 * 原始字段表（已是协议字段名）→ 归一 + 校验后的 ServiceCall。
 * 未知字段在这里就被拒绝，不会发往接收端。
 */
export function buildCall(service: ServiceName, rawFields: Record<string, unknown>): ServiceCall {
  assertKnownFields(service, rawFields);
  const specs = SERVICE_FIELD_SPECS[service];
  const request: Record<string, unknown> = {};
  for (const [field, raw] of Object.entries(rawFields)) {
    const spec = specs[field];
    if (!spec) continue; // assertKnownFields 已保证存在
    const value = coerceField(field, spec, raw);
    if (value !== undefined) request[field] = value;
  }
  return validateCall({ name: service, request });
}
