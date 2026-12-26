/**
 * 进程小工具：
 *  - isPidAlive / rssMb —— 纯 Node，跨平台；
 *  - listProcessesByCmd / listNamePids / listProcessTreePids / sumProcessCpu /
 *    sumProcessTreeCpu / killProcessTree —— Windows（PowerShell / taskkill 实现）。
 */
import { execFileSync } from 'node:child_process';

/**
 * 判断进程是否存活：向 pid 发信号 0。
 * 信号 0 不真正投递，只做「存在 + 权限」探测——不杀进程、不打扰对方。
 * ESRCH（不存在）/ EPERM（存在但无权限）都返回 false（无权限说明进程在，但接管不了）。
 */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 当前进程常驻内存（RSS），单位 MB（四舍五入） */
export function rssMb(): number {
  return Math.round(process.memoryUsage().rss / 1024 / 1024);
}

/** 进程条目（Win32_Process 快照） */
export interface ProcessInfo {
  pid: number;
  ppid: number;
  startedAt: Date;
  cmd: string;
}

/** 跑一段 PowerShell，取标准输出（已 trim）；失败抛给调用方自己兜 */
function powershell(script: string, timeoutMs: number): string {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: timeoutMs,
  }).trim();
}

/**
 * 按命令行指纹找进程：cmd 含 pattern 即命中（字符串=子串，RegExp=正则）。
 * 同一次 fork 的壳/子进程双双命中时默认只留最外层——按命令行找「一个实例」时，
 * 壳和它 fork 的子进程命令行往往都含指纹，留根才是「一个实例」。
 * 要全部命中（如多进程：每个进程都独立干活，不是壳/子重复证据）传 { outermost: false }。
 * Windows：Get-CimInstance Win32_Process。opts.name 可先按进程名收窄（如 'node.exe'）。
 */
export function listProcessesByCmd(
  pattern: string | RegExp,
  opts?: { name?: string; outermost?: boolean },
): ProcessInfo[] {
  const name = opts?.name?.replace(/'/g, "''");
  const filter = name ? ` -Filter "Name='${name}'"` : '';
  // g/y 会推进 lastIndex 导致 test 结果不稳定，剥掉（只看命中与否）
  const re = typeof pattern === 'string' ? null : new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, ''));
  const hit = (cmd: string): boolean => (re ? re.test(cmd) : cmd.includes(pattern as string));
  let raw = '';
  try {
    raw = powershell(`$ErrorActionPreference='SilentlyContinue'
Get-CimInstance Win32_Process${filter} |
  Select-Object @{n='pid';e={$_.ProcessId}}, @{n='ppid';e={$_.ParentProcessId}}, @{n='start';e={$_.CreationDate.ToString('yyyy-MM-ddTHH:mm:ss')}}, @{n='cmd';e={$_.CommandLine}} |
  ConvertTo-Json -Compress`, 25000);
  } catch {
    return [];
  }
  if (!raw) return [];
  let arr: unknown;
  try {
    arr = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = (Array.isArray(arr) ? arr : [arr]) as Array<Record<string, unknown>>;
  const all: ProcessInfo[] = list
    .map((p) => ({
      pid: Number(p.pid),
      ppid: Number(p.ppid ?? 0),
      startedAt: new Date(String(p.start ?? '').replace(' ', 'T')),
      cmd: String(p.cmd ?? ''),
    }))
    .filter((p) => Number.isFinite(p.pid));
  const matched = all.filter((p) => hit(p.cmd));
  if (opts?.outermost === false) return matched;
  const roots = new Set(matched.map((p) => p.pid));
  return matched.filter((p) => !roots.has(p.ppid));
}

/**
 * 按进程名找全部 pid（不过滤命令行，如 'node.exe'）。
 * Windows。
 */
export function listNamePids(name: string): number[] {
  return listProcessesByCmd('', { name, outermost: false }).map((p) => p.pid);
}

/**
 * 进程树的所有 pid：root 自身 + 全部子孙（按 ParentProcessId 走查，不限进程名）。
 * root 已不存在也返回 [rootPid]（树里至少有它自己）。
 * Windows：Get-CimInstance Win32_Process。
 */
export function listProcessTreePids(rootPid: number): number[] {
  const root = Math.trunc(Number(rootPid));
  if (!Number.isFinite(root)) return [];
  let raw = '';
  try {
    raw = powershell(`
$ErrorActionPreference = 'SilentlyContinue'
$rootPid = ${root}
$set = New-Object System.Collections.ArrayList
[void]$set.Add($rootPid)
$nodes = Get-CimInstance Win32_Process
$changed = $true
while ($changed) {
  $changed = $false
  foreach ($n in $nodes) {
    if ($set.Contains([int]$n.ParentProcessId) -and -not $set.Contains([int]$n.ProcessId)) {
      [void]$set.Add([int]$n.ProcessId); $changed = $true
    }
  }
}
$set -join ','`, 25000);
  } catch {
    return [];
  }
  return raw ? raw.split(',').map(Number).filter((n) => Number.isFinite(n)) : [];
}

/**
 * 一批 pid 的累计 CPU 秒（Get-Process .CPU 之和，四舍五入 1 位小数）。
 * 重复 pid 只算一次；已不在的 pid 按 0 计；执行失败返回 null。
 * Windows。
 */
export function sumProcessCpu(pids: readonly number[]): number | null {
  const ids = [...new Set(pids.map(Number).filter((n) => Number.isFinite(n)))];
  if (!ids.length) return 0;
  try {
    const out = powershell(`
$ErrorActionPreference = 'SilentlyContinue'
$targets = @(${ids.join(', ')})
$sum = 0.0
foreach ($procId in $targets) {
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($p) { $sum += $p.CPU }
}
[math]::Round($sum, 1)`, 25000);
    const v = Number(out.split(/\r?\n/).pop());
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * 「进程树 + 额外 pid 集合」的累计 CPU 秒：root 整棵子树，再并上外界传入的
 * pid（如协作进程）。语义同 sumProcessCpu（重复只算一次、不在按 0、失败 null）。
 */
export function sumProcessTreeCpu(rootPid: number, extraPids: readonly number[] = []): number | null {
  return sumProcessCpu([...listProcessTreePids(rootPid), ...extraPids]);
}

/**
 * 杀进程树（root + 子孙，强杀）。Windows：taskkill /PID x /T /F。
 * 击杀令发出返回 true；taskkill 失败（如进程已不在）返回 false。
 */
export function killProcessTree(pid: number): boolean {
  try {
    execFileSync('taskkill', ['/PID', String(Math.trunc(Number(pid))), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    return true;
  } catch {
    return false;
  }
}
