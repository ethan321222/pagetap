/**
 * run(argv, io) —— 业务入口：帮助拦截 → 命令分派 → 渲染 → 退出码。
 *
 * 不读 process.argv、不 console、不 process.exit：全部经 io 注入，
 * 因此既能被 bin.ts 调用，也能被 pt.exe 的生成入口与回归脚本直接调用。
 */

import { InvalidCallError, PROTOCOL_VERSION, SERVICE_NAMES, ServiceError, serializeError } from '@pagetap/protocol';
import { createProgram, type CommandOutcome } from './commands.js';
import type { RunHooks } from './hooks.js';
import { renderHelp, type HelpTarget } from './help.js';
import { CLI_COMMAND_NAMES } from './registry.js';
import { nodeIo, type Io } from '../core/io.js';
import { suggestName } from '../core/text.js';
import { renderData, renderEnvelope, renderError } from '../core/render.js';

const HELP_FLAGS = new Set(['-h', '--help']);
const VERSION_FLAGS = new Set(['-v', '--version', 'version']);

/** 开头的 `--` 只是「选项到此为止」，不改变命令分派：`pt -- read` 等同 `pt read`。 */
export function stripLeadingSeparator(argv: readonly string[]): string[] {
  let start = 0;
  while (start < argv.length && argv[start] === '--') start++;
  return argv.slice(start);
}

/** 把任意异常归一为 ServiceError：cac 的用法错误（CACError）属于调用参数错误。 */
function toServiceError(err: unknown): ServiceError {
  if (err instanceof ServiceError) return err;
  if (err instanceof Error && err.name === 'CACError') return new InvalidCallError(err.message);
  return ServiceError.from(err);
}

/** 判断这次调用是不是在请求帮助，以及帮谁。 */
export function detectHelpRequest(argv: readonly string[]): HelpTarget | null {
  const head = argv[0];
  if (head === 'help') {
    const rest = argv.slice(1);
    if (rest.length === 0) return { kind: 'root' };
    if (rest[0] === 'call') return { kind: 'service', service: rest[1] };
    return { kind: 'command', name: rest[0] ?? '' };
  }
  if (!argv.some((token) => HELP_FLAGS.has(token))) return null;
  if (!head || head.startsWith('-')) return { kind: 'root' };
  if (head === 'call') {
    const candidate = argv[1];
    return { kind: 'service', service: candidate && !candidate.startsWith('-') ? candidate : undefined };
  }
  return { kind: 'command', name: head };
}

function exitCodeOf(outcome: CommandOutcome): number {
  if (outcome.exitCode !== undefined) return outcome.exitCode;
  if (outcome.result.ok) return 0;
  return outcome.result.error.name === 'invalid_call' ? 2 : 1;
}

/** 帮助目标是否合法：未知命令 / 未知服务要报错并给拼写建议，而不是静默打印根帮助。 */
function validateHelpTarget(target: HelpTarget, hooks?: RunHooks): InvalidCallError | null {
  if (target.kind === 'command') {
    const candidates = [...CLI_COMMAND_NAMES, ...(hooks?.extraCommandNames ?? [])];
    if (candidates.includes(target.name)) return null;
    const suggestion = suggestName(target.name, candidates);
    return new InvalidCallError(suggestion
      ? `unknown command "${target.name}"; did you mean "${suggestion}"?`
      : `unknown command "${target.name}"; run "pt --help"`);
  }
  if (target.kind === 'service' && target.service !== undefined) {
    if ((SERVICE_NAMES as readonly string[]).includes(target.service)) return null;
    const suggestion = suggestName(target.service, SERVICE_NAMES);
    return new InvalidCallError(suggestion
      ? `unknown service "${target.service}"; did you mean "${suggestion}"?`
      : `unknown service "${target.service}"; run "pt call --help"`);
  }
  return null;
}

/** CLI 主流程：返回进程退出码（0 成功 / 1 服务或传输错误 / 2 调用参数错误）。 */
export async function run(argv: string[], io: Io = nodeIo(), hooks?: RunHooks): Promise<number> {
  const args = stripLeadingSeparator(argv);
  if (args.length === 0) {
    io.out(renderHelp({ kind: 'root' }));
    return 0;
  }
  // 版本查询：pt --version / pt -v / pt version（不读配置、不发请求）
  if (args.length === 1 && VERSION_FLAGS.has(args[0]!)) {
    io.out(`pt ${PROTOCOL_VERSION}\n`);
    return 0;
  }
  const helpTarget = detectHelpRequest(args);
  if (helpTarget) {
    const invalid = validateHelpTarget(helpTarget, hooks);
    if (invalid) {
      io.err(renderError(serializeError(invalid)));
      return 2;
    }
    io.out(renderHelp(helpTarget));
    return 0;
  }

  const cli = createProgram(io, hooks);
  let outcome: CommandOutcome;
  try {
    // cac.parse 期望完整的 [node, bin, ...args]，内部会 slice(2)。
    cli.parse(['node', 'pt', ...args], { run: false });
    if (!cli.matchedCommand) {
      const name = cli.args[0];
      if (!name) throw new InvalidCallError('missing command; run "pt --help"');
      const candidates = hooks?.extraCommandNames
        ? [...CLI_COMMAND_NAMES, ...hooks.extraCommandNames]
        : CLI_COMMAND_NAMES;
      const suggestion = suggestName(name, candidates);
      throw new InvalidCallError(suggestion
        ? `unknown command "${name}"; did you mean "${suggestion}"?`
        : `unknown command "${name}"; run "pt --help"`);
    }
    const returned: unknown = await cli.runMatchedCommand();
    if (!returned || typeof returned !== 'object' || !('result' in returned)) {
      throw new InvalidCallError('command produced no outcome');
    }
    outcome = returned as CommandOutcome;
  } catch (err) {
    outcome = { result: { ok: false, error: serializeError(toServiceError(err)) } };
  }

  const pretty = cli.options.pretty === true;
  const envelope = cli.options.envelope === true;
  const { result } = outcome;

  if (result.ok) {
    io.out(envelope
      ? renderEnvelope(result)
      : renderData(result.data, { pretty, columns: outcome.columns }));
  } else {
    io.err(envelope ? renderEnvelope(result) : renderError(result.error));
  }
  return exitCodeOf(outcome);
}
