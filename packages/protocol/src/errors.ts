/**
 * 服务错误契约 —— 错误类层级与跨边界序列化。
 *
 * 进程内使用 ServiceError 子类，以 instanceof 做程序化分支；
 * 跨 WS / HTTP / 扩展消息边界时只传 ServiceErrorWire 纯对象，
 * 接收端经 deserializeError 还原为对应子类后 instanceof 重新成立。
 *
 * 零运行时依赖、同构（浏览器 / Node / Bun 均可直接引入）。
 */

// ─────────────────────────────────────────────────────────────────────
// 错误名与默认文案（唯一枚举源）
// ─────────────────────────────────────────────────────────────────────

export const ERROR_NAMES = Object.freeze([
  'missing_tabid',
  'no_tab',
  'timeout',
  'selector_timeout',
  'probe_unreachable',
  'probe_failed',
  'command_not_allowed',
  'rpc_timeout',
  'relay_failed',
  'no_response',
  'entity_state_not_enabled',
  'invalid_call',
  'unknown',
] as const);

export type ErrorName = (typeof ERROR_NAMES)[number];

/** 默认文案唯一来源；子类不重复硬编码。 */
export const DEFAULT_ERROR_MESSAGES: Readonly<Record<ErrorName, string>> = Object.freeze({
  missing_tabid: 'tabId is required',
  no_tab: 'tab does not exist',
  timeout: 'wait timed out',
  selector_timeout: 'selector did not match before timeout',
  probe_unreachable: 'content script is unreachable; reload the target page',
  probe_failed: 'content script probe failed',
  command_not_allowed: 'service is not allowed',
  rpc_timeout: 'rpc timed out',
  relay_failed: 'failed to relay message',
  no_response: 'service returned no response',
  entity_state_not_enabled: 'entity state is not enabled',
  invalid_call: 'invalid service call',
  unknown: 'unknown service error',
});

// ─────────────────────────────────────────────────────────────────────
// 线上形状与选项
// ─────────────────────────────────────────────────────────────────────

/** 可跨线程 / 跨进程传输的错误纯对象。 */
export interface ServiceErrorWire {
  /** 判别字段：决定 deserializeError 还原成哪个子类。 */
  name: ErrorName;
  message: string;
  /** 跨服务通用的诊断字段。 */
  tabId?: number;
  elapsedMs?: number;
  via?: string;
  timedOut?: boolean;
  /** 服务特有上下文（selector / tabId 等）；禁止放 URL、body 或页面内容。 */
  details?: Record<string, unknown>;
  cause?: ServiceErrorWire;
}

export interface ServiceErrorOptions {
  cause?: unknown;
  tabId?: number;
  elapsedMs?: number;
  via?: string;
  timedOut?: boolean;
  details?: Record<string, unknown>;
}

export type ServiceErrorConstructor = new (
  message?: string,
  options?: ServiceErrorOptions,
) => ServiceError;

// ─────────────────────────────────────────────────────────────────────
// 错误基类与子类
// ─────────────────────────────────────────────────────────────────────

export class ServiceError extends Error {
  readonly name: ErrorName;
  readonly tabId?: number;
  readonly elapsedMs?: number;
  readonly via?: string;
  readonly timedOut?: boolean;
  readonly details?: Record<string, unknown>;

  constructor(name: ErrorName, message?: string, options: ServiceErrorOptions = {}) {
    super(message ?? DEFAULT_ERROR_MESSAGES[name], { cause: options.cause });
    this.name = name;
    this.tabId = options.tabId;
    this.elapsedMs = options.elapsedMs;
    this.via = options.via;
    this.timedOut = options.timedOut;
    this.details = options.details;
  }

  /** 压成可传输纯对象；Error 实例本身绝不进入消息体。seen 用于 cause 环检测。 */
  toWire(seen: WeakSet<object> = new WeakSet()): ServiceErrorWire {
    seen.add(this);
    let cause: ServiceErrorWire | undefined;
    const rawCause: unknown = this.cause;
    if (rawCause instanceof ServiceError) {
      // 已序列化的错误：保留完整子类信息，环上则截断。
      if (!seen.has(rawCause)) cause = rawCause.toWire(seen);
    } else if (rawCause !== null && typeof rawCause === 'object') {
      // 普通 Error / 非 ServiceError：只压成叶子，绝不再包成新 ServiceError——
      // 否则 from(rawCause) 每次新建实例，seen 永远命不中，会无限递归。
      if (!seen.has(rawCause)) {
        seen.add(rawCause);
        cause = { name: 'unknown', message: rawCause instanceof Error ? rawCause.message : String(rawCause) };
      }
    } else if (rawCause !== undefined) {
      cause = { name: 'unknown', message: String(rawCause) };
    }
    return {
      name: this.name,
      message: this.message,
      ...(this.tabId !== undefined ? { tabId: this.tabId } : {}),
      ...(this.elapsedMs !== undefined ? { elapsedMs: this.elapsedMs } : {}),
      ...(this.via !== undefined ? { via: this.via } : {}),
      ...(this.timedOut !== undefined ? { timedOut: this.timedOut } : {}),
      ...(this.details !== undefined ? { details: this.details } : {}),
      ...(cause !== undefined ? { cause } : {}),
    };
  }

  /** 把任意异常归一化为 ServiceError 子类实例。 */
  static from(err: unknown): ServiceError {
    if (err instanceof ServiceError) return err;
    return new UnknownServiceError(err instanceof Error ? err.message : String(err), {
      cause: err,
    });
  }
}

export class MissingTabIdError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('missing_tabid', message, options);
  }
}
export class NoTabError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('no_tab', message, options);
  }
}
export class WaitTimeoutError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('timeout', message, { ...options, timedOut: options?.timedOut ?? true });
  }
}
export class SelectorTimeoutError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('selector_timeout', message, { ...options, timedOut: options?.timedOut ?? true });
  }
}
export class ProbeUnreachableError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('probe_unreachable', message, options);
  }
}
export class ProbeFailedError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('probe_failed', message, options);
  }
}
export class CommandNotAllowedError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('command_not_allowed', message, options);
  }
}
export class RpcTimeoutError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('rpc_timeout', message, { ...options, timedOut: options?.timedOut ?? true });
  }
}
export class RelayFailedError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('relay_failed', message, options);
  }
}
export class NoResponseError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('no_response', message, options);
  }
}
export class EntityStateNotEnabledError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('entity_state_not_enabled', message, options);
  }
}
export class InvalidCallError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('invalid_call', message, options);
  }
}
export class UnknownServiceError extends ServiceError {
  constructor(message?: string, options?: ServiceErrorOptions) {
    super('unknown', message, options);
  }
}

/** 工厂注册表：错误名 → 子类，一处单源。 */
export const ERROR_CTORS: Readonly<Record<ErrorName, ServiceErrorConstructor>> = Object.freeze({
  missing_tabid: MissingTabIdError,
  no_tab: NoTabError,
  timeout: WaitTimeoutError,
  selector_timeout: SelectorTimeoutError,
  probe_unreachable: ProbeUnreachableError,
  probe_failed: ProbeFailedError,
  command_not_allowed: CommandNotAllowedError,
  rpc_timeout: RpcTimeoutError,
  relay_failed: RelayFailedError,
  no_response: NoResponseError,
  entity_state_not_enabled: EntityStateNotEnabledError,
  invalid_call: InvalidCallError,
  unknown: UnknownServiceError,
});

// ─────────────────────────────────────────────────────────────────────
// 序列化 / 反序列化
// ─────────────────────────────────────────────────────────────────────

function isErrorWire(value: unknown): value is ServiceErrorWire {
  // Error 实例的 name/message 也在原型链上、typeof 同样是 string，
  // 绝不能被误判成已序列化的纯对象，否则 JSON 会丢掉不可枚举的 message。
  if (!value || typeof value !== 'object' || value instanceof Error) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.name === 'string' &&
    (ERROR_NAMES as readonly string[]).includes(candidate.name) &&
    typeof candidate.message === 'string'
  );
}

/** 发送端：任意异常 → 可传输纯对象（幂等，cause 循环安全）。 */
export function serializeError(err: unknown): ServiceErrorWire {
  if (isErrorWire(err)) return err;
  return ServiceError.from(err).toWire();
}

/** 接收端：纯对象 → 指定 Error 子类，instanceof 恢复。 */
export function deserializeError(wire: ServiceErrorWire): ServiceError {
  const Ctor = ERROR_CTORS[wire.name] ?? UnknownServiceError;
  return new Ctor(wire.message, {
    tabId: wire.tabId,
    elapsedMs: wire.elapsedMs,
    via: wire.via,
    timedOut: wire.timedOut,
    details: wire.details,
    cause: wire.cause ? deserializeError(wire.cause) : undefined,
  });
}
