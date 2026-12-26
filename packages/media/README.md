# @pagetap/media

媒体资源落地执行库：**按统一路径约定把 URL 对应的资源安全地写到本地磁盘，并把反查依据交给目录（账本）**。零第三方依赖，不碰数据库、不绑日志库、不含业务词。

## 定位

```
@pagetap/archive  (路径规则单源：mediaPath / mediaSegments / MediaPathError)
        ▲
@pagetap/media    (下载执行：去重、并发、原子写、目录回调、后台队列)
        ▲
apps/* 或业务系统 (注入 root / catalog / logger / headers)
```

- `archive` 定规则，`media` 按规则干活；依赖单向 `media → archive`
- 只管 URL 指向的静态资源（图片、音视频等），**不做 HTTP 报文归档**（那是 `archivePath` + `formatHttpMessage` + `FileCaptureStore` 的事）
- 不做页面发现、内容解析、HTTP 服务；预览站是消费端，不在本包

## 布局

```
<root>/<host>/<dir-seg-1>/.../<last-seg>
```

无日期目录、丢弃 query/hash；落盘文件名严格等于 [`mediaPath`](../archive/README.md) 的 `absolutePath`。URL 无扩展名时**不追加后缀**，嗅探到的 Content-Type 扩展名只写进 `MediaRecord`，保证「URL → 本地路径」始终是纯函数。

## API

| 导出 | 说明 |
|---|---|
| `downloadImages(urls, opts)` | 一次批量落地，返回 `DownloadStats` |
| `MediaQueue` | 随投随下的后台队列：`add(urls)` / `drain(maxMs?)` / `close()` / `stats` |
| `MediaRecord` | 一条目录记录：`sourceUrl` / `relPath` / `ext` / `bytes` |
| `MediaCatalog` | 目录（账本）注入接口：`get?(urls)` / `save?(entry)` |
| `MediaLogger` | 日志注入接口：`debug?` / `info?` / `warn?` / `error?` |
| `MediaOptions` | 统一配置：`root` 必填，其余可选 |
| `DownloadStats` | `downloaded` / `skippedKnown` / `skippedDup` / `failed` / `dropped` |
| `mediaPath` / `mediaSegments` / `MediaPathError` | 直接转发 `@pagetap/archive`，便于单一 import |

### 目录（账本）契约

```ts
export interface MediaCatalog {
  /** 按 URL 批量取回已登记的目录条目；下载端据此跳过已存在的 URL */
  get?(urls: readonly string[]): Iterable<MediaRecord> | Promise<Iterable<MediaRecord>>;
  /** 保存一条目录条目（新增或更新）；抛错只记日志，不影响其余下载 */
  save?(entry: MediaRecord): void | Promise<void>;
}
```

`MediaCatalog` 是依赖倒置的注入口，**不接收数据库对象**：业务方自己实现这两个函数（内部持有 DB / 文件 / 任何存储）再传进来。不传 `catalog` 时退化为纯下载器。

目录承担两个用途：下载前去重（`get`），以及预览站从本地文件反查原始 URL（`sourceUrl ↔ relPath`）。`mediaPath` 是单向映射，无法从本地路径反推原始 URL，反查必须依赖目录。

## 行为约定

- 下载使用完整 URL（含 query），落盘路径只取 `?/#` 之前的部分
- 本轮入参重复 → 首见为准，跳过（`skippedDup`）
- 目录已有 → 跳过（`skippedKnown`）；磁盘已有但目录没记 → 补记账、不重下
- 路径解析失败 → 记错误日志并丢弃（`dropped`）
- 下载失败当场重试一次，仍失败 → 记错误日志（`failed`）
- 原子写：先写 `.part` 再 `rename`，防半张文件
- 目录 `get` / `save` 抛错只记日志，绝不连累下载
- 默认 `concurrency = 2`、`delayMs = [0, 0]`（无延迟）、`timeoutMs = 20000`；业务侧可自行注入拟人节奏

## 回归

```bash
npm run test -w @pagetap/media
```

本地 HTTP 服务起测，零外网依赖。
