/** 本地墙上时间的格式化工具；文件名与目录日期共用同一实现，保证一致。 */

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** YYYY-MM-DD，用作按天分目录的名字。 */
export function dayName(ts?: unknown): string {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** YYYY-MM-DDTHH-MM-SS-mmm，文件名安全（无冒号）。 */
export function timeStamp(ts?: unknown): string {
  const d = new Date(Number(ts) || Date.now());
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}` +
    `T${pad2(d.getHours())}-${pad2(d.getMinutes())}-${pad2(d.getSeconds())}` +
    `-${String(d.getMilliseconds()).padStart(3, '0')}`;
}
