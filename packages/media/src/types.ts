/**
 * @pagetap/media 共享契约。
 *
 * 本包零数据库、零日志库依赖：目录（账本）与日志均经接口注入。
 * 路径规则复用 @pagetap/archive 的 mediaPath，不在此重复定义。
 */

/** 一条媒体目录记录：sourceUrl ↔ 本地路径的反查依据。 */
export interface MediaRecord {
  /** 原始完整 URL（含 query），目录的主键 */
  sourceUrl: string;
  /** 相对 root 的落盘路径，恒 '/' 分隔，等于 mediaPath(url).relativePath */
  relPath: string;
  /** 扩展名（小写、不含点）；URL 无扩展名时按响应 Content-Type 嗅探，可能为 '' */
  ext: string;
  /** 文件字节数 */
  bytes: number;
}

/**
 * 媒体目录（账本）注入接口。
 * 不传 = 不查重、不记账，退化为纯下载器；两个方法各自独立生效。
 */
export interface MediaCatalog {
  /** 按 URL 批量取回已登记的目录条目；下载端据此跳过已存在的 URL */
  get?(urls: readonly string[]): Iterable<MediaRecord> | Promise<Iterable<MediaRecord>>;
  /** 保存一条目录条目（新增或更新）；抛错只记日志，不影响其余下载 */
  save?(entry: MediaRecord): void | Promise<void>;
}

/** 日志注入接口：结构匹配即可，不传则静默。 */
export interface MediaLogger {
  debug?(msg: string): void;
  info?(msg: string): void;
  warn?(msg: string): void;
  error?(msg: string): void;
}

/** 一次批量下载或队列累计的计数。 */
export interface DownloadStats {
  /** 成功落盘（原子写完成） */
  downloaded: number;
  /** 跳过：目录已有，或磁盘已有（后者会补记账） */
  skippedKnown: number;
  /** 跳过：本轮入参重复的 URL（首见为准，不覆盖） */
  skippedDup: number;
  /** 下载失败（当场重试一次仍失败） */
  failed: number;
  /** 丢弃：URL → 路径解析失败（BAD_URL / PATH_TOO_LONG / EMPTY_LAST_SEGMENT） */
  dropped: number;
}

/** @pagetap/media 统一配置：root 必填，其余全可选。 */
export interface MediaOptions {
  /** 落盘根目录，由调用方注入；本包不设默认值 */
  root: string;
  /** 目录（账本）注入 */
  catalog?: MediaCatalog;
  /** 日志注入 */
  logger?: MediaLogger;
  /** 并发下载数，默认 2 */
  concurrency?: number;
  /** 张与张之间的随机延迟范围 ms，默认 [0, 0]（无延迟；业务侧可自行注入拟人节奏） */
  delayMs?: [number, number];
  /** 下载请求头，默认不带 */
  headers?: Record<string, string>;
  /** 单次下载超时 ms，默认 20000 */
  timeoutMs?: number;
}
