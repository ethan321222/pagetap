/**
 * pid 单例锁：锁文件里写 pid，活进程占着，死进程自动接管。
 *
 * 通用机制只认 lockFile + 业务名（报错文案用）；锁文件路径是业务指纹，由调用方给出。
 */
import fs from 'node:fs';
import path from 'node:path';
import { isPidAlive } from './process.js';

/** 加锁。已有活进程（非本进程）在跑就抛错；旧锁是死进程则接管。 */
export function acquireLock(lockFile: string, name: string): void {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  if (fs.existsSync(lockFile)) {
    const raw = fs.readFileSync(lockFile, 'utf8').trim();
    const pid = Number(raw);
    if (Number.isFinite(pid) && pid !== process.pid && isPidAlive(pid)) {
      throw new Error(
        `已有 ${name} 在跑（进程 ${pid}）。\n` +
          `如果确认那个进程已停，删掉 ${lockFile} 再试。`,
      );
    }
  }
  fs.writeFileSync(lockFile, String(process.pid));
}

/** 放锁：只删写着自己 pid 的锁，不误删别人的。 */
export function releaseLock(lockFile: string): void {
  try {
    if (fs.existsSync(lockFile) && fs.readFileSync(lockFile, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(lockFile);
    }
  } catch {
    /* 释放失败不影响主流程 */
  }
}
