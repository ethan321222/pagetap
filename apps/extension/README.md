# PageTap（Chrome 插件）

Chrome MV3 扩展，**纯被动**监听页面内网络请求，把（按规则表决定发送的）响应体与元信息经 WebSocket 发给本地接收端。零界面依赖、无 CDP、无 `chrome.debugger`。另有一项独立能力「打开 URL」，放在动作测试台里，与采集链路完全隔离。

> 线协议契约见 [`@pagetap/protocol`](../../packages/protocol/README.md)；参考接收端见 [`apps/server/`](../server/README.md)。三者只通过 `ws://127.0.0.1:17890/pagetap` 通信，可各自独立运行与发布。

## 仓库定位

PageTap 是单一 monorepo，站点无关的通用采集工具：

| 目录 | 角色 | 依赖 |
| --- | --- | --- |
| `packages/protocol/` | 线协议契约（类型 + 传输常量） | 无 |
| `apps/extension/`（本包） | Chrome MV3 被动采集插件 | `@pagetap/protocol`（开发期） |
| `apps/server/` | 本地 WebSocket 接收端（落盘 / 转发） | `@pagetap/protocol` |

根 `package.json` 通过 npm workspaces 链接内部包，无需 `file:` 路径或 `.npmrc`。

## 目录说明

```
apps/extension/
├── src/                # MAIN/ISOLATED hook、SW、offscreen、protocol、open-page（.ts）
│   └── globals.d.ts    # 跨 realm 全局的 ambient 类型声明
├── popup/              # 采集状态 + 控制 +「动作测试台」入口按钮
├── actions/            # 动作测试台（独立扩展页）：打开 URL 等能力测试
├── options/            # 只有网络采集设置
├── dev/ icons/
├── manifest.json
├── dist/pagetap/       # 构建产物 → chrome://extensions 加载这个目录（gitignore）
├── scripts/            # 构建与桥接自测（.ts）
├── USAGE.md            # 通用使用文档：接口速查、抓取技巧与通用踩坑
├── FIRST-SCREEN.md     # SSR 首屏与前端分页的通用形态
├── COMMAND-CONTRACT.md # RPC 响应字段契约
├── test/               # isTrusted 验证页（见 MOUSE-CLICK-DESIGN.md）
│   └── istrusted-demo.html
├── tsconfig.json       # TypeScript 检查配置（typecheck）
└── package.json
```

本包根目录即源码根，构建脚本把非 JS/TS 文件复制进 `dist/pagetap/`（`dist/`、`node_modules/` 被排除）。

## 构建与热加载

```bash
npm run typecheck # TypeScript 类型检查（tsc --noEmit）
npm run build     # 一次性构建：源码 → dist/pagetap/
npm run dev       # watch：源码变化自动重建 + 本地 stamp server(17894)
npm run zip       # 构建并生成 dist/pagetap-0.1.0.zip
npm run selftest  # 桥接回归（vm 离线执行 content-bridge，验证缺 PAGETAP 全局时仍工作）
npm run icons     # 生成 3 个 PNG 图标
```

加载方式：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dist/pagetap/`。

`npm run dev` 时打开 `chrome-extension://<扩展ID>/dev/reload.html` 并留着这个标签页：它轮询构建号，发现新构建就调用 `chrome.runtime.reload()`。构建失败不会触发重载。这是 watch 重建 + 自动 reload，不是模块级 HMR（MV3 扩展页面不支持保留状态的 HMR）。

源码已 TS 化：源文件后缀为 `.ts`，类型信息集中在 `extension/src/globals.d.ts`。为保证桥接自测能用 `vm` 直接执行，源码保持**纯 JS 语法 + 少量 `as any`/可选参数标注**（Node 22 原生 type stripping 可剥离），跨 realm 全局类型由 `globals.d.ts` 提供，并用 `npm run typecheck` 静态检查。构建仅为**打包**，不改变运行行为：esbuild 按入口 key 输出 `.js`，`manifest.json` 和 HTML 的脚本引用路径（如 `protocol.js`）完全不变，每个入口打成一个自包含 IIFE（`splitting:false`，不生成跨文件 chunk）。`engines.node >= 22`（Node 直接运行 `.ts` 脚本需要 type stripping）。

## 动作能力（动作测试台）

popup 的「动作测试台」按钮会打开独立扩展页 `actions/actions.html`。**所有动作测试都在这个页面**，设置页只保留网络采集配置。

| 打开方式 | mode | 行为 |
| --- | --- | --- |
| 新标签 · 前台 | `tab` | `chrome.tabs.create`，默认方式 |
| 新标签 · 后台 | `background` | `active:false`，不抢焦点 |
| 新窗口 | `window` | `chrome.windows.create` |
| 复用当前页 | `reuse` | `chrome.tabs.update` 导航当前标签 |

输入可省略协议（自动补 `https://`）；只接受 http(s)，拒绝 `javascript:` / `data:` / `file:` 等。统一入口是 `PAGETAP_OPEN_PAGE.openPage()`，由 service worker 的 `MSG_COMMAND {cmd:'open', request}` 调用，popup 与未来的接收端下行命令共用这一处实现。不重发请求、不注入脚本、不碰 CDP。

同一页的第二张卡片是「获取页面 DOM」（`cmd:'getDom'`）：**只接受 tabId**。手上是 URL 时先用「查 tabId」（`cmd:'getTabIdByUrl'`，子串匹配、命中多个取第一个并告知）转换；`open` 返回的 tabId 会自动带入。默认读主 frame 的 `outerHTML`，可选 `innerText` 或 CSS selector；字符上限固定 100 万（代码写死，不提供配置项）。只读，不产生采集记录、不进 WebSocket。**后续所有动作能力一律只收 tabId**，需要 URL 就调 `getTabIdByUrl`。详细分层见 [`develop.md`](./develop.md) 第 11 节。

紧邻的「语义快照」卡片（`cmd:'getInteractives'`）提供给 AI 看的主输入：同样只收 `tabId`，只取可交互元素（按钮/输入框/链接等），每个带一个短命 `ref`（如 `@e3`），并产出文本摘要。它不是全量 DOM 翻译——按标签/role 筛候选、过滤隐藏节点、硬上限 300 元素 / 2 万字符。ref 只在本次快照内有效，页面变化后需重取；把它填进「点击元素」卡片的 ref 框即可按 ref 点击（`clickElement` 的 ref 优先于 selector）。只读、不进 WebSocket。详见 [`develop.md`](./develop.md) 第 11.1 节。

动作台第三张卡片是「等待加载完成」，提供**三种互相独立的等待方法**，调用方任选：`waitTabs`（SW `tabs.onUpdated` 的 `status==='complete'`）、`waitNavigation`（`webNavigation.onCompleted`）、`waitContent`（页面 `readyState` + `window.load`）。三者都只收 `tabId`，统一返回 `WaitLoadResult`；可选 `selector` 用于等待 SPA 数据渲染出的元素（load 完成不等于数据就绪）。超时写死 30 秒 / selector 15 秒。详细对比见 [`develop.md`](./develop.md) 第 11 节。

动作台第四张卡片是「滚动页面」（`cmd:'scroll'`）：同样只收 `tabId`，支持 `top`/`bottom`/`down`/`up`（步长默认 600px）、CSS selector 滚到元素、`auto`/`smooth`。只滚主 frame，不改 DOM、不派发合成事件，结果回传滚动前后位置。详细分层见 [`develop.md`](./develop.md) 第 11 节。

动作台第五张卡片是「浏览器动作」，五项能力共用同一个 `tabId`（均只收 tabId）；另有一项 `getPageState` 只通过下行 RPC 暴露（见下方），同属这一族：

| cmd | 能力 | 说明 |
| --- | --- | --- |
| `captureScreenshot` | 截图 | `captureVisibleTab`，非活动标签会先激活；返回 base64 dataUrl |
| `clickElement` | 点击元素 | `ref`（来自最近一次语义快照，优先）或 CSS selector + index，ISOLATED 执行 `element.click()` |
| `getPageMeta` | 页面元信息 | 标签事实 + 文档事实（title/lang/viewport/og 等） |
| `getPageState` | 页面运行时状态 | `visibilityState`/`hidden`/`hasFocus`/`windowFocused`/`readyState`/滚动位置——只读，站点无关；仅下行 RPC |
| `executeScript` | 执行脚本 | `scripting.executeScript` 注入，`world` 可选 MAIN/ISOLATED（大小写不敏感，非法值报错），结果上限 100 万字符 |
| `fetchPage` | 页面 fetch | 页面上下文显式请求，30s 超时 + 100 万字符上限，只接受 http(s)；`world:"MAIN"` 的请求才进采集记录（返回 `recorded` 字段提示） |

动作台第六张卡片是「标签工具」，三项纯 SW tabs API 的基础工具：

| cmd | 能力 | 入参 | 说明 |
| --- | --- | --- | --- |
| `getTabList` | 枚举标签 | 可选 `url` 子串 / `windowId` | **发现能力，不收 tabId**；只回元数据 `{tabId,url,title,active,windowId,status}`，不读页面内容。点列表行可把 tabId 填入所有输入框 |
| `activateTab` | 激活标签 | `tabId` | `tabs.update({active:true})` + 聚焦其窗口；聚焦失败只回 `focusError` |
| `closeTab` | 关闭标签 | `tabId` | 拒绝扩展页 / `chrome://`，防止误关动作台自身 |

这三个与 `getTabIdByUrl` 一样放在 `extension/src/` 根层（不是 `actions/` 家族），因为不涉及内容脚本或注入。除 `getTabList` 外仍遵守单一寻址：只收 tabId，URL 先转。

高内聚低耦合：`extension/src/actions/` 一个能力一个文件，统一由 `action-common.ts` 做 tabId 校验 / 重试 / 注入 / 错误归一化，共用的页面执行器是 `action-runner.ts`。`executeScript` / `fetchPage` 是**显式动作**（调用方指定代码或 URL），不是被动 hook 的重放，不写 CaptureRecord、不进 WebSocket；与最初「被动采集不重发、不注入」的约束是两条轨道。严格 CSP 页面把 world 切到 ISOLATED。详见 [`develop.md`](./develop.md) 第 11 节。

### 服务调用（接收端调用能力）

四层契约单源于 [`@pagetap/protocol`](../../packages/protocol/README.md)：传输层 `WsFrame`、事件流层 `CaptureEvent`、服务层 `ServiceCall` / `ServiceResult`、配置层 `ReceiverConfig`。

接收端通过同一条 WebSocket **调用服务并拿到回执**（同一 `id` 配对）：

```
→ {"type":"call","id":"c1","payload":{"name":"getInteractives","request":{"tabId":7}}}
← {"type":"callResult","id":"c1","payload":{"ok":true,"data":{...}}}
← {"type":"callResult","id":"c1","payload":{"ok":false,"error":{"name":"selector_timeout","message":"...","tabId":7,"via":"content"}}}
```

`pagetap-server` 提供两种等价入口：

- HTTP：`POST http://127.0.0.1:17890/call`，body 为 `ServiceCall`，返回 `ServiceResult`（所有失败——能力失败、非法入参、传输故障——都是 HTTP 200 + `ok:false`，错误类型看 `error.name`）。
- 编程式：`WsServer.call(service, timeoutMs)`，等待 `callResult`，45s 超时。

22 个服务中，18 个浏览器能力在扩展执行，`health` / `records` / `recordStates` / `entityState` 由接收端本地执行。采集控制（`pause`/`resume`/`reconnect`/`flush`）不是服务，被挡在本地。本地 UI 与下行调用共用 service worker 的 `dispatchService()`，一处实现；错误统一用 `ServiceError` 子类，跨线只传 `ServiceErrorWire`，`name` 是唯一判别字段。详见 [`develop.md`](./develop.md) 第 11.2 节。

## 数据链路

```
页面 fetch / XHR
      │  MAIN world hook（document_start，规则判定 send 才 res.clone() 读 body）
      ▼  window.postMessage
ISOLATED world 桥接  ── ArrayBuffer → base64，批量 60ms
      ▼  chrome.runtime.sendMessage
service worker  ── http(s) 守卫 / 补 tab 信息 / webRequest 元信息去重
      ▼
offscreen document  ── 持久 WebSocket + 断线重连 + 离线队列
      ▼  ws://127.0.0.1:17890/pagetap
pagetap-server  ── 落盘 / 可选转发（无状态 sink）
```

Service worker 会在空闲约 30 秒后被回收，所以 WebSocket 放在 offscreen document 里，不受 SW 生命周期影响。

## 采集来源与 body 读取

「抓什么」由**声明式规则表**决定（见下方「采集规则」），不是写死的 JSON-only。四条采集来源：

| 来源 | 处理方式 | 有 body？ |
| --- | --- | --- |
| `fetch` / `XHR` | MAIN world hook，规则命中 `send` 才 `res.clone()` 流式读取，受 `maxBodyBytes` 限制 | ✅ 规则 `send` 时 |
| `.m3u8` / `.mpd` / `.ts` / `.m4s` 等媒体 | 默认规则下 fallback 为 `skip`，不读字节 | ❌ 只记 URL |
| `<img>` / `<video>` / `<audio>` / `<source>` / `poster` / `srcset` | DOM 扫描 + MutationObserver；仅上报 URL | ❌ 只记 URL |
| 其他静态资源（JS/CSS/字体/HTML…） | `webRequest.onCompleted` 元信息（URL / 状态 / headers） | ❌ 只记 URL |

**第一版默认规则是 `GET + JSON → send`、其余 `→ skip`，所以默认只抓 GET 的 JSON 响应**（POST/PUT 的 JSON 也会落 `skip`）。图片走方案 A：PageTap 不抓图片 URL，仅上报 URL 与响应体，由下游自行处理。DOM 媒体扫描（`captureMediaDom`）与 webRequest 元信息（`captureWebRequestMeta`）默认都关。

首屏 SSR 内容（写在 HTML 里、不是 JSON）靠 `getDom(tabId)` 读渲染后的 DOM 补，不靠抓 HTML 响应体。你在选项页改规则可以让 `text/html → send`，HTML 响应体也会被克隆、落盘。**只有规则 `send` 才会 `res.clone()`**：视频流这类走 `tee()` 会无上限缓冲内存的，默认规则不会碰。扩展端负责 send/skip，接收端是无状态 sink——发来了 body 就落盘（.txt 原始报文），不再二次判定 JSON/MIME。

## 配置项（扩展选项页）

| 配置 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关 |
| `wsUrl` | `ws://127.0.0.1:17890/pagetap` | 修改后自动重连 |
| `token` | 空 | 需与服务端 `--token` 一致 |
| **`rules`** | GET+JSON→send / 其余→skip | **唯一的采集规则表**，见下方「采集规则」 |
| `captureFetch` / `captureXhr` | `true` | 两类 JS 请求开关 |
| `captureMediaDom` | `false` | DOM 媒体 URL 扫描（第一版关，图片交给下游从 JSON 提取） |
| `captureWebRequestMeta` | `false` | webRequest 元信息（第一版关） |
| `dedupeWebRequest` | `true` | 与 5 秒内同 URL 的 fetch/XHR 记录去重 |
| `maxBodyBytes` | `1048576`（1MB） | 单条响应体上限（字节），选项页按 MB 编辑；硬顶 8MB，超限不发送 body |
| `queueLimit` | `2000` | 断线时最多缓存条数，超出丢最旧的 |
| `batchMs` | `60` | 批量上报间隔（毫秒） |
| `debug` | `true` | 诊断日志总开关，关掉后扩展端完全静默 |

### 采集规则（对齐 HTTP 字段）

一条规则按顺序匹配，**第一条命中即生效**，字段之间是「且」关系：

```jsonc
{
  "id": "我的规则",
  "enabled": true,
  "match": {
    "url": "api.example.com",                       // URL 子串
    "method": ["GET"],                               // HTTP method（默认只 GET）
    "requestHeaders":  { "x-api-key": "abc" },       // 请求头，key 小写
    "responseHeaders": { "content-type": "json" }    // 响应头，key 小写；可加 accept-ranges / content-length 等任意头
  },
  "action": "send"   // send=发送并记录响应体 / skip=整个请求不发
}
```

- header 值是**忽略大小写的子串匹配**（`json` 命中 `application/json; charset=utf-8`）
- header 读不到（如跨域被隐藏）视为「无法判断」→ **fail-open 转发**，不会误丢
- 分两阶段：请求阶段看 `url/method/requestHeaders` 可提前拦截；响应阶段看全部字段做最终决定
- 服务端**不再**做 JSON/MIME 判定：扩展发了 body 就落盘，没 body 记 `urls.log`
- 单条响应体上限 `maxBodyBytes` 可在选项页配置（默认 1MB，最大 8MB 硬顶），超限则不发送 body、只记元信息

`captureBody` / `includeFilter` / `excludeFilter` 已移除，全部并入规则表。`maxBodyBytes` 保留为独立的大小配置项（不是 HTTP 过滤规则）。

## 核心约束对照

| 约束 | 实现 |
| --- | --- |
| ❌ 不用 `chrome.debugger` | manifest 无该权限 |
| ❌ 不主动重发请求 | 全程只读 `Response.clone()` / `xhr.response`，无任何 `fetch(url)` 回放 |
| ❌ 不碰 CDP | 无 `chrome.debugger`、无 DevTools 协议 |
| ✅ 纯被动监听 + 转发 | hook 在 `document_start` 注入，原 Promise / Response 原样、立即返回 |
| ✅ 响应体克隆后转发 | `res.clone()` 在页面读取 body 前同步调用，流式读取带硬上限并提前 `cancel()` |

额外做了轻量无痕处理：包装后的 `fetch` / `XHR.open` / `XHR.send` 保持原生 `name`、`length`，`toString()` 返回 `[native code]`；hook 内部所有代码都异常隔离，任何失败都不会改变页面行为。

## 诊断日志（排查「只有 urls.log、没有落盘文件」）

所有环节共用 `[PageTap]` 前缀，按 realm 分标签：**`[MAIN]` / `[BRIDGE]` / `[SW]` / `[OFF]` / `[SRV]`**。默认开启，扩展选项页的「输出诊断日志」可一键关掉。

**生效步骤（必做）**：代码改动后，① 在 `chrome://extensions` 点扩展卡片上的**重新加载**，并**刷新已打开的页面**；② 按 [`apps/server/README.md`](../server/README.md) 用 `npm run server -w pagetap-server -- --debug` 重启接收端。

| 标签 | 日志在哪看 |
| --- | --- |
| `[MAIN]` / `[BRIDGE]` | 目标网页按 F12 → Console，过滤 `[PageTap]`。`[MAIN]` 是页面 realm，`[BRIDGE]` 是 ISOLATED content script，两者都输出到页面 Console |
| `[SW]` | `chrome://extensions` → PageTap 卡片 → 点 **service worker** 链接弹出的 DevTools Console |
| `[OFF]` | 同一个扩展 DevTools；或在 `chrome://inspect` → Other 里找 offscreen document |
| `[SRV]` | 运行接收端 `npm run server -w pagetap-server`（`apps/server/`）的终端 |

**逐环判读表**（从上往下找，第一个对不上的就是断点）：

| 期望看到的日志 | 没有看到时说明 |
| --- | --- |
| `[PageTap][MAIN] script evaluated` | MAIN world content script **根本没注入**（扩展没 reload / `world: MAIN` 未生效 / 页面被排除） |
| `[PageTap][MAIN] FATAL: PAGETAP global missing` | `protocol.js` 没在 MAIN world 先执行，检查 manifest 的 `content_scripts` 顺序 |
| `[PageTap][MAIN] fetch hook INSTALLED` / `XHR hook INSTALLED` | hook 未安装，页面 `fetch` 不是原生函数或注入时机太晚 |
| `[PageTap][MAIN] FETCH #1 ...` | 页面请求没走被 hook 的 API（请求来自页面 Service Worker / iframe 沙箱 / 注入前已发出）；XHR 无编号日志，直接看 `XHR SEND/SKIP` |
| `[PageTap][MAIN] FETCH SEND ... rule=...` / `FETCH SKIP ... rule=...` | 规则判定结果：看 `rule=` 命中了哪条，`verdict=unknown` 是 header 读不到后 fail-open；`SKIP (request/response phase)` 说明规则把你想要的请求挡了，去选项页改 `rules` |
| `[PageTap][MAIN] BODY READ bytes=N` / `BODY PRE-SKIP via content-length` | `res.clone()` / 流式读取失败，或 `content-length` 超过 `maxBodyBytes`（选项页可调）触发预跳过 |
| `[PageTap][MAIN] postMessage OK` | 记录被 `buffered because bridgeReady=false` 卡住（等 config 或 500ms 兜底） |
| `[PageTap][BRIDGE] bridge INSTALLED protocolSource=...` | 若出现 `FATAL: PAGETAP global missing` 说明 ISOLATED 侧协议对象缺失。已修复：桥现在自带内联协议，此时会显示 `protocolSource=INLINE-FALLBACK` 并正常工作 |
| `[PageTap][BRIDGE] MESSAGE RECEIVED` | `sourceMatch=false` 也会照常接受（私有 TAG 才是真正的校验）；**完全没有这一行**才说明 MAIN → ISOLATED 断了 |
| `[PageTap][BRIDGE] RECORD ... hasBody=true b64len>0` | ArrayBuffer → base64 转换丢了 body，检查 `body -> base64 length=0` |
| `[PageTap][BRIDGE] FLUSH ... sendMessage OK` | `sendMessage FAILED/THREW`，看错误信息（SW 未唤醒等） |
| `[PageTap][SW] MSG_RECORDS batch ... sources={"fetch":...}` | 记录没到 service worker；注意 `sources` 里若只有 `webRequest`，说明来的全是元信息 |
| `[PageTap][SW] REC <source> status=...` | 被 `FILTERED OUT (non-http)` 挡掉（非 http(s) 协议）；webRequest 的 send/skip 由同一套 `rules` 判定 |
| `[PageTap][OFF] MSG_PUSH ... withBody=1` + `WS SENT batch` | offscreen 队列或 WebSocket 发送有问题，看 `WS CLOSED` / `QUEUE OVERFLOW` |
| `[PageTap][SRV] WROTE FILE <路径> bodyBytes=...` | 接收端收到但没落盘，看 `NO FILE reason=...`：常见 `no-body(metadata-or-skipped)` / `bodyBase64-empty-or-missing` / `--no-body` |

一条完整成功的 JSON 请求，日志长这样：

```
[PageTap][MAIN] script evaluated https://example.com/
[PageTap][MAIN] fetch hook INSTALLED (native length=1)
[PageTap][MAIN] FETCH #1 GET https://example.com/api/data
[PageTap][MAIN] FETCH SEND rule=json verdict=match status=200 mime=application/json ...
[PageTap][MAIN] BODY READ bytes=428 truncated=false ...
[PageTap][MAIN] postMessage OK send hasBody=true bytes=428 ...
[PageTap][BRIDGE] MESSAGE RECEIVED sourceMatch=true type=record hasPayload=true
[PageTap][BRIDGE] RECORD fetch hasBody=true b64len=572 skipReason=- queue=1 ...
[PageTap][BRIDGE] FLUSH -> chrome.runtime.sendMessage records=1 withBody=1
[PageTap][SW] MSG_RECORDS batch count=1 fromTab=... frameId=... sources={"fetch":1}
[PageTap][SW] REC fetch status=200 hasBody=true b64len=572 skipReason=- ...
[PageTap][OFF] MSG_PUSH records=1 withBody=1 ...
[PageTap][OFF] WS SENT batch records=1 sentTotal=1
[PageTap][SRV] WROTE FILE .../captures/2026-11-18/api.example.com/v1/data.txt bodyBytes=428 b64len=572 ...
```

**注意**：`urls.log` 里出现某条 URL **不代表抓到了 body** —— 那是元信息记录（webRequest / DOM / 被 skip），`hasBody` 恒为 `false`。只有 `[SRV] WROTE FILE` 才说明真的落盘了（.txt 原始报文文件）。

### 已修复：ISOLATED 桥接拿不到协议对象

首轮实测暴露的真实故障（日志证据）：

```
[PageTap][MAIN] >>> XHR JSON BODY type=text ...
[PageTap][MAIN] emit xhr json hasBody=true bytes=3089
[PageTap][MAIN] postMessage OK xhr json hasBody=true bytes=3089   ← body 读到了，也发出去了
content-bridge.js:19 [PageTap][BRIDGE] FATAL: PAGETAP global missing  ← 但桥直接退出
[PageTap][MAIN] stats {... "postOk":73 ...}
```

MAIN world 一切正常（73 次 `postMessage OK`，含 1 条 3089 字节的 JSON body），但 ISOLATED world 的 `content-bridge.js` 读不到 `globalThis.PAGETAP` 而立刻 `return`，于是 **73 条记录全部无人接收**。接收端只剩 `webRequest` 元信息，自然没有落盘文件。

原因：Chrome 不保证同一个 content script 文件在 `MAIN` 与 `ISOLATED` 两个 `content_scripts` 条目里都被求值（按路径去重），加上 MAIN 侧曾为"无痕"执行 `delete globalThis.PAGETAP`，ISOLATED 侧就完全没有协议对象了。这**不是权限或安全策略问题**，也**不是 MV3 不能读响应体** —— `webRequest` / `declarativeNetRequest` 确实读不到 body，但 MAIN world 包装 `fetch` / XHR 读的是页面自己的 `Response`，MV3 完全支持。

修复内容：
- `content-bridge.js` 改为**自包含**：`globalThis.PAGETAP` 缺失时用内联 `makeProtocol()` 构造同样的协议对象，并把 `P` 挂到 `PAGETAP_BRIDGE` 上供 `dom-scanner.js` 使用；日志会打印 `protocolSource=global-PAGETAP|INLINE-FALLBACK`。
- `main-world.js` 不再 `delete globalThis.PAGETAP`（去掉跨 world 顺序依赖）。
- 两处 `event.source !== window` 从「直接丢弃」改为「记一行 NOTE 后照常接受」，因为 ISOLATED realm 的 window 代理可能不相等，私有 `TAG` 才是可靠校验。

`npm run selftest` 可离线复现「无 PAGETAP 全局」场景并断言：桥仍能安装、仍能接收 `sourceMatch=false` 的消息、仍能把 ArrayBuffer 转 base64 并 `sendMessage`。

## 排障

| 现象 | 检查 |
| --- | --- |
| 扩展显示「未连接」 | 接收端是否已启动；`wsUrl` 是否为 `ws://127.0.0.1:17890/pagetap` |
| 一直连不上且提示 401 | 接收端 `--token` 与选项页 token 不一致 |
| 有 URL 但没有落盘文件 | 按上一节「诊断日志」逐环判读；多数情况是 MAIN → ISOLATED 的 `postMessage` 没通，或规则把该请求判成了 `skip`（默认只 send JSON） |
| 完全没有输出 | 选项页 `enabled`、`rules`（第一条命中的是不是 `skip`）；`chrome://extensions` 里确认扩展已启用并已重新加载 |
| 改了默认规则但不生效 | **设置存在 `chrome.storage` 里，会覆盖代码默认值**。之前在设置页点过「保存」的话，去选项页点「恢复默认设置」让新的 `GET+JSON` 规则生效 |
| 大响应被跳过 | 日志 `BODY PRE-SKIP via content-length`：响应声明超过 `maxBodyBytes`（选项页可调，默认 1MB / 硬顶 8MB）；调大该值可放宽 |
| 找不到 `captures/` 目录 | 看接收端启动日志的 `output` 行；默认相对**启动服务时的工作目录** |

## 边界

MAIN world hook 只能看到页面 JS 发起的请求；Service Worker、浏览器内部请求、HTTP/2 push 不在覆盖范围。跨源 `no-cors` 的 opaque response 没有可读 body。扩展需要 `<all_urls>` 主机权限，加载时 Chrome 会提示「读取和更改所有网站上的数据」，这是 MV3 注入与 `webRequest` 的前提。
