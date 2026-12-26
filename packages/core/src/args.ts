/**
 * CLI 命令行参数的纯函数工具：只解析传入的 argv，不读 process.argv 全局。
 * argv 约定为 process.argv.slice(2)（不含 node 和脚本路径）。
 */

/**
 * 取 `--flag value` 形式的值。
 *
 *   getFlagValue(['--topic', '19550517'], 'topic')            // '19550517'
 *   getFlagValue(['--topic'], 'topic', '默认')                // '默认'（后面没值）
 *   getFlagValue(['--force'], 'topic', '默认')                // '默认'（flag 不存在）
 *   getFlagValue(['--topic', '--force'], 'topic', '默认')      // '默认'（值被下一个 flag 占位）
 *
 * 有 fallback 时返回 string；无 fallback 缺失时返回 undefined。
 */
export function getFlagValue(argv: readonly string[], flag: string, fallback: string): string;
export function getFlagValue(argv: readonly string[], flag: string): string | undefined;
export function getFlagValue(argv: readonly string[], flag: string, fallback?: string): string | undefined {
  const i = argv.indexOf(`--${flag}`);
  const v = i >= 0 ? argv[i + 1] : undefined;
  return v && !v.startsWith('--') ? v : fallback;
}

/** 判断是否存在 `--flag`（布尔开关，如 --fresh / --dry） */
export function hasFlag(argv: readonly string[], flag: string): boolean {
  return argv.includes(`--${flag}`);
}
