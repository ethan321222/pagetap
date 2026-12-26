/**
 * @pagetap/logger 回归。
 *
 *   npm run test -w @pagetap/logger
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLogger, getLogDir, getLogger, shutdownLogger, log } from '../src/index.js';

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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-logger-'));

try {
  const dir1 = initLogger({ dir: 'logs', console: false, name: 'reg' }, root);
  check('initLogger 返回绝对日志目录并已创建',
    dir1 === path.join(root, 'logs') && fs.existsSync(dir1));
  check('getLogDir 与 initLogger 返回一致', getLogDir() === dir1);

  const dir2 = initLogger({ dir: 'other', name: 'changed' }, root);
  check('initLogger 幂等，第二次返回首次结果', dir2 === dir1 && !fs.existsSync(path.join(root, 'other')));

  const l = getLogger('reg');
  check('getLogger 返回带分级方法的 logger',
    typeof l.info === 'function' && typeof l.warn === 'function' && typeof l.error === 'function');
  check('默认导出 log 可用', typeof log.info === 'function');

  l.info('LOGGER-INFO-MARKER');
  l.debug('LOGGER-DEBUG-MARKER'); // 默认 level=info，debug 不该落盘
  await shutdownLogger();

  const files = fs.existsSync(dir1) ? fs.readdirSync(dir1) : [];
  check('按日轮转文件名 <name>.<yyyy-MM-dd>.log',
    files.some((f) => /^reg\.\d{4}-\d{2}-\d{2}\.log$/.test(f)), files.join(','));

  const content = files.map((f) => fs.readFileSync(path.join(dir1, f), 'utf8')).join('');
  check('info 落盘且带时间戳与级别',
    content.includes('LOGGER-INFO-MARKER') && /\[INFO\] LOGGER-INFO-MARKER/.test(content));
  check('低于配置级别的 debug 不落盘', !content.includes('LOGGER-DEBUG-MARKER'));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`结果：${pass} 通过 / ${fail} 失败`);
if (fail > 0) process.exitCode = 1;
