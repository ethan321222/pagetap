# Changelog

## 0.1.0

- 初始 monorepo：`packages/protocol` 线协议单源，以及 `core` / `archive` / `queue` / `node-utils` / `executor` / `watchdog` / `logger` / `media` 共享库。
- Chrome MV3 扩展（`apps/extension`，纯被动采集 + RPC 命令）、本地接收端（`apps/server`）、命令行 `pt`（`apps/cli`，可打包为单文件 `pt.exe`）与桌面应用骨架（`apps/desk`）。
- npm workspaces 调度：`build` / `verify` / `typecheck` / `test` / `dev` / `zip` / `build:pt`。
- GitHub Actions：PR 触发 CI（Ubuntu 扩展、Windows `verify` 与 `pt.exe` 冒烟）；推送 `v*` tag 触发 Release（`pagetap.zip` + `pt.exe`）。
