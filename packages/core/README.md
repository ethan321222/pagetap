# @pagetap/core

PageTap 系列共用的**同构工具库**：格式化、唯一 ID、URL 与时间处理、CLI 参数、HTML 文本提取、JSON 预览与随机区间。零第三方依赖，不触碰 DOM 或 Node 专属 API，可同时被 MV3 扩展（MAIN / ISOLATED / SW / offscreen）、本地接收端、CLI 与桌面端引用。

与 [`@pagetap/protocol`](../protocol/README.md) 的分工：

- `@pagetap/protocol`：线协议契约（消息形状、常量、类型守卫）——「怎么通信」
- `@pagetap/core`：跨端纯函数工具——「怎么格式化 / 生成 ID」

## API

| 函数 | 说明 |
| --- | --- |
| `dayName(ts?)` | `YYYY-MM-DD`，用于按天分目录 |
| `timeStamp(ts?)` | `YYYY-MM-DDTHH-MM-SS-mmm`，文件名安全（无冒号） |
| `safeHost(url)` | 取可用于目录名的 hostname；非法 URL 返回 `'unknown'` |
| `newId(prefix?)` | 优先 `crypto.randomUUID()`，非安全上下文降级为时间戳 + 随机数 |
| `truncate(value, max?)` | 超长字符串截断并以 `'...'` 结尾，默认 110 字符 |
| `parseHumanCount(text)` | 从「赞同 1.2K / 3万 / 1,234」这类文案取第一个数字，`K`→千、`万`→万；解析不到返回 `0` |
| `keywordSnippet(text, query, width?)` | 围绕 `query` 最长命中词截取摘要，命中词完整保留、两端省略号；无命中截头部 |
| `getFlagValue(argv, flag, fallback?)` / `hasFlag(argv, flag)` | `--flag value` 与布尔开关的纯解析，不读 `process.argv` |
| `htmlToText(html)` | 富文本 HTML → 可读纯文本（`<br>` 转空格、剥标签、解常用实体、压空白） |
| `extractImageUrls(html)` | 富文本 HTML → 图片地址列表（`//` 补全 `https:`，滤掉 `data:`） |
| `previewJson(value)` | 深大对象裁剪成适合打印的预览（长字符串标注原长、数组留前 2 项、超深折叠） |
| `deepFind(node, predicate, options?)` | 深度优先找第一个满足谓词的**对象**（数组只是容器），找不到返回 `null` |
| `deepCollect(node, predicate, options?)` | 深度优先收集所有命中对象，按 DFS 顺序返回新数组；`maxHits` 达到即停 |
| `DeepSearchOptions` | 深搜选项：`maxDepth`（默认 12）/ `maxHits`（默认不限） |
| `randomBetween(a, b)` / `skewedRandom(min, max, skew?)` / `withLongTail(base, chance?, longMin?, longMax?)` | 均匀、偏斜与长尾随机原语 |
| `resolveRange(range)` / `resolveLength(range, viewportHeight)` | 把固定值或 `[min, max]` 区间解析成具体数；长度支持 `px` / `vh` |
| `Length` / `LengthRange` / `Range` | 数值与长度区间参数类型 |

## 开发

```bash
npm run build -w @pagetap/core      # 编译到 dist/
npm run typecheck -w @pagetap/core
npm run test -w @pagetap/core       # 纯函数回归
```

新增工具前确认：至少两个 app 会用到、逻辑纯函数且同构、不需要第三方依赖。站点专属逻辑不属于本包。
