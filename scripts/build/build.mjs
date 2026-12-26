#!/usr/bin/env node
/**
 * pt 单文件构建（Bun --compile）—— 把 scripts/build/entry.ts 编译成自包含 exe。
 *
 * 入口是检入仓库的 scripts/build/entry.ts（组合根），本脚本不再生成任何入口文件；
 * 开发态 scripts/build/dev.mjs 跑的是同一份入口，因此两边分派行为天然一致。
 *
 *   node scripts/build/build.mjs                    # 当前平台 → dist/pt/pt[.exe]
 *   node scripts/build/build.mjs --all              # 全部 5 个目标（npm run build:pt:all）
 *   node scripts/build/build.mjs --target bun-linux-x64
 *
 * 前置：本机有 bun（--compile 需要）；packages/* 的 dist 可用（缺失时自动 build）。
 * 交叉编译时 bun 会自动下载目标平台运行时（需要网络）。
 * 说明：仓库日常只实测 Windows 产物，其余目标保留命令供各平台本地构建与验证。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const ENTRY = path.join(HERE, 'entry.ts');
const OUT_DIR = path.join(ROOT, 'dist', 'pt');

/** 目标平台 → 产物文件名。Windows 产物固定叫 pt.exe，其余带平台后缀避免互相覆盖。 */
const TARGETS = Object.freeze({
  'bun-windows-x64': 'pt.exe',
  'bun-darwin-arm64': 'pt-darwin-arm64',
  'bun-darwin-x64': 'pt-darwin-x64',
  'bun-linux-x64': 'pt-linux-x64',
  'bun-linux-arm64': 'pt-linux-arm64',
});

const HOST_OS = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform];
const HOST_TARGET = HOST_OS ? `bun-${HOST_OS}-${process.arch}` : '';

/** 入口在编译期会解析到的 workspace 包（TS 源码直接进包，但它们的依赖是 dist）。 */
const REQUIRED_DIST = [
  'packages/protocol/dist',
  'packages/core/dist',
  'packages/archive/dist',
  'packages/node-utils/dist',
];

const HELP = `pt 单文件构建（Bun --compile）

用法:
  node scripts/build/build.mjs [--all] [--target <bun-target>]...

选项:
  --all                 编译全部 5 个目标
  --target <target>     指定目标（可重复）：${Object.keys(TARGETS).join(' | ')}
  -h, --help            显示本帮助

入口: ${path.relative(ROOT, ENTRY)}
默认: 当前平台 ${HOST_TARGET || '(unknown)'} → dist/pt/${TARGETS[HOST_TARGET] ?? 'pt-<target>'}
`;

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', cwd: ROOT, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} 退出码 ${result.status}`);
  }
}

function parseOptions(argv) {
  let all = false;
  const targets = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--all') {
      all = true;
    } else if (arg === '--target') {
      const value = argv[++i];
      if (!value) { console.error('--target 需要一个目标名'); process.exit(2); }
      targets.push(value);
    } else if (arg.startsWith('--target=')) {
      targets.push(arg.slice('--target='.length));
    } else if (arg === '-h' || arg === '--help') {
      process.stdout.write(HELP);
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}\n`);
      process.stderr.write(HELP);
      process.exit(2);
    }
  }
  const selected = all ? Object.keys(TARGETS) : (targets.length > 0 ? targets : [HOST_TARGET]);
  for (const target of selected) {
    if (!TARGETS[target]) {
      console.error(`未知目标: ${target}（可选: ${Object.keys(TARGETS).join(', ')}）`);
      process.exit(2);
    }
  }
  return selected;
}

function ensureBun() {
  const probe = spawnSync('bun', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) {
    throw new Error('未找到 bun；请先安装 Bun（https://bun.sh）再执行 build:pt');
  }
  return String(probe.stdout || '').trim();
}

function ensureWorkspaceDist() {
  const missing = REQUIRED_DIST.filter((rel) => !existsSync(path.join(ROOT, rel)));
  if (missing.length === 0) return;
  console.log(`[build-pt] 缺少构建产物 ${missing.join(', ')}，先执行 npm run build`);
  runCommand('npm', ['run', 'build'], { shell: process.platform === 'win32' });
}

function formatMb(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function main() {
  const targets = parseOptions(process.argv.slice(2));
  if (!existsSync(ENTRY)) throw new Error(`入口不存在: ${ENTRY}`);
  const bunVersion = ensureBun();
  ensureWorkspaceDist();

  mkdirSync(OUT_DIR, { recursive: true });
  console.log(`[build-pt] bun ${bunVersion}，入口 ${path.relative(ROOT, ENTRY)}`);

  const outputs = [];
  let ok = true;
  for (const target of targets) {
    const outfile = path.join(OUT_DIR, TARGETS[target]);
    console.log(`[build-pt] 编译 ${target} → ${path.relative(ROOT, outfile)}`);
    try {
      runCommand('bun', ['build', '--compile', '--minify', `--target=${target}`, '--outfile', outfile, ENTRY]);
      outputs.push({ target, outfile, size: statSync(outfile).size });
    } catch (err) {
      ok = false;
      console.error(`[build-pt] 失败 ${target}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log('\n[build-pt] 产物：');
  for (const { target, outfile, size } of outputs) {
    console.log(`  ${target.padEnd(18)} ${path.relative(ROOT, outfile).padEnd(32)} ${formatMb(size)}`);
  }
  if (!ok) process.exit(1);
}

try {
  main();
} catch (err) {
  console.error(`[build-pt] FATAL: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
