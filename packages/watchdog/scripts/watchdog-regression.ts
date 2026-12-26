/**
 * @pagetap/watchdog 看门狗与命令行工具回归。
 *
 *   npm run test -w @pagetap/watchdog
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWatchdog, buildCommand, prepareBatchEncoding } from '../src/index.js';

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function main(): Promise<void> {
  // 正常跑完
  const ok = await createWatchdog({ command: [process.execPath, '-e', 'console.log("hello")'] }).run();
  check('watchdog 正常收工 done', ok.outcome === 'done' && ok.attempts === 1);

  // 输出命中 troublePatterns → 停（无 onTrouble）
  const troubled = await createWatchdog({
    command: [process.execPath, '-e', 'console.error("boom")'],
    troublePatterns: [/boom/],
  }).run();
  check('watchdog troublePatterns 命中即停',
    troubled.outcome === 'stopped' && /boom/.test(troubled.why ?? ''));

  // 非零退出码 → 停
  const exited = await createWatchdog({ command: [process.execPath, '-e', 'process.exit(3)'] }).run();
  check('watchdog 非零退出码即停', exited.outcome === 'stopped' && exited.code === 3);

  // donePatterns 压过退出码
  const doneByPattern = await createWatchdog({
    command: [process.execPath, '-e', 'console.log("DONE_MARK"); process.exit(1)'],
    donePatterns: [/DONE_MARK/],
  }).run();
  check('watchdog donePatterns 压过退出码', doneByPattern.outcome === 'done');

  // onTrouble retry 到硬顶
  let attempts = 0;
  const retried = await createWatchdog({
    command: [process.execPath, '-e', 'process.exit(1)'],
    maxAttempts: 3,
    onTrouble: async () => {
      attempts++;
      return 'retry';
    },
  }).run();
  check('watchdog onTrouble retry 到硬顶',
    retried.outcome === 'stopped' && attempts === 3 && retried.attempts === 3);

  // buildCommand 分派
  const jsCmd = buildCommand('x.js', ['a']);
  check('buildCommand .js → node', jsCmd.command[0] === process.execPath);
  let badExt = false;
  try { buildCommand('x.unknown', []); } catch { badExt = true; }
  check('buildCommand 未知后缀抛错', badExt);

  // prepareBatchEncoding 纯 ASCII 不转码
  const tmp = path.join(os.tmpdir(), `pagetap-watchdog-${process.pid}-${Date.now()}.cmd`);
  try {
    fs.writeFileSync(tmp, 'echo hi\r\n', 'utf8');
    const prep = prepareBatchEncoding(tmp);
    check('prepareBatchEncoding 纯 ASCII 不转码', prep.transcoded === false && prep.path === tmp);
  } finally {
    fs.rmSync(tmp, { force: true });
  }

  console.log(`结果：${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
