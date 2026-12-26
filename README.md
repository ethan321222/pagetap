# PageTap

站点无关的浏览器页面网络采集与页面控制基础工具。Chrome MV3 扩展以**纯被动**方式监听页面内网络请求，按声明式规则把响应体与元信息经本地 WebSocket 发给接收端；同一条链路也支持命令/回执（RPC），供 CLI 与桌面端驱动页面能力。无 CDP、无 `chrome.debugger`。

## 使用 `pt.exe`

从 [Releases](https://github.com/ethan321222/pagetap/releases) 下载两个文件：

| 文件 | 说明 |
| --- | --- |
| `pt.exe` | Windows 单文件命令行工具，不需要 Node、不需要这个仓库 |
| `pagetap.zip` | Chrome 扩展包，解压出 `pagetap` 目录后在 `chrome://extensions` 加载 |

```powershell
# 1) chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选解压出的 pagetap 目录
pt doctor            # 2) 体检：首次会自动在后台拉起接收端
pt tabs --pretty     # 3) 列标签页；之后 read / snapshot / click / records …
```

接收端不用手动开（连不上会自动后台拉起）；`pt server start` / `pt server stop` / `pt server logs` 手动管理，日志文件夹由 `logs` 直接打开。
完整用法、选项、配置、故障排查见 **[`apps/cli/README.md`](apps/cli/README.md)**。

## 开发

想从源码运行或参与开发：克隆、安装、日常命令、仓库结构与设计约定、分支提交、PR 与发布流程，见 **[`CONTRIBUTING.md`](CONTRIBUTING.md)**。

## 文档

| 主题 | 位置 |
| --- | --- |
| 线协议契约 | [`packages/protocol/README.md`](packages/protocol/README.md) |
| 扩展安装与使用 | [`apps/extension/README.md`](apps/extension/README.md) |
| 扩展开发指南 | [`apps/extension/develop.md`](apps/extension/develop.md) |
| RPC 响应字段契约 | [`apps/extension/COMMAND-CONTRACT.md`](apps/extension/COMMAND-CONTRACT.md) |
| 接收端使用说明 | [`apps/server/README.md`](apps/server/README.md) |
| CLI / `pt.exe` 用户指南 | [`apps/cli/README.md`](apps/cli/README.md) |
| 开发手册（源码 / 仓库结构 / 设计约定 / PR / 发布） | [`CONTRIBUTING.md`](CONTRIBUTING.md) |
| 安全边界 | [`SECURITY.md`](SECURITY.md) |

## 许可证

[MIT](LICENSE)
