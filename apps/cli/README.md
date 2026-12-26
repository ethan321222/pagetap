# PageTap CLI（`pt` / `pt.exe`）用户指南

面向**拿到 `pt.exe` 的最终用户**：不需要 Node，不需要 clone 仓库，只要一个 exe + 浏览器里的 PageTap 扩展。
（从源码开发、跑回归、重新打包请看根 [`README.md`](../../README.md) 的「快速开始」。）

---

## 1. 准备两样东西

| 需要 | 说明 |
| --- | --- |
| `pt.exe` | 单文件可执行（约 110 MB，内嵌运行时），支持 Windows 10/11 x64 |
| PageTap 扩展 | Chrome / Edge（MV3）。从 `apps/extension/dist/pagetap/` 目录加载，或使用分发方提供的界面包 |

`pt.exe` 不需要安装：放在任意目录即可，例如 `D:\tools\pt.exe`。想在任何目录直接敲 `pt`，把该目录加进 `PATH`（或把 exe 重命名成 `pt.exe` 后放进已在 `PATH` 里的目录）。

验证 exe 可用：

```powershell
pt --help
```

---

## 2. 三步开始

### 第 1 步：加载扩展（只需一次）

1. 打开 `chrome://extensions`（Edge 是 `edge://extensions`）；
2. 打开右上角「开发者模式」；
3. 点「加载已解压的扩展程序」，选到 `pagetap` 目录（即 `apps/extension/dist/pagetap/`）；
4. 建议把扩展固定到工具栏，方便看采集状态。

> 扩展固定连 `ws://127.0.0.1:17890/pagetap`，与 `pt.exe` 的默认配置一致，正常情况不用改任何设置。

### 第 2 步：体检

```powershell
pt doctor
```

`pt.exe` 发现本机接收端没起，会自动在后台拉起它，再重试体检。首次输出会是这样：

```text
[pt] receiver is not running at http://127.0.0.1:17890; starting it in the background (log: C:\Users\<你>\AppData\Local\PageTap\receiver.log)
[pt] receiver started (pid 11440)
ok: false
checks (3):
  name       ok     detail
  ---------  -----  ------------------------------------------------------------
  receiver   true   http://127.0.0.1:17890 (protocol 0.2.0)
  protocol   true   cli 0.2.0 matches receiver
  extension  false  no extension connected; load the PageTap extension in Chrome
```

- `receiver` / `protocol` 为 `true` 说明接收端与版本都对上了；
- `extension` 为 `false` 表示扩展还没连上——扩展刚加载、或浏览器刚启动时，把它等几秒再跑一次 `pt doctor`；
- 三项全 `true` 时退出码为 `0`；只要有一项不通过，退出码为 `1`（方便脚本判断）。

### 第 3 步：用起来

```powershell
pt tabs --pretty                 # 列出标签页，拿到 tabId
pt read h1 --tab 7               # 读取 tabId=7 页面上 h1 的纯文本
pt snapshot --tab 7 --pretty     # 可交互元素快照（ref / role / name）
pt click @e3 --tab 7             # 点击快照里 ref=@e3 的元素
pt records --limit 5 --pretty    # 看最近抓到的网络请求
```

只读命令（`read` / `dom` / `snapshot` / `meta` / `state`）**可以省略 `--tab`**，默认操作当前活动标签页；
写操作（`click` / `eval` / `open` / `close` 等）必须显式给 `--tab` 或位置参数，避免误伤别的页面。

---

## 3. 标准命令写法

统一的形状是：

```text
pt <命令> [位置参数...] [选项...]
```

管理接收端用 `pt server <动作>`，其它都是直接命令：

| 写法 | 结果 |
| --- | --- |
| `pt server start` | ✅ 后台启动接收端，就绪后立即返回（已在运行则不重复启动） |
| `pt server stop` | ✅ 停止接收端 |
| `pt server logs` | ✅ 打开日志所在文件夹，并选中 `receiver.log` |
| `pt server --help` | ✅ 三个子命令的帮助 |
| `pt server start --help` | ✅ 接收端全部选项（端口、采集目录等） |
| `pt -- server start` | 不需要 `--`；`--` 只是「选项到此为止」，写了也不影响分派 |
| `pt serve` / `pt down` | ❌ 旧写法，已移除 |

查看帮助与版本的入口：

```powershell
pt --version                     # 版本号（-v、pt version 等价）
pt --help                        # 全部命令、全局选项（末尾附接收端管理）
pt server --help                 # server start / stop / logs
pt server start --help           # 接收端全部选项
pt help <命令>                   # 单个命令（例：pt help read）；写错会报错并给拼写建议
pt call <service> --help         # 单个服务允许的字段（字段来自协议，永远是最新的）
```

日常最常用的命令：

| 命令 | 作用 |
| --- | --- |
| `pt --version` | 版本号（`-v`、`pt version` 等价） |
| `pt doctor` | 体检：接收端 / 协议版本 / 扩展连接（健康时退出码 0） |
| `pt status` | 接收端与扩展状态总览 |
| `pt tabs --pretty` | 列标签页（表格） |
| `pt read <选择器> --tab <id>` | 读元素纯文本 |
| `pt dom <选择器> --tab <id>` | 读 HTML（`--format text` 读纯文本） |
| `pt snapshot --tab <id>` | 可交互元素快照，供 `click --ref` 使用 |
| `pt click <选择器>` / `pt click --ref @e3` | 点击元素 |
| `pt eval <js> --tab <id>` | 在页面里执行 JS |
| `pt shot --tab <id>` | 截图（返回 dataUrl） |
| `pt open <url>` | 打开 http(s) 页面 |
| `pt records --limit 5` | 查采集环最近记录 |
| `pt call <service> --field value` | 调用任意服务（22 个服务都能这么用） |
| `pt server start` / `stop` / `logs` | 后台启动接收端 / 停止 / 打开日志文件夹 |

---

## 4. 接收端：不用你手动开

`pt.exe` 自带接收端（负责连扩展、落盘、转发），规则如下：

- **自动拉起**：你执行任何 `pt <命令>` 时，如果接收端连不上（连接被拒），它会在后台拉起接收端，等就绪后把原命令**自动重试一次**。你只会看到 stderr 上两行 `[pt] ...` 提示。
- **只在「本机 + 连接被拒」时触发**：`--endpoint` 指向 `127.0.0.1` / `localhost` / `::1` 且端口没起来才拉起；超时、远程地址都不触发。
- **关闭自动拉起**：命令加 `--no-autostart`，或设环境变量 `PAGETAP_NO_AUTOSTART=1`。
- **手动管理**（想自己控制启停时）：

  ```powershell
  pt server start       # 后台启动接收端，就绪后立即返回；已在运行会直接提示
  pt server stop        # 停止接收端（先请它刷盘并自行退出；没在运行时会提示一句并正常返回）
  pt server logs        # 打开日志所在文件夹，自己点开 receiver.log 看
  ```

- **改端口 / 采集目录**：选项与接收端一致（`pt server start --help` 查看全部）：

  ```powershell
  pt server start --port 17900 --out D:\captures
  ```

  `--out`、`--config` 等**相对路径按你敲命令时所在目录解析**（不是按数据目录）。之后其它命令用 `--endpoint http://127.0.0.1:17900` 指向它（或设 `PAGETAP_ENDPOINT`），扩展设置里的端口也改成同一个。

数据目录（平台规范的用户数据目录，跟你在哪个目录敲命令无关）：

| 平台 | 路径 |
| --- | --- |
| Windows | `%LOCALAPPDATA%\PageTap\`（`C:\Users\<你>\AppData\Local\PageTap\`） |
| macOS | `~/Library/Application Support/PageTap/` |
| Linux | `$XDG_DATA_HOME/pagetap/`（默认 `~/.local/share/pagetap/`） |

目录内容（以 Windows 为例）：

| 路径 | 内容 |
| --- | --- |
| `receiver.pid` | 后台接收端进程号（`pt server stop` 用它） |
| `receiver.endpoint` | 接收端监听地址（`pt server stop` 据此发优雅停止请求） |
| `receiver.log` | 后台接收端输出（启动信息、连接与采集日志） |
| `captures/` | 接收端默认落盘目录：`<日期>\<host>\...txt` 逐请求文件 + `<日期>\urls.log` |
| `config.json` | 可选用户配置（见下） |

> `pt server start` 启动的接收端默认把采集写到数据目录的 `captures/` 下，与你在哪个目录敲命令无关。
> 想换目录：在数据目录的 `config.json` 里写 `out`，或 `pt server start --out D:\captures`。
> 老版本用的 `C:\Users\<你>\.pagetap\` 不再使用，可以自行删除。

---

## 5. 选项、环境变量与配置

**全局选项**（所有命令通用，写在命令后面）：

| 选项 | 说明 |
| --- | --- |
| `--endpoint <url>` | 接收端地址（默认 `http://127.0.0.1:17890`） |
| `--tab <id>` | 目标标签页（等价于服务字段 `tabId`） |
| `--timeout <ms>` | 单次请求超时（默认 `60000`） |
| `--pretty` | 人类可读表格/缩进；不加则输出 JSON |
| `--envelope` | 输出完整 `{ ok, data \| error }` 信封 |
| `--no-autostart` | 本次不自动拉起接收端 |
| `-h`, `--help` | 帮助 |

**环境变量**：

| 变量 | 作用 |
| --- | --- |
| `PAGETAP_ENDPOINT` | 默认接收端地址（`--endpoint` 优先） |
| `PAGETAP_TAB` | 默认 `tabId`（`--tab` 优先） |
| `PAGETAP_NO_AUTOSTART=1` | 关闭自动拉起 |
| `PAGETAP_CONFIG` | 指定配置文件（等价于 `--config`） |

**配置文件**（`pt server start` 用；取第一个存在的文件）：

1. `--config <file>` / `$PAGETAP_CONFIG`（显式指定时若文件不存在会直接报错，不再回退）
2. `./pt.config.json`（当前目录，项目级）
3. `<数据目录>/config.json`（用户级，Windows 为 `%LOCALAPPDATA%\PageTap\config.json`）

字段目前支持 `out`（采集目录）与 `forwardUrl`（把脱敏后的采集记录批量 POST 到该地址）。命令行参数总是覆盖配置文件。
路径解析：命令行里的相对路径（`--out`、`--config` 等）按敲命令时所在目录解析；配置文件里的相对 `out` 按配置文件所在目录解析；默认采集目录是数据目录的 `captures/`。

---

## 6. 输出与退出码

- 成功：结果写到 **stdout**（默认 JSON；`--pretty` 为表格/缩进文本）。
- 失败：错误对象写到 **stderr**，形如：

  ```json
  { "name": "relay_failed", "message": "no extension connected" }
  ```

  `name` 是协议里的机器可读错误名，脚本里判断它比判断文案可靠。
- 退出码：

  | 码 | 含义 |
  | --- | --- |
  | `0` | 成功 |
  | `1` | 服务/传输错误（如 `relay_failed`、`no_response`、`doctor` 检查不通过） |
  | `2` | 调用参数错误（未知命令、未知字段、字段类型不对等，不会发请求） |

---

## 7. 常见问题

**`unknown command "serve"` / `unknown command "down"`**
接收端管理已统一为 `pt server start` / `pt server stop` / `pt server logs`，旧的 `pt serve`、`pt down` 已移除。

**`no_response — cannot reach receiver at http://127.0.0.1:17890`**
接收端没运行且自动拉起被关了（`--no-autostart` / `PAGETAP_NO_AUTOSTART`），或你指定的端口不是它监听的端口。
排查：`pt server start` 启动它（或直接再跑一次命令让它自动拉起）；检查 `--endpoint` 端口是否一致；`pt server logs` 打开日志文件夹看 `receiver.log`。

**`relay_failed — no extension connected` / `doctor` 里 `extension: false`**
扩展没连上。依次确认：扩展已加载且启用；浏览器窗口至少有一个普通 http/https 标签页（扩展在后台 service worker 里连）；扩展配置里的接收端地址仍是 `ws://127.0.0.1:17890/pagetap`；你改了端口的话，也要在扩展设置里改成同一个。改完等几秒再 `pt doctor`。

**采集的文件在哪？**
接收端默认写在数据目录的 `captures/<日期>/<host>/` 下（Windows：`%LOCALAPPDATA%\PageTap\captures\`）；在数据目录的 `config.json` 配了 `out` 或启动时带了 `--out`，就写在那个目录。

**改了端口 / 想单独跑接收端**
`pt server stop` → `pt server start --port 17900 --out D:\captures`，之后所有命令加 `--endpoint http://127.0.0.1:17900`（或设 `PAGETAP_ENDPOINT`），扩展设置里也改成对应端口。

**杀毒软件提示 / 首次启动慢**
`pt.exe` 是自解压到内存运行的单文件程序，首次启动会被扫描，可能慢 1–2 秒。自动拉起是一个后台子进程（无窗口），若被杀软拦截，`pt doctor` 会显示 `receiver: false`，可先手动 `pt server start` 并放行。

**版本不匹配**
`doctor` 里 `protocol: false` 说明 `pt.exe` 与接收端协议版本不一致——通常是你同时跑了两个不同版本的 `pt.exe`：先 `pt server stop`，再只保留一个版本。

---

## 8. 卸载 / 清理

```powershell
pt server stop                                    # 停掉后台接收端
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\PageTap"   # 删配置、日志、采集、pid
```

（macOS / Linux 删 `~/Library/Application Support/PageTap` 或 `~/.local/share/pagetap`。）

再删掉 `pt.exe`（如果加过 `PATH`，从 `PATH` 里去掉），并在 `chrome://extensions` 移除 PageTap 扩展。
