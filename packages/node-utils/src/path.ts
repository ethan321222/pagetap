/**
 * 路径计算小工具：resolveDir 纯计算（node:path 是纯函数库）；
 * findPackageRoot 只探测 package.json 是否存在，不读内容。
 */
import path from 'node:path';
import { existsSync } from 'node:fs';

/** 目录路径解析：绝对路径原样用，相对路径按 root 拼接 */
export function resolveDir(dir: string, root: string): string {
  return path.isAbsolute(dir) ? dir : path.join(root, dir);
}

/**
 * 从 startDir 逐级向上找最近的 package.json 所在目录 = 项目根。
 *
 * 为什么不用 cwd：npm run 时 cwd 恰好是项目根，但用绝对路径从别处执行时
 * cwd 属于「那个地方」，向上找会认错家；从脚本自身位置向上找，
 * 永远找到拥有本脚本的那个项目，与执行位置无关。
 * 找到盘根还没有就抛错（说明起点放错了地方）。
 */
export function findPackageRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  for (;;) {
    if (existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error(`向上找不到 package.json（起点 ${startDir}）`);
    dir = parent;
  }
}
