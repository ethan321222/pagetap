/**
 * 命令装配 —— 把 registry 的数据接到 cac 与执行器上。
 *
 * 这一层不含字段规则：所有解析结果都走 core/fields 的 normalize + validateCall；
 * 每个 action 的结果统一收敛成 CommandOutcome，由 run() 负责渲染与退出码。
 */

import { cac, type CAC } from 'cac';
import {
  InvalidCallError,
  SERVICE_FIELD_SPECS,
  SERVICE_NAMES,
  type ServiceName,
  type ServiceResult,
} from '@pagetap/protocol';
import { createClient, type ServiceClient } from '../core/client.js';
import { assertKnownFields, buildCall } from '../core/fields.js';
import type { Io } from '../core/io.js';
import { DOCTOR_COLUMNS, buildStatusSummary, runDoctor } from './diagnose.js';
import {
  GLOBAL_KEYS,
  registerGlobalOptions,
  resolveGlobals,
  type GlobalOptions,
} from './globals.js';
import type { RunHooks } from './hooks.js';
import {
  REGISTRY,
  SPECIAL_COMMANDS,
  rawNameOf,
  type CliCommandSpec,
} from './registry.js';
import { fillRequiredTab } from './tab.js';

export interface Invocation {
  /** 位置参数；未给出的可选位置参数为 undefined。 */
  args: readonly unknown[];
  /** cac 解析出的完整 options（含全局项）。 */
  options: Record<string, unknown>;
}

export interface CommandOutcome {
  result: ServiceResult<unknown>;
  /** --pretty 时对象数组数据的表格列。 */
  columns?: readonly string[];
  /** 覆盖默认退出码（doctor 自评）。 */
  exitCode?: number;
}

export interface RunContext {
  io: Io;
  globals: GlobalOptions;
  client: ServiceClient;
}

export type Handler = (ctx: RunContext, invocation: Invocation) => Promise<CommandOutcome> | CommandOutcome;

function isServiceName(value: string): value is ServiceName {
  return (SERVICE_NAMES as readonly string[]).includes(value);
}

/**
 * 从 cac options 提取服务字段：
 * 丢掉全局键；把全局别名 --tab 映射为 tabId（服务没有 tabId 字段则报错）。
 */
function optionFields(service: ServiceName, options: Record<string, unknown>): Record<string, unknown> {
  const specs = SERVICE_FIELD_SPECS[service];
  const fields: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (GLOBAL_KEYS.has(key)) continue;
    fields[key] = value;
  }
  const tab = options.tab;
  if (tab !== undefined) {
    if (!specs.tabId) {
      throw new InvalidCallError(`--tab is not applicable to service ${service}`, {
        details: { name: service, field: 'tabId' },
      });
    }
    if (fields.tabId !== undefined) {
      throw new InvalidCallError('--tab conflicts with an explicit tabId', {
        details: { name: service, field: 'tabId' },
      });
    }
    fields.tabId = tab;
  }
  return fields;
}

/** 组合命令（status / doctor）不接受服务字段或 --tab。 */
function assertGlobalsOnly(options: Record<string, unknown>): void {
  for (const key of Object.keys(options)) {
    if (key === 'tab') {
      throw new InvalidCallError('--tab is not applicable to this command', { details: { field: 'tabId' } });
    }
    if (GLOBAL_KEYS.has(key)) continue;
    throw new InvalidCallError(`unknown option --${key}`, { details: { field: key } });
  }
}

/** 规则校验 → 缺省 tab 补齐 → 协议校验 → HTTP 调用。 */
async function invokeService(
  ctx: RunContext,
  service: ServiceName,
  rawFields: Record<string, unknown>,
  columns?: readonly string[],
): Promise<CommandOutcome> {
  assertKnownFields(service, rawFields);
  const request = { ...rawFields };
  await fillRequiredTab(service, request, ctx.io.env, ctx.client);
  const call = buildCall(service, request);
  const result = await ctx.client.call(call);
  return { result, columns };
}

/** 别名命令：默认字段 + 位置参数绑定 + flag → request。 */
function fieldsForAlias(spec: CliCommandSpec, invocation: Invocation): Record<string, unknown> {
  const fields: Record<string, unknown> = { ...(spec.defaults ?? {}) };
  (spec.positional ?? []).forEach((positional, index) => {
    const value = invocation.args[index];
    if (typeof value === 'string') fields[positional.field] = value;
  });
  return Object.assign(fields, optionFields(spec.service, invocation.options));
}

function aliasHandler(spec: CliCommandSpec): Handler {
  return (ctx, invocation) =>
    invokeService(ctx, spec.service, fieldsForAlias(spec, invocation), spec.columns);
}

/** 通用调用：pt call <service> --field value ... */
const callHandler: Handler = (ctx, invocation) => {
  const name = invocation.args[0];
  if (typeof name !== 'string' || !isServiceName(name)) {
    throw new InvalidCallError(`unknown service "${String(name)}"; run "pt help call" for the service list`);
  }
  return invokeService(ctx, name, optionFields(name, invocation.options));
};

const statusHandler: Handler = async (ctx, invocation) => {
  assertGlobalsOnly(invocation.options);
  return { result: await buildStatusSummary(ctx.client) };
};

const doctorHandler: Handler = async (ctx, invocation) => {
  assertGlobalsOnly(invocation.options);
  const { result, rc } = await runDoctor(ctx.client);
  return { result, exitCode: rc, columns: DOCTOR_COLUMNS };
};

/**
 * 包装 action：cac 传参形态是 (...positionals, options)，
 * 这里解析全局选项、装配上下文，再把结果交回统一处理器。
 */
function bindHandler(io: Io, handler: Handler, hooks?: RunHooks): (...raw: unknown[]) => Promise<CommandOutcome> {
  return (...raw: unknown[]) => {
    const options = (raw.length > 0 ? raw[raw.length - 1] : {}) as Record<string, unknown>;
    const args = raw.slice(0, Math.max(0, raw.length - 1));
    const globals = resolveGlobals(options, io.env);
    const client = createClient({
      endpoint: globals.endpoint,
      timeoutMs: globals.timeoutMs,
      fetch: io.fetch,
      ensureReachable: hooks?.ensureReachable,
    });
    return Promise.resolve(handler({ io, globals, client }, { args, options }));
  };
}

const SPECIAL_HANDLERS: Readonly<Record<string, Handler>> = {
  call: callHandler,
  status: statusHandler,
  doctor: doctorHandler,
};

/**
 * 构建 cac 程序：只负责命令匹配与原始选项解析；
 * 所有服务字段以 allowUnknownOptions 透传，交给协议规格校验。
 * 帮助系统不走 cac 内置输出（那是 console.info + 退出），由 app/help 接管。
 */
export function createProgram(io: Io, hooks?: RunHooks): CAC {
  const cli = cac('pt');
  registerGlobalOptions(cli, io.env);

  for (const spec of REGISTRY) {
    cli
      .command(rawNameOf(spec), spec.summary, { allowUnknownOptions: true })
      .action(bindHandler(io, aliasHandler(spec), hooks));
  }
  for (const spec of SPECIAL_COMMANDS) {
    const handler = SPECIAL_HANDLERS[spec.name];
    if (!handler) continue;
    cli
      .command(spec.rawName, spec.summary, { allowUnknownOptions: true })
      .action(bindHandler(io, handler, hooks));
  }
  return cli;
}
