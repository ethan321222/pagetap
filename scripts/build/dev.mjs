#!/usr/bin/env node
/**
 * 开发态 pt 入口 —— 直接跑 scripts/build/entry.ts，与打包后的 exe 共用同一份分派逻辑。
 *
 *   node scripts/build/dev.mjs <argv...>     等价于 pt <argv...>
 *
 * 不做任何分派判断：server start/stop/logs 与 CLI 子命令全部由 entry.ts 决定。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const ENTRY = path.join(HERE, 'entry.ts');

const result = spawnSync(
  process.execPath,
  ['--import', 'tsx', ENTRY, ...process.argv.slice(2)],
  { stdio: 'inherit', cwd: ROOT },
);

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
