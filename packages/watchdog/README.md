# @pagetap/watchdog

子命令看门狗 + 命令行执行/编码小工具。仅用 Node 内置模块，零第三方依赖。

## API

| 导出 | 说明 |
| --- | --- |
| `createWatchdog(opts)` | spawn 一个子命令盯到收工或出事；`troublePatterns` / `donePatterns` / 退出码判定，`onTrouble` 决定重试或停，`maxAttempts` 硬顶 |
| `createSimpleTroubleHandle({ notify, waitSec })` | 内置默认策略：出事弹通知 → 等（或放行）→ 重跑，次数用尽通知后停 |
| `buildCommand(target, args)` | 按后缀分派执行方式（`.js`→node、`.ts`→tsx、`.cmd/.bat`→cmd、`.sh`→bash），返回 `{ command, cleanup, transcoded }` |
| `prepareBatchEncoding(target)` | `.cmd/.bat` 编码整备：UTF-8 → 本机 OEM 码页临时副本（中文 Windows 下不花屏） |
| `attachOutput(stream, encoding, onData)` | 子进程输出的流式解码（utf8 / gbk 跨块保字） |

## 开发

```bash
npm run build -w @pagetap/watchdog
npm run typecheck -w @pagetap/watchdog
npm run test -w @pagetap/watchdog
```
