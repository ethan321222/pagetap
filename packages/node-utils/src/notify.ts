/**
 * 事件通知：Windows 桌面 toast + 事件流水文件（jsonl）。
 *
 * 所有事件（不论是否弹窗）都会追加到 eventsFile，方便事后回看「什么时候发生了什么事」。
 * 桌面弹窗失败只记不抛，绝不影响调用方主流程。
 *
 * 设计：库不认识任何项目路径——流水文件由调用方注入（与 media 的 MediaLedger 同一模式）：
 *
 *   const notify = createNotifier({ eventsFile: path.join(ROOT, 'data', 'events.jsonl') });
 *   notify('done', '抓取结束', '问题 123：共 400 条');
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export interface NotifierOptions {
  /** 事件流水文件（jsonl）；不传则不落盘，只弹窗 */
  eventsFile?: string;
  /** 默认是否弹窗（单次调用可用 NotifyOptions.popup 覆盖），默认 true */
  popup?: boolean;
}

export interface NotifyOptions {
  /** 本次是否弹窗，覆盖 NotifierOptions 的默认值 */
  popup?: boolean;
}

/** createNotifier 返回的函数签名 */
export type Notifier = (kind: string, title: string, msg: string, opt?: NotifyOptions) => void;

const PS_TOAST = `
$ErrorActionPreference = 'Stop'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
$tpl = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$texts = $tpl.GetElementsByTagName('text')
$texts.Item(0).AppendChild($tpl.CreateTextNode($env:NT_TITLE)) | Out-Null
$texts.Item(1).AppendChild($tpl.CreateTextNode($env:NT_MSG))  | Out-Null
$toast = [Windows.UI.Notifications.ToastNotification]::new($tpl)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Microsoft.Windows.PowerShell').Show($toast)
`;

/** 本地时间戳 "YYYY-MM-DD HH:mm:ss"（与事件的 ISO 时间并列存，人直接看） */
function localNow(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** 桌面弹窗；非 Windows 或失败一律返回 false，不影响主流程 */
function toast(title: string, msg: string): boolean {
  if (process.platform !== 'win32') return false;
  try {
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', PS_TOAST], {
      env: { ...process.env, NT_TITLE: String(title).slice(0, 120), NT_MSG: String(msg).slice(0, 300) },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20_000,
    });
    return r.status === 0;
  } catch {
    return false;
  }
}

/**
 * 造一个通知器：绑定流水文件与默认弹窗策略，返回 notify(kind, title, msg, opt?)。
 *
 * @param kind 事件类型：switch / done / stop / finish / warn / pause / error …
 * @param title 短标题
 * @param msg   正文（1-2 行，能直接看懂发生了什么）
 */
export function createNotifier(opts: NotifierOptions = {}): Notifier {
  return (kind, title, msg, opt = {}) => {
    const popup = opt.popup ?? opts.popup ?? true;
    if (opts.eventsFile) {
      try {
        fs.mkdirSync(path.dirname(opts.eventsFile), { recursive: true });
        fs.appendFileSync(
          opts.eventsFile,
          JSON.stringify({ at: new Date().toISOString(), atLocal: localNow(), kind, title, msg }) + '\n',
        );
      } catch {
        /* 流水写不进就算了，通知本身不失败 */
      }
    }
    if (popup) toast(title, msg);
  };
}
