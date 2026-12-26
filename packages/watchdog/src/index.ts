/** @pagetap/watchdog 统一出口：子命令看门狗 + 命令行执行/编码小工具。 */
export { createWatchdog, createSimpleTroubleHandle } from './watchdog.js';
export type {
  Logger,
  TroubleAction,
  TroubleContext,
  TroubleStrategy,
  WatchdogOptions,
  WatchdogResult,
} from './watchdog.js';
export { buildCommand, prepareBatchEncoding, attachOutput } from './cmd.js';
export type { BuiltCommand } from './cmd.js';
