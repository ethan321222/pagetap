# 安全说明

## 通信边界

- 扩展与接收端只通过本机回环地址 `127.0.0.1` 通信（默认 `ws://127.0.0.1:17890/pagetap`），不监听公网地址。
- 接收端可选 token 鉴权：配置后扩展需在握手 query 携带 `?token=<token>`，不匹配则在握手阶段返回 401。
- 实现不使用 CDP、不使用 `chrome.debugger`，采集范围由扩展的声明式规则表决定；日志落盘默认忽略 `cookie` / `authorization` / `x-api-key` / `set-cookie` 等敏感头。
- 接收端是被动 sink，不主动外发数据；仅当显式指定 `--forward-url` 时才向目标地址转发。

## 报告漏洞

请通过 GitHub Security Advisory 私下报告，不要公开 issue。报告请包含复现步骤、影响范围与可能的修复建议。
