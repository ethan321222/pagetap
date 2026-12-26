# `POST /command` 响应字段契约

本文锁定接收端 `POST /command` 的响应形状与字段归属，供调用方脚本、第三方接收端实现与后续改动共同遵循。

- **唯一权威常量**：[`@pagetap/protocol`](../../packages/protocol/src/transport.ts) 的 `ERROR_KINDS`、`CAPABILITY_CMDS`、`isClientMessage` / `isServerMessage`。本文只解释语义与边界，不复制枚举定义。
- **可执行契约**：[`rpc-failure-regression.ts`](scripts/rpc-failure-regression.ts)（第一跳：offscreen `replyRpc`）与 [`rpc-reply-regression.ts`](../server/scripts/rpc-reply-regression.ts)（第二跳：receiver `resolveCommandResult`）。改响应形状必须同时跑这两个测试。
- **能力参数与用法**：[`USAGE.md`](./USAGE.md)。

## 1. 请求形状

```http
POST /command
Content-Type: application/json

{"cmd": "getPageState", "request": {"tabId": 7}}
```

`cmd` 必须是字符串且非空，否则 HTTP 400；`request` 省略或不是对象时按 `{}` 处理；请求体上限 16 MiB。可执行命令集合以 `@pagetap/protocol` 的 `CAPABILITY_CMDS` 为准（采集控制命令 `pause` / `resume` / `reconnect` / `flush` 只属于扩展本地 UI，永远不在 RPC 白名单内）。

## 2. 响应总览

| HTTP 状态 | 语义 | 形状 |
| --- | --- | --- |
| `200` | 命令已到达能力层并拿到回执，**无论成功失败** | 成功 `{ok:true, result:...}`；失败 `{ok:false, error, errorKind, ...}` |
| `400` | 请求体非法 JSON / 缺 `cmd` / 过大 | `{ok:false, error}`（无 `errorKind`，属于 HTTP 层拒绝） |
| `502` | 传输层失败：无扩展连接、RPC timeout、发送失败 | `{ok:false, error}`（无 `errorKind`） |

**关键区分**：`502` 表示"命令没能被能力层执行"，`200 + ok:false` 表示"能力层执行了但报告失败"。调用方应先判 HTTP 状态，再判 `ok`，最后按 `errorKind` 分支；不要用 `error` 文本做正则匹配。

## 3. 成功形状

```json
{
  "ok": true,
  "result": { "ok": true, "url": "https://example.com/", "readyState": "complete" }
}
```

- `result` 是 service worker 能力分发器返回的**整个能力对象**；各能力的具体字段定义见对应实现，通用契约不约束其内部字段。
- capability 自带的结构化信息（如 `elapsedMs`、`tabId`、`duration`）位于 `result` 内，调用方从 `r.result.<字段>` 取，不是 HTTP 响应顶层。
- `elapsedMs` 仅当 WS `commandResult` 顶层携带该字段时才出现在 HTTP 顶层（兼容旧/外部实现）；真实 offscreen 路径不产生顶层 `elapsedMs`。

## 4. 失败形状

```json
{
  "ok": false,
  "error": "waitContent: selector never matched",
  "errorKind": "selector_timeout",
  "timedOut": false,
  "via": "content",
  "tabId": 7,
  "elapsedMs": 523
}
```

- `error` 必为字符串，供人阅读与日志记录；**不作为分支依据**。
- `errorKind` 为 `@pagetap/protocol` 的 `ErrorKind` 联合类型之一，供程序化分支。
- 其余结构化字段（`timedOut`、`via`、`tabId`、`elapsedMs` 以及未来新增的能力诊断字段）**原样透传在顶层**，接收端不解析、不裁剪、不编码任何领域语义。
- 兼容约定：旧式扁平失败（只有 `error`、没有 `errorKind`）仍按 `ok:false` 正常解析，此时调用方按 `unknown` 对待。

## 5. 不对称约定（核心）

> **成功字段在 `result` 内，失败字段在顶层。**

这不是笔误，而是两跳透传共同形成并已由回归测试锁定的契约：

1. **第一跳（offscreen `replyRpc`）**：`ok:true` 时把 capability 对象整体包进 `commandResult.result`；`ok:false` 时把 capability 返回对象的全部字段展开到 `commandResult` 顶层，仅保留 `error` 为归一化字符串。
2. **第二跳（receiver `Connection.resolveCommandResult`）**：剥离 WS 传输信封字段 `type` / `id` / `ok` / `result` / `error` / `at`，把其余顶层结构化字段原样交给等待中的 `request()`，即 `POST /command` 的响应。

因此调用方读取方式不对称：

```js
const r = await fetch('http://127.0.0.1:17890/command', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ cmd: 'getPageState', request: { tabId: 7 } })
}).then(x => x.json());

if (r.ok === true) {
  const tab = r.result;              // 成功：字段在 result 内
} else {
  switch (r.errorKind) {             // 失败：字段在顶层
    case 'no_tab': /* 重新 open */ break;
    case 'probe_unreachable': /* 刷新目标页 */ break;
    default: /* 查 /health 与 error 文本 */ break;
  }
}
```

**禁止**把成功结果和失败诊断合并成单一扁平结构，也禁止在任一层用 `String(error)` 替代结构化对象——缺陷 #7 正是这样把 `errorKind` / `timedOut` / `via` / `tabId` 压扁而潜伏的。

## 6. 信封字段 vs 能力字段

WS 帧层（`ws://127.0.0.1:17890/pagetap`）使用 `type` / `id` / `ok` / `result` / `error` / `at` 等信封字段，由 `CommandRequestMessage` 与 `CommandResultMessage`（`@pagetap/protocol/src/transport.ts`）定义：

| 字段 | 归属 | 是否出现在 HTTP 响应 |
| --- | --- | --- |
| `type` (`'commandResult'`) | WS 信封 | 否（剥离） |
| `id` | WS 信封，配对 `command` 请求 | 否（剥离） |
| `at` | WS 信封时间戳 | 否（剥离） |
| `ok` | 信封 + HTTP 响应共有 | 是 |
| `result` | 成功时的能力对象容器 | 是（仅成功） |
| `error` | 失败时的归一化文本 | 是（仅失败） |
| `errorKind` / `timedOut` / `via` / `tabId` / `elapsedMs` / 其他能力诊断字段 | 能力字段 | 失败时透传到顶层；成功时能力自报的字段在 `result` 内 |

**边界原则**：信封只负责配对、方向与成败判定；能力字段自由透传，接收端对任何具体能力或领域语义一无所知。扩展侧与接收端入站消息均经 `isClientMessage` / `isServerMessage` 校验判别字段与必需信封字段，深校验属于各消费方职责。

## 7. `ERROR_KINDS` 分类与调用方动作

枚举唯一定义在 `@pagetap/protocol` 的 `ERROR_KINDS`（冻结 11 值，加值即改契约）。它只编码**传输层与页面状态**，不含任何站点或领域语义。

| `errorKind` | 触发层 | 含义 | 调用方动作 |
| --- | --- | --- | --- |
| `missing_tabid` | 能力层 | 请求没带可用 `tabId` | 补 `tabId`，或先 `getTabIdByUrl` |
| `no_tab` | 能力层 | tab 不存在（已关闭 / id 不对） | 重新 `open` |
| `timeout` | 能力层 | 真正的等待超时（导航 / tabs 30s、加载 30s、selector 15s） | 重试或放宽条件 |
| `selector_timeout` | 能力层 | 页面已就绪但 selector 未匹配 | 检查 selector 或页面内容 |
| `probe_unreachable` | 能力层 | content script 未注入（常见于扩展重载后） | 刷新目标页重建 bridge |
| `probe_failed` | 能力层 | content script 应答但报告失败 | 看 `error` 文本与页面状态 |
| `command_not_allowed` | 白名单 | 命令不在 `CAPABILITY_CMDS` | 换成受支持的能力命令 |
| `rpc_timeout` | 传输层 | offscreen 等待 SW 应答超过 45s | 查 `/health` 的 `clients`，再重试 |
| `relay_failed` | 传输层 | SW 转发异常 / 接收端 WS 未打开 | 查 `/health` 的 `clients`；扩展掉线按 `USAGE.md` 坑 4 恢复 |
| `no_response` | 传输层 | capability 返回空响应 | 查扩展日志，重试 |
| `unknown` | 兜底 | 未知消息或未分类失败 | 记录 `error` 文本，按兜底流程排查 |

## 8. 通用性边界与维护规则

- 本文只定义**通用 RPC 契约**；任何站点、实体、抓取判停或入库语义都不进入本协议。
- 新增 `errorKind` 必须先加在 `@pagetap/protocol` 的 `ERROR_KINDS`，再在能力层按真实原因打标，最后同步本文表格；禁止在调用方硬编码字符串字面量做契约漂移判断。
- 修改 `replyRpc`、`resolveCommandResult` 或 `handleCommandHttp` 前先跑两跳回归测试；仅靠文档描述无法阻止字段被压扁。
