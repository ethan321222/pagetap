# @pagetap/node-utils

Node 侧通用小工具：路径解析、按行读文件、进程探测/进程树、pid 单例锁、断点续跑循环、事件通知与配置热加载。仅用 Node 内置模块，零第三方依赖；与同构的 [`@pagetap/core`](../core/README.md) 互补（本包含 `node:fs` / `node:path` / `node:child_process` 调用，不可用于浏览器）。进程树类工具（`listProcessesByCmd` / `listNamePids` / `listProcessTreePids` / `sumProcessCpu` / `sumProcessTreeCpu` / `killProcessTree`）仅 Windows。

## API

| 导出 | 说明 |
| --- | --- |
| `resolveDir(dir, root)` | 绝对路径原样用，相对路径按 `root` 拼接 |
| `findPackageRoot(startDir)` | 从 `startDir` 逐级向上找最近的 `package.json` 所在目录；找不到抛错 |
| `readLines(file)` | 按行读 UTF-8 文本文件，trim 后跳过空行 |
| `isPidAlive(pid)` | 向 pid 发信号 0 探测存活，不打扰对方进程 |
| `rssMb()` | 当前进程常驻内存（RSS），单位 MB |
| `acquireLock(lockFile, name)` | pid 单例锁：已有活进程占着则抛错，死进程锁自动接管 |
| `releaseLock(lockFile)` | 只删写着自己 pid 的锁，不误删别人的 |
| `listProcessesByCmd(pattern, opts?)` | 按命令行指纹找进程（子串/正则），返回 `ProcessInfo[]`；默认只留最外层 |
| `listNamePids(name)` | 按进程名找全部 pid |
| `listProcessTreePids(rootPid)` | 进程树全部 pid（root + 子孙） |
| `sumProcessCpu(pids)` / `sumProcessTreeCpu(rootPid, extraPids?)` | 一批 pid / 整棵进程树的累计 CPU 秒；失败返回 `null` |
| `killProcessTree(pid)` | 强杀进程树（root + 子孙） |
| `runLoopTask(tasks, opts)` | 断点续跑的串行循环：`start`/`stop`/`interrupt`/`get` 句柄 + `skip`/`before`/`doWork`/`after`/`afterAsync` 生命周期 |
| `createNotifier({ eventsFile, popup? })` | 造通知器：Windows toast + 事件流水（jsonl），弹窗失败不抛 |
| `createConfig({ dir, files, parse? })` | 通用配置加载 + mtime 热加载，`get`/`load`/`onChange`/`reset` |

## 开发

```bash
npm run build -w @pagetap/node-utils
npm run typecheck -w @pagetap/node-utils
npm run test -w @pagetap/node-utils
```
