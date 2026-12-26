/**
 * 按各平台惯例解析应用的 user data 目录（纯 Node，无第三方依赖）。
 *
 * 映射：
 *   win32   %LOCALAPPDATA%\<AppName>（变量缺失时退化为 <home>\AppData\Local\<AppName>）
 *   darwin  ~/Library/Application Support/<AppName>
 *   linux   $XDG_DATA_HOME/<app>（未设置或不是绝对路径时退化为 ~/.local/share/<app>）
 *
 * Windows 取 Local 而不是 Roaming：pid / 日志 / 采集数据都是本机状态，
 * 跟随漫游账户同步到别的机器没有意义。Linux 目录名默认取应用名小写。
 */
import os from 'node:os';
import path from 'node:path';

export interface UserDataDirOptions {
  /** 应用显示名（Windows / macOS 的目录名）；Linux 目录名默认取其小写。 */
  appName: string;
  /** 覆盖 Linux 使用的目录名（默认 appName.toLowerCase()）。 */
  linuxName?: string;
  /** 覆盖平台（测试用）；默认 process.platform。 */
  platform?: NodeJS.Platform;
  /** 覆盖环境变量（测试用）；默认 process.env。 */
  env?: NodeJS.ProcessEnv;
  /** 覆盖家目录（测试用）；默认 os.homedir()。 */
  home?: string;
}

/** 当前平台的 user data 目录（不保证已存在，调用方按需 mkdir）。 */
export function userDataDir(options: UserDataDirOptions): string {
  const { appName } = options;
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const home = options.home ?? os.homedir();

  if (platform === 'win32') {
    const base = env.LOCALAPPDATA?.trim() || path.join(home, 'AppData', 'Local');
    return path.join(base, appName);
  }
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', appName);
  }
  // XDG 规范：XDG_DATA_HOME 必须是绝对路径，否则视为未设置
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && path.isAbsolute(xdg) ? xdg : path.join(home, '.local', 'share');
  return path.join(base, options.linuxName ?? appName.toLowerCase());
}
