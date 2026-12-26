/**
 * cmd / 命令行公共小工具——watchdog 通用化沉淀出来的三件套：
 *
 *  - buildCommand          按后缀分派执行方式（.js→node、.ts→tsx、.cmd/.bat→cmd、.sh→bash），
 *                          .cmd/.bat 自动做编码整备；返回 command + 跑完要调的 cleanup
 *  - prepareBatchEncoding  .cmd/.bat 编码整备（编码原理都在本文件头）
 *  - attachOutput          子进程输出的流式解码（utf8 / gbk 等，跨块保字）
 *
 * ── .cmd 编码整备的原理 ──
 * cmd 读批处理文件用的是**系统 OEM 码页**（中文 Windows = GBK/cp936），且没有
 * 「按指定编码解析」的开关：
 *   - chcp 65001 只切「控制台输出编码」（程序吐字的编码），实测救不了解析——
 *     文件行仍按 OEM 码页解码，UTF-8 中文会错位、拆出幽灵命令（'狗'、'网' 那种）；
 *   - UTF-8 带 BOM 也不行：BOM（EF BB BF）本身会被当成第一条垃圾命令执行；
 *   - UTF-16LE+BOM 同样不行：cmd 不认 16 位批处理（实测按字节读出乱码当命令）。
 * 所以 UTF-8 源文件只能转码成**本机 OEM 码页**再给 cmd 跑：
 *   - GBK/ANSI（严格 UTF-8 解码失败）→ cmd 原生就认，原样跑；
 *   - 纯 ASCII                        → 无需转，原样跑；
 *   - UTF-8（含中文）                 → Node 侧 CRLF 归一 + 写 UTF-8 中转文件，
 *     PowerShell 按**本机 OEM 码页**（不写死 936，跟随系统）转写同目录临时副本
 *     （%~dp0 语义不变），跑完删——零新依赖（PowerShell Windows 自带）。
 *
 * ── 输出的另一半坑（对应 watchdog CLI 的 OUTPUT_ENCODING 两模式） ──
 * 目标程序（如 ping）按控制台码页吐中文，UTF-8 终端下是花的；让目标开头 chcp 65001
 * 能切干净但有代价：Windows 内置工具的输出**语言**也跟着码页走——
 * 936 下中文（GBK 字节、花屏），65001 下码页-语言映射表里没有中文条目、回落英文（干净）。
 * 即「花屏换干净、语言换英文」在 65001 下不可兼得；另一条路是看守侧 gbk→utf8 流式解码
 * （attachOutput），目标别加 chcp、按系统码页吐字即可。
 *
 * 另有两条 cmd 怪癖（buildCommand 内已处理）：
 *   - cmd /c 不吃 `../xx` 正斜杠相对路径（会把 `..` 当命令名）→ 一律先 path.resolve 成绝对路径；
 *   - 目标是 .ts 时必须走 tsx（本仓库 .ts 用 .js 后缀导入，plain node 不做映射）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import type { Readable } from 'node:stream';

/** buildCommand 的结果：命令 + 收尾 + 是否发生过转码 */
export interface BuiltCommand {
  command: string[];
  /** 编码整备产生的临时副本，跑完必须调（无转码时是空操作，幂等） */
  cleanup: () => void;
  /** 发生了 UTF-8 → 本机 OEM 转码（供调用方打日志留痕） */
  transcoded: boolean;
}

/**
 * .cmd/.bat 编码整备：UTF-8 源 → 本机 OEM 码页临时副本（原理见文件头）；
 * GBK/ASCII → 原样返回。转码失败抛错（给出可操作建议），不硬跑已知会乱码的原文件。
 */
export function prepareBatchEncoding(target: string): {
  path: string;
  cleanup: () => void;
  transcoded: boolean;
} {
  const asIs = (): { path: string; cleanup: () => void; transcoded: boolean } => ({
    path: target,
    cleanup: () => {},
    transcoded: false,
  });
  let buf: Buffer;
  try {
    buf = fs.readFileSync(target);
  } catch {
    return asIs(); // 读不了就交给 spawn 报错（调用方输出已透传，看得见）
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return asIs(); // 非 UTF-8（GBK/ANSI）：cmd 原生就认
  }
  if (!/[^\x00-\x7F]/.test(text)) return asIs(); // 纯 ASCII：无需转

  const crlf = text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  const temp = path.join(
    path.dirname(target),
    `.watchdog-${process.pid}-${Date.now()}-${path.basename(target)}`,
  );
  const utf8Tmp = `${temp}.u8`;
  try {
    fs.writeFileSync(utf8Tmp, crlf, 'utf8');
    const q = (p: string): string => p.replace(/'/g, "''"); // PowerShell 单引号转义
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$t = [IO.File]::ReadAllText('${q(utf8Tmp)}', [Text.UTF8Encoding]::new($false)); ` +
          `$enc = [Text.Encoding]::GetEncoding([Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage); ` +
          `[IO.File]::WriteAllText('${q(temp)}', $t, $enc)`,
      ],
      { windowsHide: true, timeout: 15_000 },
    );
    fs.unlinkSync(utf8Tmp);
  } catch (e) {
    // 转码失败给可操作的报错，别把已知会乱码的原文件硬跑
    for (const f of [utf8Tmp, temp]) {
      try {
        fs.unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
    throw new Error(
      `UTF-8 .cmd 编码整备失败：${e instanceof Error ? e.message : e}\n` +
        '需要 Windows PowerShell；或把该文件另存为 ANSI(GBK)/纯 ASCII 后重试',
    );
  }
  return {
    path: temp,
    cleanup: () => {
      try {
        fs.unlinkSync(temp);
      } catch {
        /* 已经没了 */
      }
    },
    transcoded: true,
  };
}

/**
 * 按后缀分派执行方式（见文件头类型表）：
 *   .js → node；.ts → tsx；.cmd/.bat → cmd /c（先做编码整备）；.sh → bash。
 * 不支持的类型 / 缺 tsx / 转码失败 → 抛错（调用方打印 message 后退出）。
 */
export function buildCommand(targetArg: string, args: string[]): BuiltCommand {
  // 解析成绝对路径：cmd /c 不吃 `../xx` 这种正斜杠相对路径（会把 `..` 当命令名，实测报错）
  const target = path.resolve(targetArg);
  const noop = (): void => {};
  const ext = path.extname(target).toLowerCase();
  if (ext === '.js') {
    return { command: [process.execPath, target, ...args], cleanup: noop, transcoded: false };
  }
  if (ext === '.ts') {
    let tsxCli: string;
    try {
      tsxCli = createRequire(import.meta.url).resolve('tsx/dist/cli.mjs');
    } catch {
      throw new Error('执行 .ts 需要 tsx（未找到 tsx/dist/cli.mjs，请先 npm i -D tsx）');
    }
    return { command: [process.execPath, tsxCli, target, ...args], cleanup: noop, transcoded: false };
  }
  if (ext === '.cmd' || ext === '.bat') {
    const prepared = prepareBatchEncoding(target);
    return {
      command: [process.env.ComSpec ?? 'cmd', '/c', prepared.path],
      cleanup: prepared.cleanup,
      transcoded: prepared.transcoded,
    };
  }
  if (ext === '.sh') {
    return { command: ['bash', target, ...args], cleanup: noop, transcoded: false };
  }
  throw new Error(`不支持的执行文件类型：${ext || '(无后缀)'}（支持 .js→node、.ts→tsx、.cmd/.bat→cmd、.sh→bash）`);
}

/**
 * 子进程输出的流式解码（给 watchdog 机制层用）：
 *   utf8 → Node 原生 setEncoding（string_decoder 跨块保状态，多字节不劈开）
 *   其他（如 gbk）→ TextDecoder 流式解码（{stream:true} 同样跨块保状态）
 * 按流（stdout/stderr 各一个）调用，编码状态互不串。
 */
export function attachOutput(
  stream: Readable | null | undefined,
  encoding: string,
  onData: (s: string) => void,
): void {
  if (!stream) return;
  if (encoding === 'utf8') {
    stream.setEncoding('utf8');
    stream.on('data', onData);
    return;
  }
  const dec = new TextDecoder(encoding);
  stream.on('data', (b: Buffer) => onData(dec.decode(b, { stream: true })));
}
