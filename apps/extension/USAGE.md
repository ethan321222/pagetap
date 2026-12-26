# PageTap 使用文档（给 AI / 开发者）

PageTap 是一个 Chrome MV3 插件：**眼睛**纯被动地监听页面内网络请求（按规则决定发不发响应体），**手**是一组主动动作能力（打开、滚动、读 DOM、等待、执行脚本……）。这份文档告诉你怎么把它用起来，以及**通用抓取技巧和踩坑记录**——遇到"没反应""抓不到"时，先来这里对表。

- 协议契约（唯一权威）：[`@pagetap/protocol`](../../packages/protocol/README.md)
- `POST /command` 响应字段契约（成功/失败形状、`errorKind`、信封边界）：[`./COMMAND-CONTRACT.md`](./COMMAND-CONTRACT.md)
- 内部实现与分层：[`develop.md`](develop.md)
- 接收端说明：[`../server/README.md`](../server/README.md)

## 1. 链路总览

```
Chrome 标签页（MAIN world 采集 hook）
   │  被动观察 GET+JSON 响应（眼）
   ▼
扩展 ISOLATED bridge → service worker → offscreen WebSocket
   │  ws://127.0.0.1:17890/pagetap
   ▼
pagetap-server（17890）── 落盘 captures/*.txt
   │                      ├─ GET /records      回拉（元信息 + body 回放）
   │                      ├─ GET /record-states 聚合统计
   │                      └─ POST /command     下行调用手（能力）
   ▼（可选转发 --forward-url）
下游服务：解析 / 入库 / 其他处理（由调用方实现）
```

三个本地端点：

| 端点 | 用途 |
| --- | --- |
| `POST /command`（17890） | 调用手：打开、滚动、读 DOM、等待、执行脚本… |
| `GET /records`（17890） | 回拉最近抓到的请求（每条带 `body` 可回放；`?body=0` 只要元信息） |
| `GET /health`（17890） | 插件连接数 / 接收端状态 |

`POST /command` 统一格式：

```bash
curl -s http://127.0.0.1:17890/command \
  -H 'content-type: application/json' \
  -d '{"cmd":"命令名","request":{...}}'
```

**所有能力只认 `tabId`，不认 URL**——手上是 URL 就先 `getTabIdByUrl` 换 tabId。

## 2. 前置检查（每次开工先跑）

```bash
curl -s http://127.0.0.1:17890/health   # 要有 "clients":1，否则插件没连上（为 0 的排查见坑 4）
# 若配置了 --forward-url，另查下游服务健康状态
```

- 扩展选项页规则默认是 **GET+JSON**。改过并保存过的话，点一次「恢复默认设置」（设置存在 chrome.storage，会覆盖代码默认值）。
- **扩展重载（重新加载插件）之后，已打开的目标页必须刷新**，否则报 `页面脚本不可达…扩展重载后必须刷新目标页`。

## 3. 手：能力速查（都只收 tabId）

| cmd | 作用 | 关键参数 |
| --- | --- | --- |
| `open` | 打开 URL | `url`, `mode`（`tab`/`background`/`window`/`reuse`） |
| `getTabIdByUrl` | URL → tabId | `url`（子串匹配） |
| `getTabList` | 枚举标签（不收 tabId） | 可选 `url`, `windowId` |
| `activateTab` / `closeTab` | 激活/关闭标签 | `tabId` |
| `waitNavigation` / `waitContent` / `waitTabs` | 三种等加载完成 | `tabId`, 可选 `selector` |
| `getDom` | 读 DOM（首屏 SSR 用） | `tabId`, `format`, 可选 `selector` |
| `scroll` | 滚动（触发分页） | `tabId`, `direction`（`up`/`down`/`top`/`bottom`）, `pixels` |
| `getInteractives` | 语义快照 + 短命 `ref` | `tabId` |
| `clickElement` | 按 ref/selector 点击 | `tabId`, `ref` 或 `selector` |
| `getPageMeta` | 文档元信息（title/og/canonical…） | `tabId` |
| `getPageState` | 页面运行时状态（可见性/焦点/滚动） | `tabId` |
| `captureScreenshot` | 截图 | `tabId` |
| `executeScript` | 执行脚本（逃生口） | `tabId`, `code`, `world` |
| `fetchPage` | 页面上下文 fetch（显式动作） | `tabId`, `url`, `world` |

### `getPageState`：动手前先看一眼

```bash
curl -s http://127.0.0.1:17890/command -H 'content-type: application/json' \
  -d '{"cmd":"getPageState","request":{"tabId":<TAB>}}'
```

返回 `{url,title,readyState,visibilityState,hidden,hasFocus,windowFocused,scrollY,docHeight,viewportHeight,maxScroll}`。**三态决策**：

| 状态 | 含义 | 动作 |
| --- | --- | --- |
| `visibilityState:"visible"` | 页面可见 | 直接抓 |
| `hidden` + `windowFocused:true` | 标签藏在**活跃窗口**里 | `activateTab` 可救，救完再抓 |
| `hidden` + `windowFocused:false` | **整个窗口**没焦点（后台窗口/独立窗口） | `activateTab` 拉前台（会连窗口聚焦），**之后必须 `getPageState` 复查**；仍 hidden 才换新 visible 标签 |

**`docHeight` 是什么**（`getPageState` / `scroll` 都返回）：

它就是 `document.documentElement.scrollHeight`——**页面从最顶到最底的总高度，单位是像素（px）**，不是文档文件或数据大小。静态页的 `docHeight` 固定不变；无限滚动页面每次加载新内容都会撑高文档，`docHeight` 随之增大，可作为滚动推进的辅助信号。

相关字段：`viewportHeight` 是浏览器视口高度（约 900px），`maxScroll = docHeight − viewportHeight` 是能滚到的最大 `scrollY`。

所以它是三个东西：

| 作用 | 怎么用 |
| --- | --- |
| **进度刻度** | 看页面加载了多少内容——越大说明滚出越多 |
| **停止条件** | 连续多轮不涨（NO GROWTH）≈ 拉不动了/到底了，可据此收尾 |
| **性能信号** | DOM 节点累积到几万个时布局/滚动变慢，`scroll` 从 300~600ms 退化到 4~5s、偶发瞬时超时——深度退化区需调用方自行 profiling |

### `executeScript` / `fetchPage` 的 world

- 采集 hook 在 **MAIN world**。`fetchPage` 默认在 ISOLATED 执行——**自己发的请求自己看不见**；要留痕就传 `world:"MAIN"`，返回里的 `recorded:true` 表示这次请求过了采集 hook（是否入库仍由规则定）。
- `world` 大小写不敏感（`'isolated'` 认），非法值直接报错，不再静默降级。

## 4. 眼：被动采集怎么核对

```bash
# 这次抓到什么（最新在前，每条带 body 可回放）
curl -s 'http://127.0.0.1:17890/records?tabId=<TAB>&pattern=feeds&limit=50'
# 只要统计不要正文
curl -s 'http://127.0.0.1:17890/records?tabId=<TAB>&body=0'
# 聚合：多少条、什么来源、时间跨度、字节总量
curl -s 'http://127.0.0.1:17890/record-states?tabId=<TAB>'
```

- 记录环默认最近 **1 万条**（元信息 + body，`--ring-size` / `--ring-body-mb` 可调），进程重启清空；落盘文件不受影响。
- `urls.log` 里有 URL **不代表抓到 body**（元信息/skip 也记 URL）；只有 server 日志 `WROTE FILE` 才是真落盘。

### 采集侧实体计数 `entityCount`

```bash
curl -s 'http://127.0.0.1:17890/record-states?tabId=<TAB>'
#   entityCounter:"loaded" → 读 entityCount（按 tabId 隔离的实体累计数）
#   entityCounter:"none"   → 未配置 --count-script
```

server 通过 `--count-script <file.mjs>` 加载调用方提供的 `count(url, bodyText) -> number | null`，
只存数字、不解释具体含义。`count()` 必须是**无状态纯函数**：按 `tabId|url` 的请求级去重由 server 负责，
脚本内不得持有跨 tab 的全局 `seen`，否则同一进程重抓同一目标时 `entityCount` 会恒为 0（2026-12-24 实测并修复）。
加 `--entity-state <file>` 可将计数持久化到磁盘，避免重启归零：

```bash
node --import tsx src/index.ts \
  --count-script ./my-counter.mjs \
  --entity-state ./captures/entity-state.json
```

下游核对与停止条件属于调用方实现，PageTap 不做假设。

## 5. 通用抓取技巧与踩坑记录 ⚠️

> 本章是留痕的核心。**抓取没反应时，从上往下逐条对表**——实测中所有卡点最后都落在这里。

### 坑 1：页面没响应 / 滚了不加载 → 先让页面可见（最重要）

依赖 IntersectionObserver 的懒加载在 **`visibilityState=hidden` 的标签里滚到底也不会触发下一批**。保持目标标签 visible 是滚动采集的前提。

处置顺序：

1. `getPageState(tabId)` 看 `visibilityState` / `windowFocused`；
2. **卡住 1 分钟没新数据（记录数/`docHeight` 都不涨）→ 先 `activateTab` 拉到前台再试**——它会激活 tab 并聚焦窗口（`chrome.windows.update({focused:true})`），2026-12-20 实测能把后台窗口拉成 `visible`；
3. **`activateTab` 后必须用 `getPageState` 复查**，看到 `visibilityState:"visible"` 才算成功，不要只信 activateTab 的返回值（实测出现过 `activated:true` 但 visibility 仍 hidden）；
4. **`activateTab` 的能力边界（2026-12-20 实测）**：它做两件事——tab 在浏览器内置顶 + 请求窗口聚焦。但受 **Windows 前台锁定**影响，当用户正在操作别的软件时，Chrome 窗口**不一定能顶到屏幕最前**（最多任务栏闪烁）。此时若复查仍 hidden，用系统级前台化脚本兜底（扩展做不到，只有外部"别人的手"能做）：

   ```bash
   # 零第三方依赖：Windows 用 ctypes + Win32 API，macOS 用 osascript
   python pagetap/scripts/focus-app.py --app chrome --json
   # 也可按窗口标题或 PID 精确匹配：
   python pagetap/scripts/focus-app.py --title "My Browser" --json
   python pagetap/scripts/focus-app.py --pid 17036 --json
   ```

   脚本会校验前台窗口确已匹配目标（退出码 0 成功 / 1 失败）；调用方脚本可在启动前与连续两轮无增长时自动调用它。macOS 首次使用需给终端授予「辅助功能」权限。实测：`--app chrome` 一次成功把 Chrome 从其他应用后面拉到前台，`getPageState` 随即返回 `visibilityState:"visible"`。

   **判据辨析（2026-12-24 实测）**：「系统前台应用」≠ 页面 `visibilityState`。Chrome 窗口未最小化、目标标签为 active 时，即使 Windows 前台是别的应用（实测前台是 WorkBuddy、Chrome 在后层），`getPageState` 仍返回 `visibilityState:"visible"`、`hidden:false`，懒加载照常触发。因此**能否抓取以 `getPageState` 的 `visibilityState` 为准**，不要以「Chrome 是不是最顶层窗口」为准，也不要每轮无脑调用 `focus-app.py` 抢焦点（会把用户正在用的应用顶掉）；调用方脚本应按此按需调用。
5. 复查仍 `hidden` → 用 `open mode:"tab"` **新开一个前台标签**重新打开目标页，别复用后台标签；
6. 判断"是不是可见性问题"的最快信号：滚几轮后 `docHeight` 和记录数 **完全零增长**。

### 坑 2：滚动要"先上后下、上下多滚几下"，不要一次跳底

一直停在底部，懒加载哨兵不会重新进入视口，不触发下一批。**实测节奏（每轮）**：

```bash
# 1) 先上滚 1200px，让哨兵离开视口
curl -s http://127.0.0.1:17890/command -H 'content-type: application/json' \
  -d '{"cmd":"scroll","request":{"tabId":<TAB>,"direction":"up","pixels":1200}}'
sleep 1
# 2) 再猛地下滚到底
curl -s http://127.0.0.1:17890/command -H 'content-type: application/json' \
  -d '{"cmd":"scroll","request":{"tabId":<TAB>,"direction":"bottom"}}'
sleep 3
```

- 错误的"只跳底一次"策略：懒加载哨兵只触发一次；先上后下的循环可持续触发后续批次。
- 每轮用 `scroll` 返回的 `docHeight` 判断有没有新内容；**没增长 ≠ 到底**，等 **30 秒**再滚一轮（请求慢），**连续 5 轮**（含等待）无增长才停。

### 坑 3：分页游标与续抓判停

游标分页的页面没有"从第 N 条开始抓"的操作；续抓靠从头滚动 + 下游按 ID 幂等去重。
判停条件与游标比较由调用方维护；通用兜底信号是连续 5 轮 `docHeight` 无增长（含 30 秒等待）。

### 坑 4：扩展重载后必须刷新目标页

症状：`页面脚本不可达（重试 3 次）…扩展重载后必须刷新目标页`。处置：`executeScript` 里 `location.reload()` 或手动刷新该标签，再继续。同理，**hook 还在但记录链路可能已断**（发了请求但 `/records` 不涨）——刷新目标页重建 bridge 即恢复。

**关联场景：`no extension connected`（2026-12-20 实测）**——命令报这个错说明扩展整体掉线，按序排查：

1. `GET /health` 看 `clients`：`0` = 扩展没连上（`1` 才正常）；
2. 等几秒再查一次（WS 可能正在重连）；
3. 仍为 `0` → `tasklist` 查 `chrome.exe`：**进程不在 = 浏览器被整个关了**；
4. 重新启动 Chrome 即可——**扩展会自动回连（`clients` 回到 1），不用重载插件、不用重启 server**；
5. 回连后**重开目标页**（原 tab 已随浏览器关闭消失），`waitNavigation` + `getPageState` 确认 `visible` 再继续。

> **端口连不上时**（`curl: Failed to connect` 而非 `clients:0`）：17890 接收端进程本身停了（不只是浏览器关了）——关闭浏览器不会停服务，但宿主任务/机器重启会；按启动参数重新拉起接收端即可。

### 坑 5：首屏是 SSR，插件抓不到

首屏内容写在 HTML 里，不是 JSON 请求，采集 hook 天然看不见。用 `getDom` 读渲染后 DOM 补首屏；分页数据才靠网络 JSON。两段合起来才是完整数据集。

下游 `--forward-url` 只转发网络记录，不含 `getDom` 的 HTML；首屏 DOM 补采的通用形态见 [`./FIRST-SCREEN.md`](./FIRST-SCREEN.md)。

### 坑 6：改过规则就恢复默认

选项页保存过的规则存在 chrome.storage，会覆盖代码默认值。抓不到 JSON 时先点「恢复默认设置」回到 GET+JSON。

### 坑 7：ref 短命、一次只抓一个 tab

- `getInteractives` 的 `@eN` 在页面变化后失效，点击前重新取快照。
- 这套流程假设一次一个抓取任务，别多开。

### 坑 8：错误判读

**失败回执先看 `errorKind`（2026-12-21 起），不要正则 `error` 文本**——`errorKind` 是机器可读的失败分类，冻结 11 值唯一定义在 [`@pagetap/protocol`](../../packages/protocol/src/transport.ts) 的 `ERROR_KINDS`；完整字段契约与调用方动作表见 [`./COMMAND-CONTRACT.md`](./COMMAND-CONTRACT.md)。下表是常见值速查：

| `errorKind` | 含义 | 处置 |
| --- | --- | --- |
| `probe_unreachable` | 页面探针连不上（多半是扩展重载过） | 刷新目标页（坑 4） |
| `no_tab` | tab 已关/ID 不存在 | 重新 `open` |
| `timeout` | 真超时（等满时长） | 重试或放宽条件 |
| `selector_timeout` | 页面就绪但选择器没出现 | 查 selector |
| `command_not_allowed` | 命令不在 RPC 白名单 | 换能力速查表里的命令 |
| `rpc_timeout` / `relay_failed` / `no_response` | 传输层失败 | 查 `/health` 的 `clients`（坑 4） |
| `missing_tabid` | 请求没带可用 tabId | 补 `tabId` 参数 |

| 症状 | 含义 |
| --- | --- |
| `/command` 返回 `ok:false` | 能力失败（正常回执，看 `errorKind` + `error` 字段） |
| HTTP 502 | 没有扩展连接或命令超时——先查 `/health` 的 `clients` |
| `/records` 的 `buffered:0` | 还没抓到任何请求——按坑 1/4/6 排查 |
| `fetchPage` 成功但 `/records` 不涨 | world 隔离（默认 ISOLATED），传 `world:"MAIN"` |
| 落盘路径超长 | 已自动降级 `long-<hash>.txt`，不会静默丢 feeds |

### 坑 9：别人的手（BSK/Playwright/人工）+ PageTap 的眼

链路成立（实测两种手都能抓到→落盘→转发），但"别人的手"自带约束：窗口级 hidden、观察一次性、偶发 CDP 失败等。核心结论：**眼睛是稳定底座，手用谁的都行，但用自己的手（visible 前台标签）最省事**。

## 6. 端到端示例（PageTap 自己的手）

```bash
API=http://127.0.0.1:17890/command
Q='https://example.com/items/1'

# 1) 新开前台标签（visible，避开坑 1）
TAB=$(curl -s $API -H 'content-type: application/json' \
  -d "{\"cmd\":\"open\",\"request\":{\"url\":\"$Q\",\"mode\":\"tab\"}}" \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).result.tabId')

# 2) 等加载 + 可见性确认（坑 1）
curl -s $API -H 'content-type: application/json' -d "{\"cmd\":\"waitNavigation\",\"request\":{\"tabId\":$TAB}}"
curl -s $API -H 'content-type: application/json' -d "{\"cmd\":\"getPageState\",\"request\":{\"tabId\":$TAB}}"

# 3) 首屏 DOM（坑 5）——接收端不保存 HTML 响应，需自行存档解析
curl -s $API -H 'content-type: application/json' \
  -d "{\"cmd\":\"getDom\",\"request\":{\"tabId\":$TAB,\"format\":\"html\"}}" > first-screen.html

# 4) 循环"先上后下"滚动（坑 2），直到满足调用方自己的停止条件（坑 3）

# 5) 核对
curl -s "http://127.0.0.1:17890/record-states?tabId=$TAB"   # 首选：entityCount（需 --count-script）
curl -s "http://127.0.0.1:17890/records?tabId=$TAB&body=0"
curl -s http://127.0.0.1:17891/health   # 下游服务，可选
```

## 7. 第一版边界

- 只抓 **GET 的 JSON**；POST、HTML、图片字节不抓（图片由下游从 JSON 提取 URL 自行下载）。
- 首屏 SSR 靠 `getDom`，不抓 HTML 响应体。
- 一次一个页面任务，不考虑并发；下行命令打第一个连接（多窗口路由暂未支持）。
- 内存记录环进程重启即清空；落盘文件不受影响。
