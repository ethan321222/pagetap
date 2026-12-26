# PageTap 开发文档（develop.md）

面向**开发者**的开发与维护指南。使用/安装说明见 [`README.md`](./README.md)，对外协议契约见 [`../../packages/protocol/README.md`](../../packages/protocol/README.md)，鼠标点击 / `isTrusted` 相关设计见 `MOUSE-CLICK-DESIGN.md`。

---

## 1. 项目拓扑

PageTap 是单一 monorepo，根 `package.json` 用 npm workspaces 管理全部包：

| 目录 | 包名 | 角色 | 依赖 |
| --- | --- | --- | --- |
| `packages/protocol/` | `@pagetap/protocol` | 线协议契约（类型 + 传输常量） | 无 |
| `apps/extension/`（本包） | `pagetap` | Chrome MV3 被动采集插件 | `@pagetap/protocol`（开发期） |
| `apps/server/` | `pagetap-server` | 本地 WebSocket 接收端（落盘 / 转发） | `@pagetap/protocol` |
| `apps/cli/` | `@pagetap/cli` | 计划中的 CLI（bin `pt`） | `@pagetap/protocol`（仅设计稿，未实现） |

**单源约束**：所有包通过 workspace 依赖 `"@pagetap/protocol": "*"` 引用同一份协议包，无 `file:` 路径、无 `.npmrc`，协议常量与类型只在 `packages/protocol/` 定义。

---

## 2. 环境与构建

- 要求 **Node >= 22**（`package.json` 的 `engines.node`；`scripts/*.ts` 依赖 Node 原生 type stripping 直接运行）。
- 依赖仅在 devDependencies（esbuild + typescript + @types/chrome + @types/node），插件运行时零依赖。

```bash
npm install        # 安装 esbuild / typescript
npm run typecheck  # tsc --noEmit 类型检查
npm run build      # 一次性构建：源码 → dist/pagetap/
npm run dev        # watch 重建 + 本地 stamp server(17894)，配合 reload.html 自动重载
npm run zip        # 构建并打包 dist/pagetap-0.1.0.zip
npm run selftest   # 桥接回归（vm 执行 content-bridge，见 §9）
npm run icons      # 从 icon-source.png 生成 3 个 PNG 图标
```

加载：`chrome://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选 `dist/pagetap/`。

---

## 3. 架构总览

### 3.1 四个 JS realm

插件在**四个完全隔离的 realm** 里各跑一段代码，它们之间只能靠 `postMessage` / `chrome.runtime.sendMessage` 通信：

| Realm | 源文件 | 注入/加载方式 | 能做什么 |
| --- | --- | --- | --- |
| **MAIN world**（页面 JS realm） | `main-world.ts` | manifest `content_scripts` 的 `world: "MAIN"`，`document_start` | 包装 `fetch` / XHR，读页面自己的 `Response`；**不能碰 `chrome.*`** |
| **ISOLATED world**（扩展 realm） | `content-bridge.ts` + `dom-scanner.ts` | `world: "ISOLATED"` | 收 MAIN 的 postMessage，转 base64，`runtime.sendMessage` |
| **service worker** | `service-worker.ts` | manifest `background.service_worker` | `importScripts` protocol，补 tab 上下文、webRequest 元信息、去重 |
| **offscreen document** | `offscreen.ts` | SW 用 `chrome.offscreen.createDocument` 创建 | 持有持久 WebSocket（SW 空闲约 30s 会被回收，socket 放这里） |

### 3.2 数据链路

```
页面 fetch / XHR
      │  MAIN world hook（两阶段规则判定，send 才 res.clone() 读 body）
      ▼  window.postMessage（TAG: __pagetap_v1__）
ISOLATED world 桥接  ── ArrayBuffer → base64，批量 60ms / 32 条
      ▼  chrome.runtime.sendMessage({ type: PAGETAP_RECORDS })
service worker  ── http(s) 守卫、补 tabId/frameId、webRequest 去重
      ▼  chrome.runtime.sendMessage({ type: PAGETAP_PUSH })
offscreen document ── 持久 WebSocket + hello 握手 + 断线重连 + 离线队列
      ▼  ws://127.0.0.1:17890/pagetap
pagetap-server  ── 落盘 / 可选转发（无状态 sink）
```

### 3.3 规则引擎：唯一决策点

「抓什么」由 `protocol.ts` 里的 `decide(rules, ctx)` 决定，**四个 realm 共用同一个函数**。分两阶段：

- **请求阶段**：`ctx = { url, method, requestHeaders }`，可提前 skip（不读 body、不发记录）。
- **响应阶段**：`ctx = { url, method, requestHeaders, responseHeaders, status }`，最终 send/skip。

被 skip 的请求**完全不发送**；send 才读 body（受 `maxBodyBytes` 限制）并转发。详见 §6。

---

## 4. 源文件职责

```
apps/extension/src/
├── protocol.ts        # 共享协议 + 规则引擎（createProtocol() → globalThis.PAGETAP）
├── open-page.ts       # 新能力：打开 URL（tab/background/window/reuse），与采集无关
├── main-world.ts      # MAIN world hook：包装 fetch/XHR（boot()）
├── content-bridge.ts  # ISOLATED bridge：ArrayBuffer→base64、批量上报（boot()，含内联 fallback）
├── dom-scanner.ts     # <img>/<video>/<audio>… 媒体 URL 扫描（boot()）
├── service-worker.ts  # SW：调度 + webRequest 元信息（importScripts，顶层代码）
├── offscreen.ts       # WebSocket + 重连 + 队列（boot()）
└── globals.d.ts       # 跨 realm ambient 类型（re-export 自 @pagetap/protocol）

apps/extension/
├── popup/             # 弹窗：连接状态 + 控制 +「动作测试台」入口按钮
├── actions/           # 动作测试台（独立扩展页）：打开 URL 等能力测试，不放进设置
├── options/           # 选项页：只有网络采集配置（接收端 / 规则 / 采集行为）
├── dev/reload.{html,ts} # 仅开发用：轮询构建号自动 reload
├── icons/             # brand.svg + icon-source.png + 3 尺寸 PNG
└── manifest.json

apps/extension/scripts/
├── build-extension.mjs   # esbuild 打包 + 静态文件复制 + watch/stamp
├── bridge-regression.ts  # selftest：vm 执行 content-bridge 的离线回归
└── gen-icons.ts          # 图标生成

apps/extension/test/istrusted-demo.html  # isTrusted 验证页
```

### 构建产物与源码的隔离

`build-extension.mjs` 的 `ENTRIES` 用 **key（产物相对路径）→ 源文件** 映射打包成 `.js`，`copyStatic()` 对顶层项使用**白名单**：目录只进 `STATIC_DIRS = ['src', 'popup', 'options', 'actions', 'dev', 'icons']`，文件只进 `STATIC_FILES = ['manifest.json']`；目录内再过滤 `.js` / `.ts` 与 `EXCLUDED_NAMES = ['node_modules', 'dist', '.git', 'icon-source.png']`。所以：

- **本包根目录即源码根**：`README.md`、`develop.md`、`USAGE.md`、`FIRST-SCREEN.md`、`COMMAND-CONTRACT.md`、`package.json`、`tsconfig.json`、`scripts/`、`test/` 等项目文件均不会进入插件包；新增顶层插件资源目录需同时加入 `STATIC_DIRS`。
- 新增 `.ts` 入口要在 `ENTRIES` 加一行，并在 manifest 或 HTML 里引用产物 `.js` 路径。

---

## 5. 核心设计决策与硬约束

| 决策 | 原因 / 约束 |
| --- | --- |
| 不手写 IIFE，esbuild `format: 'iife'` 打包 | 源码直接顶层代码或具名 `boot()`/`createProtocol()`；作用域隔离交给 esbuild，避免双重包裹 |
| 有 early-return 守卫的 realm 用 `boot()` 入口 | 顶层不能写 `return`，而 `if(!P) return` 这类守卫必须有函数承载 |
| 规则引擎单一数据源（`decide`） | 「抓什么」只在 protocol.ts 一处定义，四 realm 共用；改规则不散落 |
| server 是**无状态 sink**，信任 `decision` | 扩展发了 body 就落盘，没 body 记 `urls.log`；不再有第二套 JSON/MIME 判定（`isJsonRecord` 已删） |
| 源码保持**纯 JS 语法**（TS superset） | `bridge-regression` 用 `vm` 直接执行 content-bridge，需 esbuild 能剥离类型；**不能用 enum / namespace / 参数属性** |
| hook 伪装原生函数（`cloak`） | 必须用真 `function` + `arguments`，`name`/`length`/`toString()` 伪装 `[native code]` |
| 异常全程隔离 | MAIN/ISOLATED 注入代码每行 try/catch，任何失败不改变页面行为 |
| 纯被动，不重发请求 | 只读 `res.clone()` / `xhr.response`，无 `fetch(url)` 回放、无 CDP、无 `chrome.debugger` |
| 命名统一 `pagetap` | 不要引入 `netcap` 字样 |
| header key 一律小写 | 对齐 HTTP 标准（RFC 7230 header 名大小写不敏感） |

---

## 6. 规则引擎

### 6.1 结构

```ts
interface CaptureRule {
  id: string;
  enabled: boolean;
  match: {
    url?: string;                             // URL 子串（忽略大小写）
    method?: string[];                        // 精确 HTTP method
    requestHeaders?: Record<string, string>;  // key 小写
    responseHeaders?: Record<string, string>; // key 小写；content-type / content-length / accept-ranges 等任意头
  };
  action: 'send' | 'skip';
}
```

### 6.2 语义

- 规则**按顺序匹配，第一条命中即生效**；`match` 内字段是「且」关系。
- header 值是**忽略大小写的子串匹配**（`json` 命中 `application/json; charset=utf-8`）。
- 判定结果：`match`（命中）→ 用该规则 action；`nomatch`（明确不匹配）→ 继续下一条；`unknown`（**读不到该字段**，如 CORS 隐藏了响应头）→ **fail-open 直接 send**，绝不误丢。
- 没有规则命中时，默认 `send`（fail-open）。

### 6.3 默认规则

```ts
rules: [
  { id: 'json', enabled: true, match: { responseHeaders: { 'content-type': 'json' } }, action: 'send' },
  { id: 'fallback', enabled: true, match: {}, action: 'skip' }
]
```

即：JSON 响应 send，其余 skip。用户在选项页改成什么就是什么（存 `chrome.storage.local`，优先于代码默认）。

### 6.4 `maxBodyBytes` 是大小护栏，不是规则

`maxBodyBytes`（默认 1MB，选项页可调）只限制「读多少 body」，**不进规则引擎、不是 HTTP 头**。超限（content-length 预判或实际读取）则不发送 body、只发元信息。`BODY_HARD_CAP = 8MB` 是**不可配的绝对天花板**，防 `clone()` 撑爆内存并守住接收端 16MB WS 帧上限。

---

## 7. 协议契约与类型单一数据源

- **唯一权威契约**：`@pagetap/protocol`（`packages/protocol/`）。按语义分四层：传输层 `WsFrame`（hello/welcome/ping/pong/event/call/callResult）、事件流层 `CaptureEvent` / `CaptureRecord`、服务层 `ServiceSchemas` / `ServiceCall` / `ServiceResult` / `ServiceError`、配置层 `ReceiverConfig`；零依赖，编译产出 `dist/index.js` + `dist/index.d.ts` 供各端共同引用。
- `globals.d.ts` 从它 **re-export** 共享类型（`HeaderBag`/`CaptureRule`/`RuleDecision`/`PageTapConfig`），避免两套定义漂移。
- `scripts/protocol-typecheck.ts` 在 `npm run typecheck` 时编译期验证契约自洽、第三方可用。
- `content-bridge.ts` 里有**内联 fallback** `makeProtocol()`：当 ISOLATED realm 拿不到 `globalThis.PAGETAP` 时用（历史故障，见 README「已修复」）。**改 protocol.ts 必须同步改它**，否则 `selftest` 的形状一致性断言会失败。

> 关键契约点：`skip` 的记录**根本不会出现在 `records` 消息里**，接收端无需二次过滤；`decision`/`rule`/`verdict`/`scope` 是诊断信息，接收端不要据此改落盘行为。

---

## 8. 常见开发任务 checklist

### 8.1 新增一个配置项（如 `captureXhr` 这种布尔开关）

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `@pagetap/protocol` | `PageTapConfig` 加字段（对外契约） |
| 2 | `src/protocol.ts` | `DEFAULTS` 加默认值 |
| 3 | `src/content-bridge.ts` | 内联 fallback 的 `DEFAULTS` **同步加** |
| 4 | （若 MAIN world 要用） | `MAIN_CONFIG_KEYS` 加 key（protocol.ts + fallback 两处） |
| 5 | 消费该配置的 realm | 如 `service-worker.ts` / `offscreen.ts` / `dom-scanner.ts` / `main-world.ts` |
| 6 | `options.html` + `options.ts` | 加输入控件 + `fill`/`read` 逻辑（BOOL/TEXT/NUM 三组，或 `MB_FIELD` 这种换算字段） |
| 7 | `README.md` + 本文件 | 配置表同步 |

### 8.2 新增一个规则字段（如 status 范围、新 header）

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `@pagetap/protocol` | `CaptureRule.match` 加字段 |
| 2 | `src/protocol.ts` | `evalCondition` 加判定逻辑 |
| 3 | `src/content-bridge.ts` | fallback 的 `evalCondition` **同步加** |
| 4 | `options.ts` | `DraftRule` + `ruleCard` + `buildRules` 加 UI 字段 |
| 5 | `options.html` | 加输入框 |
| 6 | `../../packages/protocol/README.md` | 规则结构示例同步 |

### 8.3 改 WS 路径 / 端口

路径必须在**两端同时改**，否则连不上：

- 插件侧：`protocol.ts` 的 `DEFAULTS.wsUrl`（默认 `ws://127.0.0.1:17890/pagetap`）+ content-bridge fallback 同步。
- 接收端侧：`apps/server/src/config.ts` 的 `path`/`port` 默认值 + `--path`/`--port` 参数。
- 协议常量：`@pagetap/protocol` 的 `DEFAULT_WS_URL` / `DEFAULT_WS_PATH`。

### 8.4 新增一个 content script / 入口

1. 新建 `.ts` 源文件（顶层代码或 `boot()` 入口，不手写 IIFE）。
2. `build-extension.mjs` 的 `ENTRIES` 加一行 `'src/xxx': 'src/xxx.ts'`。
3. `manifest.json` 的 `content_scripts.js` 里引用 `src/xxx.js`（**注意顺序**：`protocol.js` 必须在依赖它的脚本之前）。

### 8.5 改协议消息（加字段 / 加消息类型）

1. `@pagetap/protocol` 改 `WsFrame` / `ServiceSchemas` / `CaptureRecord`。
2. 插件侧对应 realm 改发送逻辑。
3. `apps/server/src/ws-server.ts` + `index.ts` 改接收处理。
4. `scripts/protocol-typecheck.ts` 补契约用例。

---

## 9. 测试体系

| 命令 | 作用 | 关键点 |
| --- | --- | --- |
| `npm run typecheck` | 根命令一次检查全部 workspace 的 `tsc --noEmit` | 含 `@pagetap/protocol` 的契约类型 |
| `npm run selftest -w pagetap` | `bridge-regression.ts`：vm 执行 content-bridge，复现「无 PAGETAP 全局」故障 | 用 esbuild bundle 后喂 vm，源码仍保持纯 JS 语法 |
| `npm run selftest -w pagetap-server` | 接收端端到端（握手/token/帧长/落盘） | 用 Node 22 内置 WebSocket 客户端 |
| `npm run forward-test -w pagetap-server` | 转发回归 | 验证 forward-url 链路 |

**占位域名测试原则**：所有运行时验证都用 `example.com` / `example.org` 等保留域名，不请求真实外部站点。

改完 protocol.ts / content-bridge.ts 后，务必同时跑 `typecheck` + `build` + `test`（根命令），因为三者各覆盖不同维度（类型 / 打包 / 运行时）。

---

## 10. 端到端联调

```bash
# 1. 启动接收端（独立终端，仓库根执行）
npm run server -w pagetap-server -- --debug

# 2. 构建并加载扩展
npm run build
#    chrome://extensions → 开发者模式 → 加载 apps/extension/dist/pagetap/

# 3. 打开任意占位域名页面，触发请求，看日志
#    [MAIN]/[BRIDGE] → 页面 F12 Console 过滤 [PageTap]
#    [SW]/[OFF]      → chrome://extensions → PageTap 卡片 → service worker
#    [SRV]           → 接收端终端
```

接收端参数（默认值见括号）：`--host(127.0.0.1) --port(17890) --path(/pagetap) --out(./captures) --token --forward-url --no-body --no-urls --verbose --debug --quiet`。

改代码后必须：① 重新构建；② `chrome://extensions` 点「重新加载」并**刷新已打开页面**；③ 重启接收端（如改了 server）。

---

## 11. 动作能力（与采集隔离）

这些是**新能力**，不属于网络采集模块。除 `getTabList`（发现能力，不收 tabId）外全部**只接受 tabId**，都不产生 CaptureRecord、不进 WebSocket、不用 debugger / CDP。前半部分能力（open / getDom / wait / scroll / 截图 / 元信息 / click）不改采集链路；`executeScript` / `fetchPage` 是用户**显式指定**的动作能力，会注入代码或在页面上下文发请求，但**不是**被动 hook 的重放，也不写采集记录——与采集模块零耦合。

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 打开能力 | `src/open-page.ts` | `PAGETAP_OPEN_PAGE.openPage({url, mode, active, tabId, index})`；四种 mode：`tab` / `background` / `window` / `reuse`；只接受 http(s)；始终 resolve `{ok, url, mode, tabId?, windowId?, error?}` |
| 读 DOM 能力（SW 侧） | `src/get-dom.ts` | `PAGETAP_GET_DOM.getDom({tabId, format?, selector?, frameId?})`；**只接受 tabId**，`chrome.tabs.sendMessage` 转发 |
| 语义快照能力（SW 侧） | `src/get-interactives.ts` | `PAGETAP_GET_INTERACTIVES.getInteractives({tabId, selector?})`；**只接受 tabId**，主 frame；回 `{elements, text, count, truncated}`；重试 3 次 |
| 语义快照能力（页面侧） | `src/interactives-runner.ts` | ISOLATED content script；按标签/role 挑候选（约 9 类）、过滤隐藏节点、每项生成临时 `ref`（`@eN`），产出文本摘要；上限 300 元素 / 2 万字符；把 ref→DOM 的 Map 发布到 `globalThis.PAGETAP_INTERACTIVE_REFS` |
| URL→tabId 能力 | `src/tab-lookup.ts` | `PAGETAP_TAB_LOOKUP.getTabIdByUrl({url})`；全仓**唯一**的 URL 定位实现，命中多个取第一个并回传 `matchedTabs` |
| 标签枚举能力 | `src/tab-list.ts` | `PAGETAP_TAB_LIST.listTabs({url?, windowId?})`；纯 `chrome.tabs.query`，只回传元数据 `{tabId,url,title,active,windowId,status}`，**不收 tabId**（发现能力） |
| 激活标签能力 | `src/activate-tab.ts` | `PAGETAP_ACTIVATE_TAB.activateTab({tabId})`；`tabs.update({active:true})` + `windows.update({focused:true})`，聚焦失败不否定激活 |
| 读 DOM 能力（页面侧） | `src/dom-reader.ts` | ISOLATED content script，回传 `outerHTML` / `innerText` / selector 片段，固定截断到 100 万字符 |
| 等待方式 #1 | `src/wait-tabs.ts` | `PAGETAP_WAIT_TABS.waitByTabs({tabId, selector?})`；`chrome.tabs.onUpdated` 的 `status==='complete'` |
| 等待方式 #2 | `src/wait-navigation.ts` | `PAGETAP_WAIT_NAV.waitByNavigation({tabId, selector?})`；`chrome.webNavigation.onCompleted`（需 `webNavigation` 权限） |
| 等待方式 #3 | `src/wait-content.ts` | `PAGETAP_WAIT_CONTENT.waitByContent({tabId, selector?})`；页面自报 `readyState` + `window.load` |
| 页面探针（共用） | `src/load-probe.ts` | ISOLATED content script，回答 `probeLoad` / `waitLoad` / `waitSelector`；只负责 load 状态与 selector 等待，三种等待方式复用 |
| 滚动能力（SW 侧） | `src/scroll-page.ts` | `PAGETAP_SCROLL_PAGE.scrollPage({tabId, direction?, pixels?, selector?, behavior?})`；**只接受 tabId**，转发到页面侧并回传滚动位置 |
| 滚动能力（页面侧） | `src/scroller.ts` | ISOLATED content script，执行 `window.scrollTo` / `scrollIntoView`，不改 DOM、不派发合成事件 |
| 动作公共地基 | `src/actions/action-common.ts` | `PAGETAP_ACTION_COMMON`：tabId 校验、页面标签查找、content-script 投递重试、MAIN 注入封装、错误归一化；**不含任何能力实现逻辑** |
| 动作页面执行器 | `src/actions/action-runner.ts` | ISOLATED content script，只回答 `getPageMeta` / `clickElement`；无 eval、无注入 |
| 截图能力 | `src/actions/capture-screenshot.ts` | `PAGETAP_CAPTURE_SCREENSHOT.capture({tabId, format?, quality?})`；纯 `chrome.tabs.captureVisibleTab`，非活动标签会先激活 |
| 点击能力 | `src/actions/click-element.ts` | `PAGETAP_CLICK_ELEMENT.click({tabId, ref?, selector?, index?})`；**ref 优先**（从最近一次 getInteractives 快照解析，经 `PAGETAP_INTERACTIVE_REFS`），否则用 selector；委派 action-runner 执行 `element.click()` |
| 元信息能力 | `src/actions/get-page-meta.ts` | `PAGETAP_GET_PAGE_META.get({tabId})`；合并 SW 的标签事实 + 页面侧文档事实 |
| 脚本能力 | `src/actions/execute-script.ts` | `PAGETAP_EXECUTE_SCRIPT.execute({tabId, code, world?})`；`chrome.scripting.executeScript` 注入，结果序列化上限 100 万字符 |
| fetch 能力 | `src/actions/fetch-page.ts` | `PAGETAP_FETCH_PAGE.fetchPage({tabId, url, method?, headers?, body?, credentials?, world?})`；页面上下文显式请求，30s 超时 + 100 万字符上限 |
| 关闭标签能力 | `src/close-tab.ts` | `PAGETAP_CLOSE_TAB.closeTab({tabId})`；`tabs.remove`，拒绝扩展页 / `chrome://`（防止误关动作台自身） |
| 服务入口 | `src/service-worker.ts` | `dispatchService(ServiceCall)` 是**唯一**能力分派点；`MSG_COMMAND`（本地 UI）与 `MSG_RPC`（接收端下行，经 offscreen 转发）共用它；`RPC_ALLOWED` 由 `SERVICE_NAMES` 减去 4 个接收端本地服务派生 |
| 测试 UI | `actions/actions.html` | 独立扩展页；**所有动作测试放这里**，不放进设置 |
| 弹窗入口 | `popup/popup.ts` | 仅打开 `chrome.runtime.getURL('actions/actions.html')` |
| 设置页 | `options/` | 只保留网络采集配置 |
| 公开契约 | `@pagetap/protocol` | `ServiceSchemas` / `ServiceCall` / `ServiceResult` / `ServiceError` 类层级 + `serializeError` / `deserializeError`；各领域 `*Request` / `*Data`；传输层 `WsFrame` 与 `validateCall` |

**单一寻址约定（必须遵守）**：所有动作能力**只认 `tabId`**。调用方手上是 URL 时，先调 `getTabIdByUrl` 换成 tabId，再调具体能力。不要在任何新能力里重复实现 URL 匹配，也不要做「当前活动页」兜底——动作测试台自己就是一个 tab，会指向错误目标。

**唯一例外：发现能力不收 tabId。** `getTabList` 与 `getTabIdByUrl` 是"找 tabId"的入口，没有目标 tabId 可言：前者枚举全部标签（可按 URL 子串 / windowId 过滤，只回元数据），后者按 URL 子串解析单个。它们不是动作能力，也不会读页面内容。其余所有能力（含 `activateTab` / `closeTab`）一律只收 tabId。

**标签工具**：`getTabList` 的 `url` 过滤大小写不敏感，结果按 `windowId` 再 `tabId` 排序，稳定输出。`activateTab` 激活后额外 `windows.update({focused:true})` 让后台窗口可见；聚焦失败只回传 `focusError`，不否定激活本身。`closeTab` 明确拒绝 `chrome-extension:` / `chrome:` / `about:` 等内部页，避免调用方把动作测试台自己关掉。三者均纯 SW tabs API，不注入内容脚本、不进采集链路。

| 场景 | 链路 |
| --- | --- |
| 已知 URL，要读 DOM | `getTabIdByUrl(url)` → `tabId` → `getDom(tabId)` |
| 先开页面再读 DOM | `open(url)` → 返回的 `tabId` → `getDom(tabId)`（动作台自动带入） |

`getDom` 细节：`chrome:` / `chrome-extension:` 等无 content script 的页面直接拒绝；默认 `frameId:0`（只读主文档，避免 iframe 抢答）；上限固定 **100 万字符**，写死在 `dom-reader.ts` 的 `MAX_CHARS`，不暴露为请求参数、UI 无输入框；读取失败重试 3 次（250ms 间隔）并给出明确错误。字符数按 JS 字符串长度计，中文/英文各 1，多数 emoji 占 2。

**三种等待加载方式（互相独立，调用方任选）**：

| 方法 | 信号源 | 特点 |
| --- | --- | --- |
| `waitByTabs` | SW `tabs.onUpdated` 的 `status==='complete'` | 最通用；排除 `about:blank`，避免 open 返回瞬间误判 |
| `waitByNavigation` | `webNavigation.onCompleted`（frame 0） | 导航级事件；若调用前已完成，用 `tabs.get` 防止死等（不调用其他能力） |
| `waitByContent` | 页面 `readyState==='complete'` + `window.load` | 最贴近页面自身；旧页面需刷新才会注入新探针 |

三者都只收 `tabId`，可选 `selector`；统一返回 `WaitLoadResult {ok, via, tabId, url, status, selectorMatched, selectorSkipped, elapsedMs, timedOut, error}`。超时写死 30 秒，selector 15 秒，都不暴露为参数。**load 完成 ≠ SPA 数据就绪**：需要等数据渲染时传 `selector`，探针用 `MutationObserver` + 100ms 轮询等待元素出现。`webNavigation` 权限已在 manifest 申请；三种方式与采集链路零耦合，不产生 CaptureRecord、不进 WebSocket。

链路：`open(url)` → `tabId` → 任选一种 wait → `getDom(tabId)`。

**滚动页面**：`PAGETAP_SCROLL_PAGE.scrollPage({tabId, direction?, pixels?, selector?, behavior?})`，`cmd:'scroll'`。`direction` 为 `top`/`bottom`/`down`/`up`（默认 `down`），`pixels` 默认 600、上限 10 万；传 `selector` 则 `scrollIntoView`，优先于方向；`behavior` 默认 `auto`，`smooth` 是异步的、返回时位置可能还没到终点。只滚主 frame（frameId 0），不改 DOM、不派发合成事件、不产生采集记录。结果含 `before → scrollY / maxScroll` 与视口/文档高度，便于验证是否真的滚了。发送失败重试 3 次（250ms），旧页面需刷新才会注入新脚本。

**动作家族的模块划分（高内聚低耦合）**：

- `src/actions/` 一个能力一个文件，每个文件只 `Object.freeze` 出一个 `globalThis.PAGETAP_*` 入口，SW 通过 `importScripts` 装配。
- **共用地基只有 plumbing**：`action-common.ts` 负责 tabId 校验、页面标签查找、content-script 投递重试、`chrome.scripting.executeScript` 封装、错误归一化；里面**没有任何能力实现逻辑**。
- **两种执行策略**：DOM 轻操作（meta / click）走 ISOLATED 消息，不注入代码；代码执行 / fetch 走 `scripting.executeScript`，`world` 可选 `MAIN`（可见页面 JS，但严格 CSP 可能拦 `eval`）或 `ISOLATED`（不受页面 CSP 影响）。脚本注入函数必须**自包含**——`chrome.scripting` 序列化函数源码，不能闭包引用外部变量，输入一律走 `args`。
- 所有动作统一 `fail()` 形状：`{ok:false, tabId, error}`；成功结果各自定义，但都带 `tabId` 与 `elapsedMs`。

`executeScript` / `fetchPage` 说明：`fetchPage` 默认 `ISOLATED` world，用页面 origin/cookie 发**调用方显式给定的**请求，超时写死 30s、响应体上限 100 万字符、只接受 http(s)；它不是被动 hook 的重放，不写 CaptureRecord。`executeScript` 默认 `MAIN` world，`await` 返回值，字符串化后上限 100 万字符。截图会激活非活动标签（`activated:true` 标记）。

测试步骤：重新加载扩展 → popup 点「动作测试台」→ 打开 URL 后 tabId 自动带入各卡片 → 在「浏览器动作」卡片依次试元信息 / 截图 / 点击 / 执行脚本 / fetch。脚本框可填 `document.title`；fetch 填 `https://...`；严格 CSP 页面把 world 切到 ISOLATED。

「标签工具」卡片可先点「列出标签」看所有标签的元数据，点任意行把 tabId 填入全部输入框，再试激活 / 关闭。三个工具只改标签状态，不读页面内容。

**注意**：`executeScript` / `fetchPage` 属于显式动作，与最初「不主动重发请求 / 不注入脚本」的被动采集约束是两条轨道——前者是调用方明确要求的行为，后者约束的是采集模块。两者都不进 WebSocket、不产生采集记录。

后续能力继续加在 `actions/` 页与 `src/actions/`，在 `MSG_COMMAND` 上新增 cmd，**参数只收 tabId**、复用 `action-common`；**不要往 options 里加动作测试**。

### 11.1 语义快照 `getInteractives`（给 AI 的主输入）

这是「把页面读给模型听」的能力，与 `getDom`（原样 DOM）定位不同。它**不是**全量 DOM 的翻译：`interactives-runner.ts` 在页面侧按标签/role 挑候选（`a[href]`、`button`、`input`、`select`、`textarea`、`summary`、`[contenteditable]`、`[role]`、`[tabindex]`），过滤隐藏节点（`display:none` / `visibility:hidden` / `aria-hidden` / 无 layout box），每个幸存元素生成一个**短命 ref**（`@e1`、`@e2`…），再产出文本摘要。硬上限写死 300 元素 / 2 万字符 / 3 万字符整包，**不是请求参数**。

- `name` 取值优先级：`aria-label` > `aria-labelledby` > `placeholder` > `title` > `value`（仅按钮类）> `alt` > 文本；密码框永不回显 value。
- ref 只在**本次快照内有效**，页面一变就过期；调用方每次操作后应重新快照。ref→DOM 的映射发布在 `globalThis.PAGETAP_INTERACTIVE_REFS`，`clickElement({tabId, ref})` 据此定位（ref 优先于 selector）。
- 只读：不改 DOM、不派发合成事件、不进 WebSocket、不产生采集记录；主 frame（frameId 0）限定。
- 链路：`open(url)` → `tabId` → `wait…(tabId)` → `getInteractives(tabId)` → 读 `text`/`elements` → `clickElement(tabId, ref)` → 再 `getInteractives(tabId)` 验证结果。

动作测试台第三张卡片「语义快照」可直接试：填入 tabId（open 后自动带入）→ 生成快照 → 把输出里的 `@eN` 填进「浏览器动作」卡片的 ref 框 → 点击。

### 11.2 服务调用通道（接收端 → 扩展 → 回执）

接收端可以**程序化调用**上面的能力，不再只是被动收记录。链路（四层契约单源于 `@pagetap/protocol`）：

```
接收端 WS  {type:'call', id, payload: ServiceCall}
  → offscreen.ts 的 ws.onmessage（白名单 + 45s 超时 + id 配对）
  → chrome.runtime.sendMessage({type: MSG_RPC, call: ServiceCall})
  → service-worker.ts 的 dispatchService(call)   ← 与本地 UI 同一实现
  → 结果原路回 {type:'callResult', id, payload: ServiceResult}
```

关键点：

- **单一实现**：`dispatchService()` 是唯一服务分派点，`MSG_COMMAND`（本地 UI）归一为 `ServiceCall` 后与 `MSG_RPC`（下行）共用；新增能力只在 `CAPABILITY_HANDLERS` 加一行。
- **白名单**：`RPC_ALLOWED` 由 `SERVICE_NAMES` 减去接收端本地执行的 4 个服务派生；采集控制（`pause`/`resume`/`reconnect`/`flush`）**不可**从接收端触发。
- **结果语义**：唯一信封 `ServiceResult<T>`，`ok:true` 取 `data`，`ok:false` 取 `error: ServiceErrorWire`；`Error.name` 是唯一判别字段，`deserializeError` 恢复子类；同一 `id` 配对请求与回执。
- **协议**：传输层 `WsFrame`（`hello`/`welcome`/`ping`/`pong`/`event`/`call`/`callResult`），服务层 `ServiceCall` / `ServiceResult`；内部 `MSG_RPC = 'PAGETAP_RPC'` 常量在 `protocol.ts`。采集事件走单向 `event` 帧，无请求/响应。
- **接收端调用方式**：`apps/server` 的 `WsServer.call(service)` 内部用 `Connection.call()` + pending map 等待回执；HTTP 入口 `POST http://127.0.0.1:17890/call`，body 为 `ServiceCall`（如 `{"name":"getInteractives","request":{"tabId":7}}`），返回 `ServiceResult`（所有失败统一为 HTTP 200 + `ok:false`，错误类型看 `error.name`）。端口/path/token 与采集 WS 一致。
- 采集链路不受影响：下行调用不写 CaptureRecord、不进采集队列；offscreen 心跳打印 `call` 计数便于诊断。

---

## 12. 陷阱与注意事项

- **`content-bridge.ts` 与 `protocol.ts` 必须同步**：前者有内联 fallback，任何 DEFAULTS / MAIN_CONFIG_KEYS / 规则引擎逻辑的改动都要改两处，`selftest` 会兜底报形状不一致。
- **`protocol.js` 注入顺序**：manifest 里必须排在 `main-world.js` 之前，否则 MAIN world 报 `FATAL: PAGETAP global missing`。
- **顶层不能 `return`**：有守卫的 realm 用 `boot()` 具名入口承载 early-return；别写成裸顶层 + return（语法错误）。
- **`strict: false` + `moduleDetection: "force"`**：源码是 classic script，顶层变量在各 realm 各自隔离，类型标注集中在 `globals.d.ts`。
- **图标**：`icon-source.png` 已从产物排除；改图标用 `npm run icons` 从源图重新生成，别手改 PNG。
- **dev 端口**：WS 17890 / dev stamp server 17894（见 `dev/reload.ts`，17892 被 search-site 占用）/ 计划中的 CLI 控制端点 17893，三者别混。

---

## 13. 相关文档索引

| 文档 | 内容 |
| --- | --- |
| `README.md` | 用户视角：安装、配置、采集范围、诊断日志、排障 |
| `USAGE.md` | 手+眼能力速查、接口、通用抓取技巧与踩坑记录 |
| `FIRST-SCREEN.md` | SSR 首屏与前端分页的通用形态 |
| `COMMAND-CONTRACT.md` | RPC 响应字段契约（成功/失败形状、`errorKind`、信封边界） |
| `../../packages/protocol/README.md` + `@pagetap/protocol` | 对外协议契约与第三方接收端实现 |
| `MOUSE-CLICK-DESIGN.md` | 鼠标点击 / `isTrusted` 相关设计 |
| `../server/README.md` | 接收端使用说明 |
