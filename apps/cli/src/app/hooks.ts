/**
 * 宿主注入点 —— CLI 只声明接口，由宿主（组合根 / 测试）实现。
 *
 * 缺省不传时 CLI 行为完全不变：连不上就是连不上，不重试、不拉起任何进程。
 * 这样 CLI 对「接收端是不是被托管的」保持无知，托管策略留在壳里。
 */

import type { EnsureReachable } from '../core/client.js';

export interface RunHooks {
  /** 连接被拒时的恢复钩子；返回 true 表示可重试一次原请求。 */
  ensureReachable?: EnsureReachable;
  /**
   * 宿主自有命令名，只参与「未知命令」的拼写建议。
   * CLI 不解析、不执行它们（例如壳的 server），只是让 `pt sever` 能提示到正确写法。
   */
  extraCommandNames?: readonly string[];
}
