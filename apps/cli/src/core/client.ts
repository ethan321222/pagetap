/**
 * HTTP 客户端 —— CLI 唯一的外部动作：POST {endpoint}/call。
 *
 * 契约完全来自 @pagetap/protocol：请求体是 ServiceCall，响应体是 ServiceResult。
 * 网络失败 / 超时 / 畸形响应也折叠成 ServiceResult（ok:false），
 * 让调用方只需要处理一种形状，不需要 try/catch 传输层。
 */

import {
  DEFAULT_HTTP_URL,
  ERROR_NAMES,
  HTTP_CALL_PATH,
  NoResponseError,
  RpcTimeoutError,
  serializeError,
  type ServiceCall,
  type ServiceErrorWire,
  type ServiceResult,
} from '@pagetap/protocol';

export interface ClientOptions {
  /** 接收端地址，如 http://127.0.0.1:17890（可带结尾斜杠）。 */
  endpoint: string;
  /** 单次调用总超时（毫秒）。应大于接收端的 RPC 超时，让服务端超时先发生。 */
  timeoutMs: number;
  /** 默认 globalThis.fetch；测试注入用。 */
  fetch?: typeof fetch;
  /**
   * 连接被拒（no_response，且不是响应畸形）时的恢复钩子：返回 true 表示已恢复，重试原请求一次。
   * 缺省时不重试；是否拉起服务、怎么拉起，由宿主决定，客户端本身不知情。
   */
  ensureReachable?: EnsureReachable;
}

/** 宿主提供的恢复钩子：参数是本次调用的接收端地址，true = 可以重试。 */
export type EnsureReachable = (endpoint: string) => Promise<boolean> | boolean;

export interface ServiceClient {
  readonly endpoint: string;
  call(call: ServiceCall): Promise<ServiceResult<unknown>>;
}

/** 去掉结尾斜杠，保留路径前缀（反向代理场景）。 */
export function normalizeEndpoint(endpoint: string): string {
  return endpoint.trim().replace(/\/+$/, '');
}

/** 解析 --endpoint / $PAGETAP_ENDPOINT 的默认值来源。 */
export function defaultEndpoint(env: Readonly<Record<string, string | undefined>>): string {
  const fromEnv = env.PAGETAP_ENDPOINT?.trim();
  return normalizeEndpoint(fromEnv || DEFAULT_HTTP_URL);
}

/** 轻量守卫：响应体必须是合法 ServiceResult 信封。 */
export function isServiceResult(value: unknown): value is ServiceResult<unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const envelope = value as Record<string, unknown>;
  if (envelope.ok === true) return 'data' in envelope;
  if (envelope.ok !== false) return false;
  const error = envelope.error;
  if (!error || typeof error !== 'object') return false;
  const wire = error as Record<string, unknown>;
  return (
    typeof wire.name === 'string' &&
    (ERROR_NAMES as readonly string[]).includes(wire.name) &&
    typeof wire.message === 'string'
  );
}

function failure(error: unknown): ServiceResult<unknown> {
  return { ok: false, error: serializeError(error) };
}

/** 把 fetch 抛出的异常折叠成协议错误；超时用 rpc_timeout，其余用 no_response。 */
function transportFailure(
  err: unknown,
  endpoint: string,
  timeoutMs: number,
): ServiceResult<unknown> {
  const name = (err as { name?: string } | undefined)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') {
    return failure(new RpcTimeoutError(`request to ${endpoint} timed out after ${timeoutMs}ms`, {
      via: 'http',
      timedOut: true,
      elapsedMs: timeoutMs,
      details: { endpoint },
    }));
  }
  return failure(new NoResponseError(`cannot reach receiver at ${endpoint}; start it with "pt server start"`, {
    via: 'http',
    cause: err,
    details: { endpoint },
  }));
}

export function createClient(options: ClientOptions): ServiceClient {
  const endpoint = normalizeEndpoint(options.endpoint);
  const url = endpoint + HTTP_CALL_PATH;
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs;
  const ensureReachable = options.ensureReachable;
  /** 每次进程生命周期只尝试恢复一次，避免每个请求都去拉起/等待。 */
  let ensured = false;

  async function attempt(call: ServiceCall): Promise<ServiceResult<unknown>> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(call),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return transportFailure(err, endpoint, timeoutMs);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      return failure(new NoResponseError(
        `receiver at ${endpoint} returned non-JSON (HTTP ${response.status})`,
        { via: 'http', details: { endpoint, status: response.status } },
      ));
    }
    if (!isServiceResult(body)) {
      return failure(new NoResponseError(
        `receiver at ${endpoint} returned a malformed ServiceResult`,
        { via: 'http', details: { endpoint, status: response.status } },
      ));
    }
    return body;
  }

  /** 只认「连不上」（fetch 抛错导致的无响应）；响应畸形 / 超时都不该触发拉起。 */
  function isConnectionRefused(error: ServiceErrorWire): boolean {
    return error.name === 'no_response' && error.details?.status === undefined;
  }

  return {
    endpoint,
    async call(call) {
      const first = await attempt(call);
      if (first.ok || !isConnectionRefused(first.error) || !ensureReachable || ensured) return first;
      ensured = true;
      let recovered = false;
      try {
        recovered = await ensureReachable(endpoint);
      } catch {
        recovered = false;
      }
      return recovered ? attempt(call) : first;
    },
  };
}

export type { ServiceErrorWire };
