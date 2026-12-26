# @pagetap/archive

请求归档能力：**把 URL 安全地映射为本地文件路径，把 HTTP 交换与无 body 记录渲染成可读文本，提供对外出口脱敏，并内置采集落盘（接口契约 + 默认文件实现）**。零第三方依赖。

落盘根目录一律由调用方传入（`root`，与 `@pagetap/media` 的 `MediaOptions.root` 对齐），本包不写死任何路径。

报文归档布局：

```text
<root>/<YYYY-MM-DD>/<host>/<dir-seg-1>/.../<last-seg>[_query].txt
```

媒体资源布局（与报文共用段编码，但无日期目录、丢弃 query/hash）：

```text
<root>/<host>/<dir-seg-1>/.../<last-seg>
```

日期目录名与 host 目录名由 [`@pagetap/core`](../core/README.md) 的 `dayName` / `safeHost` 提供；本包负责其余 path 段与文件名。两套布局共用 `encodeSegment` / `safeSegment` / `MAX_SEGMENT`，保证落盘规则单源。

`archivePath` 与 `mediaPath` 使用 `node:path` 拼绝对路径，`decodeBodyText` / `utf8ByteLength` 使用 `Buffer`（Node 侧）；其余函数均为纯路径/文本计算。`FileCaptureStore` 是唯一的写盘入口（Node 侧）。

> `mediaSegments` / `mediaPath` 是单向映射（query 被丢弃、编码有信息损失），无法由本地文件反推原始 URL；预览站若需「点击跳回原始链接」，需另建 `source_url ↔ relativePath` 账本。

## 采集落盘（接口 + 默认实现）

与 `@pagetap/media` 的媒体落盘对称——能力本体 + 可替换的存储契约：

```ts
import { FileCaptureStore, type CaptureStore } from '@pagetap/archive';

// 1) 默认文件实现：落原始 HTTP 消息 + urls.log，root 调用方传
const store = new FileCaptureStore({ root: 'D:/data/captures' });
store.save(captureRecord);
store.stats(); // { files, urls, skipped, bytes }

// 2) 换存储后端：自己实现 CaptureStore 接口（落 DB / 云 / 自定义格式）
class MyStore implements CaptureStore {
  save(rec: CaptureRecord) { /* ... */ }
}
```

## API

| 导出 | 说明 |
| --- | --- |
| `encodeSegment(s)` | 幂等百分号编码，转义 `*` 以兼容 Windows |
| `safeSegment(s)` | 转义 DOS 设备名与结尾点，阻断路径穿越 |
| `encodedSegments(url)` | 编码后的全部 path 段；非 http(s) 或超长返回 `[]` |
| `urlDirSegments(url)` | 父目录段（不含最后一段） |
| `captureFileName(url)` | 末段 + 编码 query + `.txt`，回落 `index.txt` |
| `archiveSegments(url, startedAt?)` | 内部纯函数：返回 `['YYYY-MM-DD', host, ...dirs, fileName]`，不碰 Node API；`startedAt` 不传取当前时间 |
| `archivePath(url, startedAt?)` | 仅传 URL：返回 `{ segments, relativePath, fileName }`，`absolutePath` / `dir` 为 `undefined` |
| `archivePath({ root, url, startedAt? })` | 传配置对象：额外返回 `absolutePath`（绝对路径）与 `dir`（所在目录，可直接 `mkdirSync`） |
| `mediaSegments(url)` | 媒体纯函数：返回 `[host, ...segs]`；非 http(s)、以 `/` 结尾、段超长均抛 `MediaPathError` |
| `mediaPath(url)` | 仅传 URL：返回 `{ segments, relativePath, fileName, ext }`，`absolutePath` / `dir` 为 `undefined` |
| `mediaPath({ root, url })` | 传配置对象：额外返回 `absolutePath` 与 `dir`；绝对路径超 `MAX_ABS_PATH` 抛 `MediaPathError` |
| `MAX_SEGMENT` / `MAX_REL_PATH` / `MAX_ABS_PATH` | 单段、报文相对路径、媒体绝对路径长度上限（255 / 200 / 260） |
| `MediaPathError` / `MediaPathErrorCode` | 媒体路径错误与错误码（`BAD_URL` / `EMPTY_LAST_SEGMENT` / `PATH_TOO_LONG`） |
| `formatHttpMessage(ex, opts?)` | 把通用 `HttpExchange` 渲染成原始 HTTP 消息文本（含凭据脱敏，body 原文逐字保留） |
| `filterHeaders(bag, ignore)` | 按忽略列表过滤 header，返回新对象，不修改入参 |
| `sanitizeCaptureRecord(rec)` | 对外出口脱敏：过滤 `CaptureRecord` 中的凭据 header，浅拷贝，其余字段原样；落盘与转发共用 |
| `IGNORED_REQUEST_HEADERS` / `IGNORED_RESPONSE_HEADERS` | 默认脱敏 header 名列表（不区分大小写） |
| `HttpExchange` / `FormatOptions` | 渲染输入类型，以及可选的 `headerNote`（替换默认 header 说明，供调用方补充环境注记） |
| `decodeBodyText(bodyBase64)` | base64 → UTF-8 文本，与扩展侧 `toBase64` 配对；坏输入返回空串不抛错 |
| `utf8ByteLength(text)` | UTF-8 文本的字节数（非字符数） |
| `formatUrlLogLine(entry)` | 格式化一行 `urls.log`（TSV，不含末尾换行；清洗 `\t` `\r` `\n` 防止列错位；`recordSource` 用协议的 `RecordSource`） |
| `CaptureStore` | 采集落盘存储契约（`save` / `close?` / `stats?`）——换后端只需实现它 |
| `FileCaptureStore` | 默认文件实现：写原始 HTTP 消息 + urls.log；`root` 传入，超长路径自动降级 `long-<hash>.txt` |
| `AppendOutcome` / `FileCaptureStoreOptions` / `StoreCounts` | 落盘处置结果、构造选项与计数类型 |
| `ArchivePathOptions` / `ArchivePathRelative` / `ArchivePathResolved` / `MediaPathOptions` / `MediaPathBase` / `MediaPathRelative` / `MediaPathResolved` / `UrlLogEntry` | 入参与返回类型 |

## 演进

当前覆盖「报文与媒体 URL → 路径」「HTTP 消息渲染 + 脱敏」「urls.log 行格式」「body 解码与字节度量」「对外出口脱敏」「采集落盘（`CaptureStore` + `FileCaptureStore`）」；转发与存储由调用方（如 Server）出口统一脱敏后分别交给 `--forward-url` 与任意 `CaptureStore` 实现。

## 开发

```bash
npm run build -w @pagetap/archive
npm run typecheck -w @pagetap/archive
npm run test -w @pagetap/archive
```
