/** @pagetap/node-utils 统一出口：Node 侧路径、文件、进程、pid 锁、本地服务托管、循环、通知与配置加载小工具。 */
export { resolveDir, findPackageRoot } from './path.js';
export { userDataDir } from './app-dirs.js';
export type { UserDataDirOptions } from './app-dirs.js';
export { readLines } from './file.js';
export {
  isPidAlive, rssMb,
  listProcessesByCmd, listNamePids, listProcessTreePids, sumProcessCpu, sumProcessTreeCpu, killProcessTree,
} from './process.js';
export type { ProcessInfo } from './process.js';
export { acquireLock, releaseLock } from './lock.js';
export { ensureLocalService, stopLocalService, servicePaths } from './local-service.js';
export type {
  ServiceLayout, ServicePaths, EnsureServiceOptions, EnsureServiceResult,
  StopServiceOptions, StopServiceResult,
} from './local-service.js';
export { runLoopTask } from './loop.js';
export type { LoopCtx, LoopOptions, LoopResult, LoopHandle } from './loop.js';
export { createNotifier } from './notify.js';
export type { Notifier, NotifierOptions, NotifyOptions } from './notify.js';
export { createConfig } from './config.js';
export type { ConfigOptions, ConfigHandle } from './config.js';
