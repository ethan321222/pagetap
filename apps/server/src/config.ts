/** 本地接收端的配置：配置文件候选链 + 环境变量 + 命令行覆盖。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { userDataDir } from '@pagetap/node-utils';
import { DEFAULT_CONFIG } from './config.default.js';
import type { ReceiverConfig } from '@pagetap/protocol';

/** 本包目录（config.ts 在 src/ 下）。仅开发态存在真实 package.json；打包进 exe 后指向 $bunfs 内部路径。 */
const PKG_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const IS_DEV_PKG = fs.existsSync(path.join(PKG_DIR, 'package.json'));

/** 平台 user data 根目录：Windows %LOCALAPPDATA%\PageTap；macOS ~/Library/Application Support/PageTap；Linux $XDG_DATA_HOME/pagetap。 */
export const USER_DATA_DIR = userDataDir({ appName: 'PageTap' });

/** 默认采集落盘目录（user data 下，不随 cwd 漂移）。 */
export const DEFAULT_OUT_DIR = path.join(USER_DATA_DIR, 'captures');
/** 用户级配置文件（随 user data 根走，不再用 ~/.pagetap）。 */
export const USER_CONFIG_FILE = path.join(USER_DATA_DIR, 'config.json');

export interface Config extends ReceiverConfig {
  help: boolean;
}

export interface ParseOptions {
  /** 解析配置时视为「当前目录」的路径（读 ./pt.config.json、解析相对路径）；默认 process.cwd()。 */
  cwd?: string;
}

export const HELP = `PageTap receiver - zero-dependency local WebSocket receiver

Usage:
  pt server start [options]
  node --import tsx src/index.ts [options]

Options:
  --host <ip>        Bind address (default: 127.0.0.1)
  --port <n>         Port (default: 17890)
  --path <path>      WebSocket path (default: /pagetap)
  --out <dir>        Capture directory (default: <user data dir>/captures)
  --token <str>      Optional shared token; extension must send the same value
  --forward-url <url>   Also POST sanitized CaptureRecord batches to this URL
  --no-body          Do not write bodies at all, URL log only
  --no-urls          Do not print or log bodyless URLs
  --ring-size <n>    Records kept in the GET /records memory ring (default: 10000)
  --ring-body-mb <n> Max MB of body text kept in the ring; oldest bodies are
                     dropped first, metadata always kept (default: 1024; 0 = no bodies)
  --count-script <file>  Optional .mjs exporting count(url, bodyText) -> number|null.
                     Counts domain entities (e.g. answers) in each captured body.
                     Exposed as entityCount in GET /record-states. Server stays
                     site-agnostic; the script defines what an entity is.
  --entity-state <file>  Optional JSON file persisting entity counts across restarts.
                     Dedupes by tabId+url so a restarted server resumes from the
                     last count instead of resetting to 0. Requires --count-script.
  --verbose          Print every persisted record
  --debug            Verbose per-record diagnostics for the whole chain
  --quiet            Suppress all console output
  --config <file>    Explicit config file (highest config precedence)
  -h, --help         Show this help

Config precedence (first existing file, fields override defaults):
  --config <file> > $PAGETAP_CONFIG > ./pt.config.json (project)
  > <user data dir>/config.json (user) > <pkg>/config.json (dev only)
  > config.default.ts (built-in defaults)
  Command-line flags always override the config file.
  Relative paths passed on the command line (--out, --config, --count-script,
  --entity-state) are resolved against the directory you run the command from.
  Relative "out" in a config file is resolved against that file's directory.
  Default "out" is <user data dir>/captures.

User data dir (per platform):
  Windows  %LOCALAPPDATA%\\PageTap
  macOS    ~/Library/Application Support/PageTap
  Linux    $XDG_DATA_HOME/pagetap (default ~/.local/share/pagetap)
  (this build: ${USER_DATA_DIR})

Output layout (same URL overwrites its one file):
  <out>/<YYYY-MM-DD>/<host>/<parent-segs...>/<last-seg>[_query].txt
                                     one RAW HTTP message per file: request
                                     line + headers, response line + headers,
                                     then the verbatim body. last URL path
                                     segment is the file name; query encoded.
  <out>/<YYYY-MM-DD>/urls.log        bodyless records (metadata / skipped / no-body)
`;

interface FileConfig {
  out?: string;
  forwardUrl?: string;
}
interface LoadedFileConfig {
  data: FileConfig;
  /** 配置文件所在目录；out 的相对路径按它解析。 */
  baseDir: string;
  file: string;
}

/** 从 argv 中提取 --config <file> / --config=<file>；缺值直接报错（不静默退回默认配置）。 */
function getExplicitConfigArg(argv: string[]): string {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--config') {
      const v = argv[i + 1];
      if (v === undefined || v === '' || v.startsWith('--')) throw new Error('missing value for --config');
      return v;
    }
    if (a.startsWith('--config=')) {
      const v = a.slice('--config='.length);
      if (v === '') throw new Error('missing value for --config');
      return v;
    }
  }
  return '';
}

/**
 * 配置文件候选链（取第一个存在的文件，逐字段覆盖 config.default.ts）：
 *   --config <file> > $PAGETAP_CONFIG > ./pt.config.json（项目级）
 *   > <user data>/config.json（用户级）> <pkg>/config.json（仅开发态）
 * 默认的 config.default.ts 永远垫底，任何用户配置文件都能覆盖它。
 * 打包成 pt.exe 后 import.meta.url 指向 $bunfs，PKG_DIR 不存在，自动跳过开发态项。
 */
function loadFileConfig(argv: string[], cwd: string): LoadedFileConfig {
  const explicit = getExplicitConfigArg(argv) || process.env.PAGETAP_CONFIG || '';
  let file = '';
  if (explicit) {
    // 显式指定（--config / $PAGETAP_CONFIG）就是唯一来源：不存在直接报错，不回退到别的候选
    file = path.resolve(cwd, explicit);
    if (!fs.existsSync(file)) throw new Error(`config file not found: ${explicit}`);
  } else {
    const candidates = [
      path.join(cwd, 'pt.config.json'),
      USER_CONFIG_FILE,
      ...(IS_DEV_PKG ? [path.join(PKG_DIR, 'config.json')] : []),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) { file = c; break; }
    }
  }
  if (!file) {
    return { data: {}, baseDir: cwd, file: '' };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as FileConfig;
    return {
      data: parsed && typeof parsed === 'object' ? parsed : {},
      baseDir: path.dirname(file),
      file,
    };
  } catch (e) {
    throw new Error(`config 文件解析失败（${file}）：${e instanceof Error ? e.message : String(e)}`);
  }
}

export function parseArgs(argv: string[], options: ParseOptions = {}): Config {
  const cwd = options.cwd ?? process.cwd();
  const loaded = loadFileConfig(argv, cwd);
  const fileCfg = loaded.data;
  const cfg: Config = {
    ...DEFAULT_CONFIG,
    // 配置文件里的 out 相对路径按配置文件所在目录解析；未配置时落在 user data 的 captures 下（不随 cwd 漂移）
    outDir: fileCfg.out
      ? path.resolve(loaded.baseDir, fileCfg.out)
      : DEFAULT_OUT_DIR,
    forwardUrl: fileCfg.forwardUrl ?? DEFAULT_CONFIG.forwardUrl,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    let key = argv[i]!;
    let inline: string | undefined;
    const eq = key.indexOf('=');
    if (key.startsWith('--') && eq > 2) {
      inline = key.slice(eq + 1);
      key = key.slice(0, eq);
    }
    /** 取选项值；缺值（没有下一个参数 / 下一个是选项 / `--key=` 空值）一律报错，不静默取默认。 */
    const value = (name: string): string => {
      if (inline !== undefined) {
        if (inline === '') throw new Error(`missing value for ${name}`);
        return inline;
      }
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`missing value for ${name}`);
      i++;
      return next;
    };
    const positiveInt = (name: string, min: number, max: number): number => {
      const raw = value(name);
      const n = Number(raw);
      if (!/^\d+$/.test(raw) || !Number.isInteger(n) || n < min || n > max) {
        throw new Error(`invalid ${name}: ${raw} (expected integer ${min}-${max})`);
      }
      return n;
    };

    switch (key) {
      case '-h':
      case '--help': cfg.help = true; break;
      case '--host': cfg.host = value('--host'); break;
      case '--port': cfg.port = positiveInt('--port', 1, 65535); break;
      case '--path': cfg.path = value('--path'); break;
      case '--out': cfg.outDir = path.resolve(cwd, value('--out')); break;
      case '--token': cfg.token = value('--token'); break;
      case '--forward-url': cfg.forwardUrl = value('--forward-url'); break;
      case '--no-body': cfg.storeBody = false; break;
      case '--no-urls': cfg.logUrls = false; break;
      case '--count-script': cfg.countScript = path.resolve(cwd, value('--count-script')); break;
      case '--entity-state': cfg.entityStateFile = path.resolve(cwd, value('--entity-state')); break;
      case '--ring-size': cfg.ringSize = positiveInt('--ring-size', 1, Number.MAX_SAFE_INTEGER); break;
      // 0 是有意义的值（= 不保留 body），所以下限是 0。
      case '--ring-body-mb': cfg.ringBodyMb = positiveInt('--ring-body-mb', 0, Number.MAX_SAFE_INTEGER); break;
      case '--verbose': cfg.verbose = true; break;
      case '--debug': cfg.debug = true; break;
      case '--quiet': cfg.quiet = true; break;
      // 文件已在 loadFileConfig 解析过；这里只是消费掉选项值（`--config <file>` / `--config=<file>`）。
      case '--config': void value('--config'); break;
      default: throw new Error(`unknown option: ${key}`);
    }
  }

  if (!cfg.path.startsWith('/')) cfg.path = '/' + cfg.path;
  return cfg;
}
