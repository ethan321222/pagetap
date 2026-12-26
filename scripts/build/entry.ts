/**
 * pt 组合根 —— 全仓库唯一同时 import apps/server 与 apps/cli 的文件。
 *
 * 只做三件事，业务逻辑一律不在这里：
 *   1. argv 分派：`server <start|stop|logs>` 归壳，其余全部交给 apps/cli 的 run()；
 *   2. 壳自带命令与帮助片段（server 三个子命令、--no-autostart）；
 *   3. 给 CLI 注入「接收端未运行就后台拉起」的钩子（CLI 只认自己声明的接口，不知情）。
 *
 * 开发态：node --import tsx scripts/build/entry.ts <args>
 * 打包态：bun build --compile → dist/pt/pt.exe（与开发态跑的是同一份本文件）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HTTP_CALL_PATH } from '@pagetap/protocol';
import {
  ensureLocalService, servicePaths, stopLocalService, userDataDir,
  type EnsureServiceResult,
} from '@pagetap/node-utils';
import { parseArgs, HELP as RECEIVER_HELP } from '../../apps/server/src/config.ts';
import { startReceiver } from '../../apps/server/src/app.ts';
import { nodeIo, run, stripLeadingSeparator, suggestName, type RunHooks } from '../../apps/cli/src/index.ts';

/** 壳的运行时状态目录 = 平台 user data 目录（Windows %LOCALAPPDATA%\PageTap；macOS ~/Library/Application Support/PageTap；Linux $XDG_DATA_HOME/pagetap）。 */
const STATE_DIR = userDataDir({ appName: 'PageTap' });
const RECEIVER_NAME = 'receiver';
const PATHS = servicePaths({ name: RECEIVER_NAME, stateDir: STATE_DIR });
/** 记录接收端监听端点：stop 时向它发优雅停止请求（pid 文件里只有 pid，没有端口）。 */
const ENDPOINT_FILE = path.join(STATE_DIR, 'receiver.endpoint');
/** 后台子进程自身 cwd 固定在 STATE_DIR，但相对路径参数须按「敲命令时所在目录」解析，经此环境变量传下去。 */
const LAUNCH_CWD_ENV = 'PAGETAP_LAUNCH_CWD';
const SERVER_SUBCOMMANDS = ['start', 'stop', 'logs', 'help'] as const;

/**
 * 后台子进程标记：`pt server start --child` 表示「这次是真的去前台常驻跑接收端」，
 * 只给壳内部拉起子进程用，不在帮助里出现。
 */
const CHILD_FLAG = '--child';

/** 展示用：家目录缩写为 ~，路径统一正斜杠。 */
function displayPath(p: string): string {
  return p.replace(os.homedir(), '~').replace(/\\/g, '/');
}

const SERVER_HELP = `pt server —— 接收端管理

用法:
  pt server start       在后台启动接收端，就绪后立即返回
  pt server stop        停止接收端
  pt server logs        打开日志所在文件夹

说明:
  接收端已在运行时，start 不会重复启动。
  start 的选项与接收端配置项相同（pt server start --help 查看）。
  相对路径参数（--out、--config 等）按你敲命令时所在目录解析。
  数据目录: ${displayPath(STATE_DIR)}
  日志文件: ${displayPath(PATHS.logFile)}
`;

const SHELL_HELP = `
接收端管理:
  pt server start      后台启动接收端
  pt server stop       停止接收端
  pt server logs       打开日志所在文件夹
  --no-autostart       本次命令不自动拉起接收端（也可设 PAGETAP_NO_AUTOSTART=1）

自动拉起:
  直接 pt <command> 时若本机接收端未运行，pt 会在后台拉起它（日志 ${displayPath(
  PATHS.logFile,
)}），
  待就绪后重试原命令一次。仅当 --endpoint 指向本机回环地址且连接被拒时触发；非回环地址不触发。
`;

const RAW_ARGV = process.argv.slice(2);
const NO_AUTOSTART = RAW_ARGV.includes('--no-autostart');
// 开头的 `--` 是「选项到此为止」，与 CLI 的归一规则一致：`pt -- server stop` 等同 `pt server stop`。
const ARGV = stripLeadingSeparator(RAW_ARGV.filter((arg) => arg !== '--no-autostart'));

function isRootHelpRequest(args: readonly string[]): boolean {
  return args.length === 0
    || (args.length === 1 && (args[0] === 'help' || args[0] === '-h' || args[0] === '--help'));
}

function hasHelpFlag(args: readonly string[]): boolean {
  return args.includes('-h') || args.includes('--help');
}

// ── 自拉起：怎么把自己再跑一遍 ──────────────────────────────────────────

/** 开发态入口路径（node --import tsx entry.ts）；打包后 argv[1] 是 $bunfs 虚拟路径，不以 .ts 结尾。 */
const DEV_ENTRY = /\.(ts|mts)$/.test(process.argv[1] ?? '') ? process.argv[1]! : null;

/** 开发态 --import 的 tsx 入口：解析成绝对 file URL，子进程换到状态目录当 cwd 也能找到。 */
const TSX_IMPORT = (() => {
  if (!DEV_ENTRY) return 'tsx';
  try {
    return import.meta.resolve('tsx');
  } catch {
    return 'tsx';
  }
})();

/** 拉起一个「server start --child ...」子进程的命令行：开发态经 tsx 跑同一份 entry.ts，打包态直接再执行本 exe。 */
function launchSpec(serverArgs: string[]): { command: string; args: string[] } {
  if (DEV_ENTRY) {
    return { command: process.execPath, args: ['--import', TSX_IMPORT, DEV_ENTRY, ...serverArgs] };
  }
  return { command: process.execPath, args: serverArgs };
}

// ── 探活与后台启动 ──────────────────────────────────────────────────────

interface LocalTarget {
  host: string;
  port: number;
}

/** 只有 http + 回环地址 + 无路径前缀的 endpoint 才允许自动拉起；其余一律不碰。 */
function localTargetOf(endpoint: string): LocalTarget | null {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:') return null;
  if (url.pathname !== '/' && url.pathname !== '') return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (host !== '127.0.0.1' && host !== 'localhost' && host !== '::1') return null;
  const port = url.port ? Number(url.port) : 80;
  if (!Number.isInteger(port) || port <= 0) return null;
  return { host: host === 'localhost' ? '127.0.0.1' : host, port };
}

/** 由监听地址得到本机探活 URL（通配监听地址走回环）。 */
function probeEndpoint(host: string, port: number): string {
  let h = host;
  if (h === '0.0.0.0' || h === '::' || h === '[::]') h = '127.0.0.1';
  if (h.includes(':') && !h.startsWith('[')) h = `[${h}]`;
  return `http://${h}:${port}`;
}

/** 探活：向 /call 发 health，必须收到 PageTap 接收端的健康信封（避免把占用同端口的其他 HTTP 服务当成接收端）。 */
async function probeReceiver(endpoint: string, timeoutMs: number): Promise<boolean> {
  try {
    const response = await fetch(endpoint + HTTP_CALL_PATH, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'health', request: {} }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = await response.json() as { ok?: unknown; data?: { service?: unknown } };
    return body?.ok === true && body.data?.service === 'pagetap-receiver';
  } catch {
    return false;
  }
}

interface BackgroundStartResult {
  endpoint: string;
  result: EnsureServiceResult;
}

/** 记下接收端监听端点（供后续 stop 发优雅停止请求）；写失败不影响启停主流程。 */
function writeEndpointFile(endpoint: string): void {
  try {
    fs.writeFileSync(ENDPOINT_FILE, endpoint, 'utf8');
  } catch {
    /* 非致命：没有它 stop 会退回按 pid 强制终止 */
  }
}

/**
 * 在后台拉起接收端并等到就绪（已在跑则直接返回 already-ready）。
 *
 * 路径基准：相对路径参数（--out / --config / --count-script / --entity-state、./pt.config.json）
 * 按敲命令时所在目录 callerCwd 解析；默认采集目录是 user data 下的 captures，不随调用目录漂移。
 * 后台子进程自身 cwd 固定在 STATE_DIR，callerCwd 经环境变量传入，保证父子两次 parseArgs 一致。
 */
async function startReceiverInBackground(extraArgs: readonly string[], callerCwd = process.cwd()): Promise<BackgroundStartResult> {
  const cfg = parseArgs([...extraArgs], { cwd: callerCwd });
  const endpoint = probeEndpoint(cfg.host, cfg.port);
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const spec = launchSpec(['server', 'start', CHILD_FLAG, ...extraArgs]);
  const result = await ensureLocalService({
    name: RECEIVER_NAME,
    stateDir: STATE_DIR,
    probe: (timeoutMs) => probeReceiver(endpoint, timeoutMs),
    command: spec.command,
    args: spec.args,
    cwd: STATE_DIR,
    env: { ...process.env, [LAUNCH_CWD_ENV]: callerCwd },
  });
  if (result.status !== 'failed') writeEndpointFile(endpoint);
  return { endpoint, result };
}

function autostartEnabled(): boolean {
  return !NO_AUTOSTART && !process.env.PAGETAP_NO_AUTOSTART;
}

/** 由 CLI 在「连接被拒」时回调：只处理本机回环地址，其余返回 false 让 CLI 报原错。 */
async function ensureReceiver(endpoint: string): Promise<boolean> {
  const target = localTargetOf(endpoint);
  if (!target) return false;
  const listenArgs = ['--host', target.host, '--port', String(target.port)];
  process.stderr.write(`[pt] receiver is not running at ${endpoint}; starting it in the background (log: ${PATHS.logFile})\n`);
  let started: BackgroundStartResult;
  try {
    started = await startReceiverInBackground(listenArgs);
  } catch (err) {
    process.stderr.write(`[pt] failed to start receiver: ${err instanceof Error ? err.message : String(err)}\n`);
    return false;
  }
  if (started.result.status === 'failed') {
    process.stderr.write(`[pt] failed to start receiver: ${started.result.detail ?? 'unknown error'}\n`);
    return false;
  }
  if (started.result.status === 'started') process.stderr.write(`[pt] receiver started (pid ${started.result.pid ?? '?'})\n`);
  return true;
}

/** 壳自有命令名：分派用，也交给 CLI 做拼写建议。 */
const SHELL_COMMANDS = ['server'] as const;

// ── server 子命令 ───────────────────────────────────────────────────────

/** `pt server start`：后台启动接收端；带 CHILD_FLAG 时是子进程本体，前台常驻跑接收端。 */
async function runServerStart(args: string[]): Promise<number> {
  const isChild = args.includes(CHILD_FLAG);
  const rest = args.filter((arg) => arg !== CHILD_FLAG);

  if (isChild) {
    // 父进程把「敲命令时所在目录」经环境变量传下来；子进程自身 cwd 固定在 STATE_DIR。
    const callerCwd = process.env[LAUNCH_CWD_ENV] || STATE_DIR;
    let cfg;
    try {
      cfg = parseArgs(rest, { cwd: callerCwd });
    } catch (err) {
      process.stderr.write(`pt server start: ${err instanceof Error ? err.message : String(err)}\n`);
      return 2;
    }
    const receiver = await startReceiver(cfg);
    let closing = false;
    const shutdown = (): void => {
      if (closing) return;
      closing = true;
      void receiver.close().finally(() => process.exit(0));
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    // 等 /shutdown 或信号触发的关闭完成（刷盘、关服务）后退出进程。
    await receiver.closed;
    process.exit(0);
  }

  if (hasHelpFlag(rest)) {
    process.stdout.write(RECEIVER_HELP);
    return 0;
  }

  let started: BackgroundStartResult;
  try {
    started = await startReceiverInBackground(rest);
  } catch (err) {
    process.stderr.write(`pt server start: ${err instanceof Error ? err.message : String(err)}\n`);
    return 2;
  }
  const { endpoint, result } = started;
  if (result.status === 'failed') {
    process.stderr.write(`pt server start: receiver did not become ready (${result.detail ?? 'unknown error'})\n`);
    return 1;
  }
  if (result.status === 'already-ready') {
    process.stdout.write(`receiver already running at ${endpoint}\n`);
  } else {
    process.stdout.write(`receiver started at ${endpoint} (pid ${result.pid ?? '?'})\nlog: ${PATHS.logFile}\n`);
  }
  return 0;
}

/** 通知已记录的接收端端点优雅退出（POST /shutdown）；返回 true 表示请求已送达（会等它自行退出）。 */
async function requestReceiverStop(): Promise<boolean> {
  let endpoint = '';
  try {
    endpoint = fs.readFileSync(ENDPOINT_FILE, 'utf8').trim();
  } catch {
    return false;
  }
  if (!endpoint) return false;
  try {
    const res = await fetch(endpoint + '/shutdown', {
      method: 'POST',
      headers: { 'x-pagetap-shutdown': '1' },
      signal: AbortSignal.timeout(800),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** `pt server stop`：先尝试优雅停止，失败退回按 pid 终止。 */
async function runServerStop(args: string[]): Promise<number> {
  if (hasHelpFlag(args)) {
    process.stdout.write(SERVER_HELP);
    return 0;
  }
  if (args.length > 0) {
    process.stderr.write(`pt server stop: unexpected argument "${args[0]}"\n`);
    return 2;
  }
  const result = await stopLocalService({
    name: RECEIVER_NAME,
    stateDir: STATE_DIR,
    requestStop: requestReceiverStop,
  });
  if (result.status !== 'failed') fs.rmSync(ENDPOINT_FILE, { force: true });
  (result.status === 'failed' ? process.stderr : process.stdout).write(`${result.detail}\n`);
  return result.status === 'failed' ? 1 : 0;
}

/** 打开日志所在文件夹要执行的系统命令：Windows 选中日志文件，其他平台打开目录。 */
function openFolderSpec(logExists: boolean): { command: string; args: string[] } {
  if (process.platform === 'win32') {
    return { command: 'explorer.exe', args: logExists ? [`/select,${PATHS.logFile}`] : [STATE_DIR] };
  }
  if (process.platform === 'darwin') {
    return { command: 'open', args: logExists ? ['-R', PATHS.logFile] : [STATE_DIR] };
  }
  return { command: 'xdg-open', args: [STATE_DIR] };
}

/** `pt server logs`：打开日志所在文件夹。 */
async function runServerLogs(args: string[]): Promise<number> {
  if (hasHelpFlag(args)) {
    process.stdout.write(SERVER_HELP);
    return 0;
  }
  if (args.length > 0) {
    process.stderr.write(`pt server logs: unexpected argument "${args[0]}"\n`);
    return 2;
  }
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const logExists = fs.existsSync(PATHS.logFile);
  const spec = openFolderSpec(logExists);
  const child = spawn(spec.command, spec.args, { detached: true, stdio: 'ignore' });
  // 等 spawn 结果：系统命令起不来（如 PATH 丢 / 无 explorer）时如实报错，不再先返回 0。
  const spawnError = await new Promise<Error | null>((resolve) => {
    child.once('error', (err) => resolve(err));
    child.once('spawn', () => resolve(null));
  });
  if (spawnError) {
    process.stderr.write(`pt server logs: cannot open folder: ${spawnError.message}\n`);
    return 1;
  }
  child.unref();
  process.stdout.write(`log folder: ${STATE_DIR}\n`);
  return 0;
}

async function runServer(args: string[]): Promise<number> {
  const sub = args[0];
  if (sub === undefined || sub === 'help' || hasHelpFlag([sub])) {
    process.stdout.write(SERVER_HELP);
    return 0;
  }
  if (sub === 'start') return await runServerStart(args.slice(1));
  if (sub === 'stop') return await runServerStop(args.slice(1));
  if (sub === 'logs') return await runServerLogs(args.slice(1));
  const suggestion = suggestName(sub, SERVER_SUBCOMMANDS);
  process.stderr.write(suggestion
    ? `pt server: unknown subcommand "${sub}"; did you mean "${suggestion}"?\n`
    : `pt server: unknown subcommand "${sub}"; try "pt server --help"\n`);
  return 2;
}

// ── 入口 ────────────────────────────────────────────────────────────────

async function main(): Promise<number> {
  const head = ARGV[0];

  if (head === 'server') return await runServer(ARGV.slice(1));
  if (head === 'help' && ARGV[1] === 'server') {
    process.stdout.write(SERVER_HELP);
    return 0;
  }

  // extraCommandNames 只用于未知命令的拼写建议（如 `pt sever` → 提示 `server`），CLI 不解析它们。
  const hooks: RunHooks = {
    extraCommandNames: SHELL_COMMANDS,
    ...(autostartEnabled() ? { ensureReachable: ensureReceiver } : {}),
  };
  const code = await run(ARGV, nodeIo(), hooks);
  // 根帮助由 CLI 负责生成；壳自己的入口只在根帮助末尾追加一段，不改 CLI 文本。
  if (code === 0 && isRootHelpRequest(ARGV)) process.stdout.write(SHELL_HELP);
  return code;
}

try {
  process.exitCode = await main();
} catch (err) {
  process.stderr.write(`pt: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}
