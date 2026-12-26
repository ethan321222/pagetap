#!/usr/bin/env node
/**
 * 进程入口 —— 唯一触碰 process 的地方（argv 传入、exitCode 写出）。
 * 业务编排全部在 app/run.ts，保持可测试、可被单文件 exe 复用。
 */
import { run } from './index.js';
import { nodeIo } from './core/io.js';

run(process.argv.slice(2), nodeIo()).then(
  (code) => { process.exitCode = code; },
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
