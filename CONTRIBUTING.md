# 开发与贡献指南

面向所有想在本仓库开发、提交修改或发布版本的人。按本手册从头做一遍，就能在本机跑起来、改代码、提 PR，以及（维护者）发布新版本。

## 1. 环境准备

| 工具 | 版本 | 用途 |
| --- | --- | --- |
| Node.js | >= 22（见 `.nvmrc`，当前为 22） | 构建、类型检查、测试、开发态运行 `pt` |
| npm | 随 Node 自带 | workspace 依赖安装与脚本入口 |
| Bun | 1.3.10 | 仅编译 `pt.exe` 单文件时需要（CI 固定此版本） |
| Chrome / Chromium | 较新版本 | 加载 MV3 扩展调试 |

- 仓库只在 `Windows` 上实测完整流程（扩展 + `pt.exe`）；`npm run build:pt` 支持交叉编译，但其他平台单文件不进入 CI 发布。
- `scripts/*.ts` 依赖 Node 原生 type stripping，低版本 Node 会直接报错。

## 2. 拉取代码与初始化

```bash
git clone https://github.com/ethan321222/pagetap.git
cd pagetap
npm install
npm run verify
```

`npm install` 会在仓库根按 npm workspaces 自动链接 `@pagetap/protocol`、`@pagetap/core`、`@pagetap/archive` 等包。

`npm run verify` 依次执行：边界检查 → 构建（全部 `packages/*` 与扩展）→ 类型检查 → 全部测试。第一次跑通说明环境没问题。

## 3. 仓库结构

单一 monorepo（npm workspaces），`apps/` 放可运行终端产品，`packages/` 放共享库：

```text
pagetap/
├── packages/
│   ├── protocol/                         @pagetap/protocol — 唯一线协议契约
│   ├── core/                             @pagetap/core — 同构通用工具（格式化 / ID / URL / 时间）
│   └── archive/                          @pagetap/archive — 请求归档（URL → 安全路径 + HTTP 消息渲染/脱敏）
├── apps/
│   ├── extension/                        pagetap — Chrome MV3 扩展
│   ├── server/                           pagetap-server — 本地 WebSocket 接收端
│   ├── cli/                              @pagetap/cli — 面向 AI Agent 的命令行工具 pt（可打包为单文件）
│   └── desk/                             @pagetap/desk — 面向用户的桌面应用（规划中）
│       ├── main/                         @pagetap/desk-main
│       ├── preload/                      @pagetap/desk-preload
│       └── renderer/                     @pagetap/desk-renderer
├── scripts/build/                        构建与组合根
└── .github/workflows/                    ci.yml / release.yml
```

- `packages/`：共享库，永不依赖 `apps/`。`protocol` 是线协议契约唯一来源（`SERVICE_NAMES`、`ERROR_NAMES`、`ServiceError`、`PROTOCOL_VERSION` 等）；另有 `queue` / `node-utils` / `executor` / `watchdog` / `logger` / `media` 六个共享库。
- `apps/`：可运行终端产品，**彼此不互相引用**；`apps/desk/` 仅作目录分组（无 `package.json`），其下三个进程包与其他应用平级，都是顶层 workspace 成员。
- `scripts/build/`：`entry.ts` 是唯一同时 import `apps/server` 与 `apps/cli` 的文件；`apps/*` 互不引用由 `npm run check:boundaries` 机械校验。

## 4. 设计约定

1. **协议单源**：`SERVICE_NAMES`、`ERROR_NAMES`、`ServiceError` 类层级、`WsFrame`、`ServiceCall` / `ServiceResult`、`DEFAULT_WS_URL`、`PROTOCOL_VERSION` 等契约只在 `packages/protocol/` 定义，其他包一律 import，不复制。
2. **依赖单向**：`packages/` 永不依赖 `apps/`；应用按需依赖 `@pagetap/protocol`、`@pagetap/core`、`@pagetap/archive`，应用之间不互相依赖。`protocol` / `core` 同构且零第三方依赖；`archive` 零第三方依赖，路径计算纯函数同构，`archivePath` 为 Node 侧入口（仅用 `node:path`）。
3. **交互形态分离**：CLI 面向 AI Agent（JSON 输出、机器可读 `Error.name`、无 GUI 依赖），Desk 面向人类用户；两者共享同一份底层协议。
4. **站点无关**：本仓库不包含任何站点特定逻辑或外部项目引用。
5. **模块边界**：`apps/*` 互不引用，组合只发生在 `scripts/build/entry.ts`。

## 5. 日常开发

| 目的 | 命令 |
| --- | --- |
| 全量检查（提交前必跑） | `npm run verify` |
| 只做边界检查 | `npm run check:boundaries` |
| 单独构建全部包 + 扩展 | `npm run build` |
| 单独类型检查 | `npm run typecheck` |
| 全部测试 | `npm test` |
| 开发扩展（watch 重建 + 本地 stamp 17894） | `npm run dev` |
| 单独调试接收端 | `npm run server -w pagetap-server -- --debug` |
| 开发态运行 CLI | `npm run pt -- --help`、`npm run pt -- tabs --pretty` 等 |
| 打 Windows 单文件 `pt.exe` | `npm run build:pt` → `dist/pt/pt.exe` |
| 打全部 5 个平台目标 | `npm run build:pt:all` |
| 清理构建产物 | `npm run clean` |

加载扩展：`chrome://extensions` → 打开开发者模式 → 「加载已解压的扩展程序」→ 选择 `apps/extension/dist/pagetap/`。扩展详细调试见 [`apps/extension/develop.md`](apps/extension/develop.md)。

开发态 `pt` 与 `pt.exe` 跑的是同一份入口 `scripts/build/entry.ts`；本机接收端没起时会自动在后台拉起，`--no-autostart` 可关闭。

## 6. 提交前检查

```bash
npm run verify
```

- 它等价于 `check:boundaries + build + typecheck + test`，也是 CI 在 Windows 上跑的那一套；本地全过再开 PR。
- 也可以分步跑：`npm run build`、`npm run typecheck`、`npm test`（含 core / archive / queue / node-utils / executor / watchdog / logger / media / extension / server / cli）。
- 改了 `scripts/build/` 还要额外过 `npm run typecheck:build`（已包含在 `typecheck` 中）。
- 只提交源码与文档改动；`dist/`、`node_modules/`、本机配置与密钥不要提交（已在 `.gitignore` 中忽略）。

### 协议变更规范

线协议契约只在 `packages/protocol/` 维护，修改时须同步：

1. 升级 `PROTOCOL_VERSION`（破坏性变更必须升级；新增可选字段按兼容处理）。
2. 保持常量单源：`SERVICE_NAMES`、`ERROR_NAMES`、`SERVICE_FIELD_SPECS`、`DEFAULT_WS_URL` 等只能从 `packages/protocol/` 导出，不得在其他包复制定义。
3. 改 RPC 响应形状时，同时跑 `apps/extension/scripts/rpc-failure-regression.ts` 与 `apps/server/scripts/rpc-reply-regression.ts` 两跳回归。
4. 更新 `packages/protocol/README.md` 与 `apps/extension/COMMAND-CONTRACT.md`。

### 结构与注释约定

- `apps/` 与 `packages/` 的边界见 §3；`apps/*` 互不引用，组合只发生在 `scripts/build/entry.ts`。
- 介绍与背景注释使用中文；标识符、类型名、协议字段、WS / RPC 等专有名词保留英文。
- 不引入任何站点特定逻辑或外部项目引用，保持仓库站点无关。

## 7. Git 流程：分支、提交、PR

### 分支

始终从最新的 `main` 开工作分支，不要直接往 `main` 提交：

```bash
git switch main
git pull --ff-only
git switch -c feat/short-topic    # 修复用 fix/…，文档用 docs/…，重构用 refactor/…
```

### 提交

- 提交信息用**英文**，标题一行、祈使语气，写清“做了什么”；推荐 `type: summary` 形式，如：
  - `feat: add pt server logs command`
  - `fix: handle stale receiver pid file`
  - `docs: document release workflow`
- 一次提交只做一件事；不要把无关改动、格式化噪声混在一起。
- 不要在提交信息里堆砌背景说明，长内容写进 README 或对应文档。

### 推送与 PR

```bash
git push -u origin feat/short-topic
```

然后在 GitHub 上对 `main` 开 Pull Request，说明**改了什么、为什么改、怎么验证**（贴 `npm run verify` 或手工验证结果）。

PR 会触发 GitHub Actions `CI`，两个 job 都必须通过（只改 Markdown 的 PR 不触发）：

| Job | 运行环境 | 内容 |
| --- | --- | --- |
| `extension` | ubuntu-latest | 构建并测试 Chrome 扩展，上传 `pagetap-extension` artifact |
| `pt-windows` | windows-latest | `npm run verify` → 编译 `pt.exe` → 冒烟（`--version`、`server start/health/stop`），上传 `pagetap-pt-windows` artifact |

合并或直接推送 `main` 不再触发 CI，发布前的完整构建验证由 `v*` tag 触发的 `Release` 流水线承担（见下节）。合并前确保：CI 全绿、`npm run verify` 本地通过、涉及协议/文档的改动已同步更新对应文档。合并后删除工作分支。

## 8. 发布（维护者）

发布由 **推送 `v*` 格式的 tag** 触发，不需要手动执行构建。`main` 上的提交不跑 CI，这条流水线自带完整验证（`verify` + 冒烟），是发布前最后一道关，所以打 tag 前的本地 `npm run verify` 不要省。

```bash
git switch main
git pull --ff-only
npm run verify
npm run build:pt              # 可选：本地先确认 pt.exe 能编出来
git tag -a v0.2.0 -m "PageTap v0.2.0"
git push origin v0.2.0
```

推送 tag 后，GitHub Actions `Release` 会：

1. Ubuntu job：构建并测试扩展，打包 `pagetap.zip`；
2. Windows job：`npm run verify` → 编译 `pt.exe` → 冒烟；
3. `release` job：等前两个 job 成功，创建同名 GitHub Release，附上 `pagetap.zip` 与 `pt.exe`。

在仓库 Actions 页面确认三个 job 全绿、Release 页面两个附件齐全即发布完成。

- **tag 规则**：只用 `v<版本号>`（如 `v0.2.0`、`v0.2.1`）；旧的组件前缀 tag（`protocol-v…`、`extension-v…`）不再触发发布。
- **版本号说明**：各包 `private: true`，不单独发布 npm 包；对外版本号就是 tag 名。当前 `pt --version` 输出的是线协议版本 `PROTOCOL_VERSION`（`packages/protocol/src/transport.ts`）。
- **发布失败怎么办**：Release 未创建时直接删 tag 重来即可；若 Release 已创建需先删除再重打 tag：

  ```bash
  gh release delete v0.2.0 --yes
  git push origin :refs/tags/v0.2.0
  git tag -d v0.2.0
  # 修复问题并合并到 main 后，重新按上面步骤打 tag
  ```

## 9. 文档索引

| 主题 | 位置 |
| --- | --- |
| 项目总览 / 使用入门 | [`README.md`](README.md) |
| 线协议契约 | [`packages/protocol/README.md`](packages/protocol/README.md) |
| 扩展安装与使用 | [`apps/extension/README.md`](apps/extension/README.md) |
| 扩展开发指南 | [`apps/extension/develop.md`](apps/extension/develop.md) |
| RPC 响应字段契约 | [`apps/extension/COMMAND-CONTRACT.md`](apps/extension/COMMAND-CONTRACT.md) |
| 接收端使用说明 | [`apps/server/README.md`](apps/server/README.md) |
| CLI / `pt.exe` 用户指南 | [`apps/cli/README.md`](apps/cli/README.md) |
| 安全边界 | [`SECURITY.md`](SECURITY.md) |
