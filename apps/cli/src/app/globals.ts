/**
 * 全局选项 —— CLI 自身的运行参数（与业务服务字段无关）。
 *
 * 这些键在选项解析时不进入 ServiceCall 的 request；
 * 由 resolveGlobals 统一校验并转成强类型。
 */

import { InvalidCallError } from '@pagetap/protocol';
import type { CAC } from 'cac';
import { defaultEndpoint } from '../core/client.js';
import type { Io } from '../core/io.js';

export interface GlobalOptions {
  endpoint: string;
  timeoutMs: number;
  /** 人类可读输出；false 时输出 JSON。 */
  pretty: boolean;
  /** 输出完整 ServiceResult 信封而非单独的 data / error。 */
  envelope: boolean;
}

export const DEFAULT_TIMEOUT_MS = 60_000;

/** cac 解析结果里属于 CLI 自身、不能当服务字段的键。 */
export const GLOBAL_KEYS: ReadonlySet<string> = new Set([
  '--', 'endpoint', 'timeout', 'pretty', 'envelope', 'tab',
]);

export const GLOBAL_OPTION_HELP: ReadonlyArray<readonly [string, string]> = [
  ['--endpoint <url>', '接收端地址（默认 $PAGETAP_ENDPOINT 或 http://127.0.0.1:17890）'],
  ['--timeout <ms>', `单次请求超时毫秒（默认 ${DEFAULT_TIMEOUT_MS}）`],
  ['--tab <id>', '目标标签页（等价于服务字段 tabId；缺省取 $PAGETAP_TAB 或只读命令的活动 tab）'],
  ['--pretty', '人类可读输出（默认输出 JSON）'],
  ['--envelope', '输出完整 ServiceResult 信封 { ok, data | error }'],
  ['-v, --version', '显示版本号（pt version 等价）'],
  ['-h, --help', '显示帮助（pt help <command> / pt call <service> --help）'],
];

/** 把全局选项注册到 cac（默认值在每次运行时按 env 求值）。 */
export function registerGlobalOptions(cli: CAC, env: Io['env']): void {
  cli
    .option('--endpoint <url>', 'receiver endpoint', { default: defaultEndpoint(env) })
    .option('--timeout <ms>', 'request timeout in ms', { default: DEFAULT_TIMEOUT_MS, type: [Number] })
    .option('--tab <id>', 'target tab id')
    .option('--pretty', 'human-readable output')
    .option('--envelope', 'print full ServiceResult envelope');
}

/** 校验并归一 cac 解析出的全局选项。 */
export function resolveGlobals(options: Record<string, unknown>, env: Io['env']): GlobalOptions {
  const endpointRaw = options.endpoint;
  const rawEndpoint = typeof endpointRaw === 'string' && endpointRaw.trim().length > 0
    ? endpointRaw.trim()
    : defaultEndpoint(env);
  let url: URL;
  try {
    url = new URL(rawEndpoint);
  } catch {
    throw new InvalidCallError(`invalid --endpoint: ${String(endpointRaw)}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InvalidCallError(`--endpoint must be http(s): ${rawEndpoint}`);
  }

  const timeoutRaw = options.timeout;
  const timeoutMs = Number(timeoutRaw);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new InvalidCallError(`invalid --timeout: ${String(timeoutRaw)}`);
  }

  return {
    endpoint: rawEndpoint.replace(/\/+$/, ''),
    timeoutMs,
    pretty: options.pretty === true,
    envelope: options.envelope === true,
  };
}
