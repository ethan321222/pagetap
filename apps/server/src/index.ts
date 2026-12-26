/**
 * PageTap receiver —— 独立运行入口。
 *
 *   node --import tsx src/index.ts
 *
 * 应用主体在 app.ts（startReceiver），本文件只负责解析 argv 与信号处理，
 * 使 receiver 可被 pt.exe 等宿主 import 而不产生顶层副作用。
 */
import { parseArgs, HELP, type Config } from './config.js';
import { startReceiver, type Receiver } from './app.js';

let cfg: Config;
try {
  cfg = parseArgs(process.argv.slice(2));
} catch (err) {
  process.stderr.write(`[pagetap] fatal: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(2);
}

if (cfg.help) {
  process.stdout.write(HELP);
  process.exit(0);
}

let closing = false;
function bye(): void {
  if (closing) return;
  closing = true;
  void receiverPromise.then((r) => r?.close()).then(() => process.exit(0));
}

const receiverPromise: Promise<Receiver | null> = startReceiver(cfg).then((receiver) => {
  process.on('SIGINT', bye);
  process.on('SIGTERM', bye);
  return receiver;
}).catch((err: Error) => {
  process.stderr.write(`[pagetap] fatal: ${err.message}\n`);
  process.exit(1);
});
