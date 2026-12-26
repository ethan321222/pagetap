/**
 * @pagetap/cli 公共入口。
 *
 * 只依赖 @pagetap/protocol 与通用库；不 import 任何 apps/server 代码。
 * 宿主（bin.ts 或未来 pt.exe 的生成入口）只需调用 run(argv, io)。
 */

export { run, detectHelpRequest, stripLeadingSeparator } from './app/run.js';
export type { RunHooks } from './app/hooks.js';
export type { EnsureReachable } from './core/client.js';
export { renderHelp, type HelpTarget } from './app/help.js';
export { nodeIo, type Io } from './core/io.js';
export { suggestName } from './core/text.js';
