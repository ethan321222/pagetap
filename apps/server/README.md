# PageTap Server（本地接收端）

TypeScript 编写的本地 WebSocket 接收端（**零第三方运行时依赖**，WebSocket 协议手写；唯一依赖是 workspace 协议包 `@pagetap/protocol`，开发期用 `tsx` 直跑 TS）：监听 `127.0.0.1`，接收 [PageTap 插件](../extension/README.md) 转发的 JSON 记录，每请求一个文件落盘，可选再转发给下游服务。

> 插件（Chrome 扩展 + 构建）在 [`apps/extension/`](../extension/README.md)。两者只通过 `ws://127.0.0.1:17890/pagetap` 通信，可各自独立运行。

## 目录说明

```
apps/server/                    # 目录本身就是 server，不再有内层 server/
├── src/                        # 接收端源码（TS，手写 RFC6455）
│   ├── index.ts                # 入口：WS 收包 → 落盘 → 可选转发
│   ├── config.ts               # 命令行参数解析
│   ├── storage.ts              # CaptureStore：落盘与 JSON 判定
│   ├── ws-server.ts            # 手写 WebSocket 服务
│   └── utils/                  # 通用工具（时间格式化、URL 安全化）
├── scripts/                    # 脚本：selftest + 转发回归 + records/recordStates 回归（TS）
├── captures/                   # 落盘数据（gitignore）
├── tsconfig.json               # 仅类型检查（noEmit）
├── package.json                # 依赖 @pagetap/protocol（协议类型与默认路径），dev 期用 tsx
└── .gitignore
```

## 启动

首次使用先装开发依赖（`tsx` / `typescript` / `@types/node`，运行时零第三方包）：

```bash
# 在仓库根安装依赖后执行
npm install
npm run server -w pagetap-server                  # 默认 ws://127.0.0.1:17890/pagetap（= node --import tsx src/index.ts）
npm run server -w pagetap-server -- --debug       # 逐条打印判定，排查用
npm run server -w pagetap-server -- --forward-url http://127.0.0.1:9000/ingest   # 同时转发给下游服务
```

也可在本目录直接用 node：`node --import tsx src/index.ts [options]`。需要 Node >= 22（全局 WebSocket，测试脚本用）。

启动后扩展图标点开可看连接状态、暂停、重连；右键「选项」可改配置。

开发与自测（仓库根）：

```bash
npm run typecheck                              # 全 workspace 类型检查
npm run selftest -w pagetap-server             # 握手/帧解析/落盘；实际起服务发 100KB 记录，断言只有 2 个 JSON 文件
npm run forward-test -w pagetap-server         # 转发回归（9 项）
npm run records-test -w pagetap-server         # records/recordStates 端到端回归（起服务→WS 发事件→HTTP 调用，38 项）
npm run rpc-test -w pagetap-server             # RPC 回执形状回归（16 项）
```

## 服务端参数

```
--host <ip>       默认 127.0.0.1        --port <n>      默认 17890
--path <path>     默认 /pagetap          --out <dir>     默认 <user data>/captures
--token <str>     可选鉴权
--no-body         完全不写 body         --no-urls       不打印/记录无 body 的 URL
--verbose         逐条打印落盘记录      --debug         逐条打印每条记录的判定
--quiet           完全静默
--forward-url <url>  异步转发脱敏后的 CaptureRecord 批次到该 URL（如 /ingest）

接收端是被动只写终点：抓什么由扩展的规则表决定。收到带 body 的记录就写原始报文，
没有 body 的记录记 urls.log；不再做 JSON/MIME 二次判定，也不再有 --max-body。
```

**user data 目录**（按平台规范；`pt` 与接收端的默认落盘、用户级配置都在这）：Windows `%LOCALAPPDATA%\PageTap\`；macOS `~/Library/Application Support/PageTap/`；Linux `$XDG_DATA_HOME/pagetap/`（默认 `~/.local/share/pagetap/`）。默认采集目录是其中的 `captures/`。

**配置文件（免每次手敲参数）**：支持 `out` 与 `forwardUrl` 两项，配一次永久生效；配置文件里的相对路径按**配置文件所在目录**解析，不随启动 cwd 漂移；命令行里给的相对路径（`--out`、`--config` 等）按**启动命令时所在目录**解析：

```json
{ "out": "D:/webstorage/.../pagetap-captures", "forwardUrl": "http://127.0.0.1:17891/ingest" }
```

优先级（取第一个存在的文件，逐字段覆盖 `config.default.ts` 的内嵌默认）：**命令行 > `--config <file>` > `$PAGETAP_CONFIG` > `./pt.config.json`（项目级）> `<user data>/config.json`（用户级）> `apps/server/config.json`（仅开发态的本机配置）> `config.default.ts`（默认，最低）**。显式指定的 `--config` / `$PAGETAP_CONFIG` 若不存在会直接报错（不回退到其他候选）；打包成 `pt.exe` 后开发态项自动跳过；没有任何配置文件时用内嵌默认（默认 `out` = `<user data>/captures`）。

默认行为：**静默落地，但关键事件不静默** —— 非 JSON 资源只打印一行 URL；成功写出文件时打印 `WROTE FILE`；**看起来是 JSON 却没写出文件时打印 `NO FILE` 并附带原因**；存储失败打印 `SKIPPED ... reason=... url=...`；每 30 秒一次汇总。`--debug` 会额外逐条打印所有记录。`--verbose` 打印批次。`--quiet` 关闭全部输出。`{"name":"health"}` 服务返回探活信息供排障。

WebSocket 是手写的 RFC 6455 子集（仅用 `node:http` / `node:crypto`），支持掩码帧、7/16/64 位长度、分片续帧、ping/pong/close、握手阶段的路径与 token 校验。

## 统一服务入口（POST /call）

接收端是纯传输适配器：HTTP 面只有一个 `POST /call`，与 WS `call` 帧一一对称。
请求体是 `ServiceCall`，响应体恒为 `ServiceResult`（成功取 `data`，失败取 `error`，
`error.name` 是唯一错误判别字段）：

```bash
curl -s http://127.0.0.1:17890/call \
  -H 'content-type: application/json' \
  -d '{"name":"getInteractives","request":{"tabId":7}}'
# {"ok":true,"data":{...}}
```

22 个服务全部声明在 `@pagetap/protocol` 的 `ServiceSchemas`：18 个浏览器能力由扩展执行，
4 个接收端状态查询（`health` / `records` / `recordStates` / `entityState`）在本地执行。
所有入站参数由共享的 `validateCall` 校验并应用默认值；参数错误、无扩展连接、RPC 超时
都归一化为 `ok:false` 的 `ServiceResult`。编程式接口为 `server.call(service)`。
协议细节见 `@pagetap/protocol` 的 `service.ts` / `errors.ts` / `transport.ts`。

- **本机优雅停止**：`POST /shutdown`（需带请求头 `x-pagetap-shutdown: 1`，防浏览器跨站简单请求误触）会先回 200，再执行刷盘、关 WS/HTTP，`receiver.close()` 完成后宿主退出进程。`pt server stop` 优先走它；端点不存在或没响应才退回按 pid 终止。本机控制端点，不供业务调用。

### 记录回放（`records` 服务）

实时事件流是"发完即走"，一旦错过，那条记录的正文就补不回来了。所以接收端在内存里保留最近
**1 万条**记录，元信息和 body 一起留——`records` 同时是历史查询与 **body 回放接口**：

```bash
# 全部（最新在前，默认 100 条，带 body）
curl -s http://127.0.0.1:17890/call -H 'content-type: application/json' \
  -d '{"name":"records","request":{}}'

# 按 tabId / URL 子串 / 时间 / 条数组合过滤
curl -s http://127.0.0.1:17890/call -H 'content-type: application/json' \
  -d '{"name":"records","request":{"tabId":7,"pattern":"feeds","limit":50}}'

# 只要元信息、不想拉正文时
curl -s http://127.0.0.1:17890/call -H 'content-type: application/json' \
  -d '{"name":"records","request":{"body":false}}'
```

| `request` 字段 | 含义 |
| --- | --- |
| `tabId` | 精确 tab id |
| `since` | epoch 毫秒，只留 `startedAt >= since` |
| `pattern` | URL 子串，大小写不敏感 |
| `limit` | 返回条数，默认 100，上限为环容量 |
| `body` | `false` 时剥掉 `body` 字段只回元信息；默认 `true` |

`data` 为 `{ records, count, matched, buffered }`：`records` 最新在前，每条含 `body`
（解码后的 utf8 正文；bodyless 记录无此字段），`matched` 是过滤后总数（截断前），
`buffered` 是环形缓冲现有条数。

内存有两重上限，都可调：

- **条数** `--ring-size <n>`（默认 **10000**）：超出后最老的整条记录被淘汰；
- **body 总量** `--ring-body-mb <n>`（默认 **1024** MB）：超出后从**最老的 body 开始剥**（只删 `body` 字段、元信息永留）；刚到的新记录始终保 body；`0` 表示完全不存 body。

这是内存环，进程重启即清空；落盘文件不受影响。回归测试：`npm run records-test`（起真实进程 → WS 发事件 → HTTP 调服务，38 项全过）。

### 事件流统计（`recordStates` 服务）

只想知道"抓到多少了"、不想拉明细时，用与 `records` **同样的过滤字段**，但返回聚合视图：

```bash
curl -s http://127.0.0.1:17890/call -H 'content-type: application/json' \
  -d '{"name":"recordStates","request":{"tabId":7}}'
```

`data` 为 `{ records, bySource, byMethod, byDecision, firstAt, lastAt, totalBodyBytes,
withBody, buffered, entityCount, entityCounter }`：
- `records` 是过滤后条数；`bySource` / `byMethod` / `byDecision` 是分布计数；
- `firstAt` / `lastAt` 是时间范围（epoch ms，无匹配时为 `null`）；
- `totalBodyBytes` 是 body 字节总和，`withBody` 是带 body 的条数；
- `buffered` 是环形缓冲总数（未过滤）；
- `entityCount` / `entityCounter` 见下节。

### 实体计数（可选回调钩子）

`recordStates.records` 数的是**请求条数**，目标实体数（由调用方定义）只有解析 body 才知道。
为保持站点无关，server 不内置任何解析，而是接受调用方提供的 `.mjs` 回调：

```bash
npm run server -- --count-script ./my-counter.mjs
```

回调契约：`export function count(url, bodyText) -> number | null`。server 在记录到达时调用并
把增量挂在记录上，因此即使 body 后来被 ring 预算淘汰，计数仍然准确；过滤字段同样生效。

`entityCounter:"loaded"` 表示回调已加载；未配 `--count-script` 时返回 `"none"`、`entityCount:0`。

#### 跨重启持久化（`--entity-state`）

加 `--entity-state <file>` 可持久化（需配合 `--count-script`）：

```bash
npm run server -- --count-script ./my-counter.mjs --entity-state ./captures/entity-state.json
```

- 状态文件含 `seen`（`tabId|url`，已计数的请求**永不重复计**）与 `totals`（每 tab 累计）。
- 配置后 `entityCount` 以持久化的 `totals[tabId]` 为准；**按 tab 隔离**仍生效。
- 重置：调 `{"name":"entityState","request":{"tabId":7}}` 清某 tab（不传则全清）。
- 状态文件应放在 `--out` 指定的落盘目录内（默认 `<user data>/captures`），避免进入版本控制。

## 落盘格式

**每个文件就是一条原始 HTTP 报文（`.txt`）**，不再是重新序列化的 JSON 对象——请求行、请求头、响应行、响应头、原始 body 原样写入，**没有任何自定义字段**（`bodyText`/`capturedAt` 之类都不落盘）。

```
captures/
└── 2026-11-18/
    ├── urls.log                                    # URL-only 行（非 JSON，或超限 TOO_LARGE）
    └── api.example.com/
        └── v1/                                     # URL path 的「父级段」各占一个目录
            └── answer.txt                          # 最后一级 path 段 = 文件名
```

`answer.txt` 内容：

```
# --- REQUEST ---
POST /v1/answer HTTP/1.1
content-type: application/json
# NOTE: headers added by the browser (Cookie, User-Agent, Referer, etc.)
#       are not observable from page scripts and are not included here.

# --- RESPONSE ---
HTTP/1.1 200
content-type: application/json; charset=utf-8

{"answer":42,"items":[1,2,3]}
```

- **请求头**是页面 JS 能看到的那部分（fetch init / XHR setRequestHeader）；浏览器自动加的 UA/Referer/Accept-Encoding 等页面脚本拿不到，文件里用注释明确标注，不冒充完整报文。
- **敏感头不落盘、不转发**：`@pagetap/archive` 的 `sanitizeCaptureRecord` 统一过滤 `IGNORED_REQUEST_HEADERS`（默认 `cookie` / `authorization` / `proxy-authorization` / `x-api-key`）和 `IGNORED_RESPONSE_HEADERS`（默认 `set-cookie`），命中即整项丢弃（大小写不敏感）。落盘文件与转发载荷共用这一份规则。**以后要过滤更多头，直接往对应数组里加名字即可。**
- **body** 是响应字节按 UTF-8 解码后的原文，逐字写入，不解析、不重写。
- **接收端不做内容解析**：body 的解析、按 `Content-Type` 分流全部由下游服务负责；这一步不影响落盘文件。

**命名规则**：最后一级 path 段做文件名（`.txt`），父级段做目录，同一 URL 覆盖同一个文件。`https://api.example.com/v1/answer?limit=20&offset=0` → `answer_limit%3D20%26offset%3D0.txt`。每段与文件名都用 `safeSegment(encodeSegment(s))` 编码（`*`→`%2A`、结尾点补 `+`、DOS 保留字两侧加 `+`、幂等），跨平台安全。path 段含非法字符或过长时自动降级到 `<host>/` 直放。

**大小保护在扩展端**：响应体超过内建上限（8MB）时扩展会预跳过、不发送该 body，接收端只记一行 URL，不会出现半个坏文件。接收端不再有 `--max-body` / `TOO_LARGE`。

`urls.log` 格式：`本地时间戳 \t 类型 \t 状态码 \t 方法 \t URL \t [原因]`（原因列仅在有情况时出现，如 `TOO_LARGE(...)`、`not-json-record(...)`）。文件名与目录日期均使用本机本地时间。

> **找不到 `captures/` 时先看这里**：默认输出目录是平台 user data 下的 `captures/`（Windows：`%LOCALAPPDATA%\PageTap\captures\`），不是项目目录、也不是当前目录。启动第 2 行会打印 `output  <绝对路径>`，以那一行为准。想固定到别处：在用户级 `<user data>/config.json` 配 `out`（相对路径按该配置文件所在目录解析），或命令行 `--out` 传绝对路径（相对路径按敲命令时所在目录解析）。
>
> 目录结构里如果没有任何 `<host>/` 子目录，说明**一条带 body 的 JSON 记录都没收到**，此时按插件 README 的「诊断日志」逐环排查。

## 转发到下游服务

`--forward-url` 将**脱敏后的 `CaptureRecord` 批次**异步 POST 给任意下游 HTTP 服务，接收端不解析站点语义、不做内容分类：

```bash
npm run server -- --forward-url http://127.0.0.1:9000/ingest
```

| 项 | 说明 |
| --- | --- |
| 转发接口 | `POST <forward-url>`，body `{records: CaptureRecord[]}`（字段定义见 `@pagetap/protocol`） |
| 转发范围 | 全量转发（含 JSON / 非 JSON / 无 body 元信息），由下游按 `hasBody`、`requestHeaders` / `responseHeaders` 自行判断 |
| 脱敏 | 敏感 header 已在出口统一剔除，与落盘文件同一规则；`bodyBase64` 保留原始字节 |
| 转发机制 | 异步队列：批量 400ms、上限 50 条、超时 8s；失败丢弃并打日志，**本地落盘文件始终保留** |
| 下游实现 | 站点解析、入库去重、图片下载等由调用方负责；server 只提供通用事件与记录能力 |

下游示例：

```js
for (const rec of payload.records) {
  const ct = rec.responseHeaders?.['content-type'] ?? '';
  if (!rec.hasBody || !rec.bodyBase64) continue;
  const text = Buffer.from(rec.bodyBase64, 'base64').toString('utf8');
  const data = ct.includes('json') ? JSON.parse(text) : text;
  // 入库 / 忽略 / 报错由下游决定
}
```

## 替换存储后端

落盘能力本体在 [`@pagetap/archive`](../../packages/archive/README.md)：`CaptureStore` 接口（存储契约）+ `FileCaptureStore`（默认文件实现，`root` 调用方传）。`apps/server/src/storage.ts` 只是兼容层（保留原导出路径）。想改成落数据库，只需实现同一个接口，并在 `apps/server/src/index.ts` 顶部的构造处替换默认实现：

```ts
export interface CaptureStore {
  save(rec: CaptureRecord): void | Promise<void>;
  close?(): void | Promise<void>;
  stats?(): Record<string, number>;   // 可选，用于 [stats] / [done] 汇总
}
```

`save` 收到的是 Server 已统一脱敏的 `CaptureRecord`，不返回结果；失败通过日志与 `stats` 表达，绝不能把异常抛回接收链路。异步实现可返回 Promise，Server 只做错误隔离、不 `await`，避免阻塞 WebSocket 接收。WS 接收、内存环、`records`、`/call`、转发都无需改动；`--no-body` 只影响文件落盘，不影响转发。

## 排障

接收端侧的关键日志前缀是 `[PageTap][SRV]`：

| 现象 | 检查 |
| --- | --- |
| 没有 `WROTE FILE` | 看 `NO FILE reason=...`：常见 `hasBody!=true(client-never-cloned-body)`；其余环节按插件 README 的逐环判读表查 |
| `records` 服务有记录但下游没入库 | 曾因落盘路径超 Windows MAX_PATH（260）静默 skip（长查询参数）。已修复：写文件失败时自动降级到 `captures/<date>/long-<hash>.txt` 再落盘并转发；`--debug` 下会打印原异常。见 selftest 的「long query URL」用例 |
| `urls.log` 有 json 行但没文件 | `webRequest.onCompleted` 的元信息记录，`hasBody` 恒为 `false`，不代表抓到 body |
| 转发失败 | 看 `[forward]` 日志；失败只丢本批，本地文件仍在，可从 `captures/` 补 |
| 401 连不上 | `--token` 与扩展选项页 token 不一致 |
| 找不到 `captures/` | 看启动日志的 `output` 行；默认在平台 user data 的 `captures/`（Windows：`%LOCALAPPDATA%\PageTap\captures\`） |
