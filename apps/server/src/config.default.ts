/**
 * 接收端默认配置 —— 从协议配置层引入，最低优先级。
 *
 * 任何用户配置文件或命令行 flag 都能逐字段覆盖；
 * 默认值集中在 @pagetap/protocol 的 DEFAULT_RECEIVER_CONFIG，三端共享语义。
 */
import { DEFAULT_RECEIVER_CONFIG } from '@pagetap/protocol';
import type { Config } from './config.js';

export const DEFAULT_CONFIG: Readonly<Omit<Config, 'help'>> = Object.freeze({
  ...DEFAULT_RECEIVER_CONFIG,
});
