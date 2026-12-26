/**
 * 配置层 —— 三端共享的配置 schema 与通用默认值。
 *
 * 配置是静态参数，不属于 wire 消息；各端自行决定存储方式
 * （扩展 chrome.storage、接收端文件 + 命令行、CLI 配置文件 + 环境变量）。
 * 本文件只保证「同一份配置在三端语义一致」，并给出最低优先级的通用默认值。
 */

import { DEFAULT_WS_PATH } from './transport.js';
import type { CaptureRule } from './capture.js';

// ─────────────────────────────────────────────────────────────────────
// 扩展配置
// ─────────────────────────────────────────────────────────────────────

export interface PageTapConfig {
  enabled: boolean;
  wsUrl: string;
  token: string;
  debug: boolean;
  /** 唯一的有序发送/跳过规则列表（默认只发 JSON）。 */
  rules: CaptureRule[];
  captureFetch: boolean;
  captureXhr: boolean;
  captureMediaDom: boolean;
  captureWebRequestMeta: boolean;
  dedupeWebRequest: boolean;
  /** 单个响应的 body 读取上限（字节）；绝对上限 8 MiB。 */
  maxBodyBytes: number;
  batchMs: number;
  queueLimit: number;
}

// ─────────────────────────────────────────────────────────────────────
// 接收端配置与通用默认值
// ─────────────────────────────────────────────────────────────────────

export interface ReceiverConfig {
  host: string;
  port: number;
  path: string;
  /** 落盘目录；相对路径按调用方 cwd 或配置文件所在目录解析。 */
  outDir: string;
  /** 与扩展 `PageTapConfig.token` 共享的鉴权口令。 */
  token: string;
  forwardUrl: string;
  storeBody: boolean;
  logUrls: boolean;
  verbose: boolean;
  debug: boolean;
  quiet: boolean;
  /** GET /records 内存 ring 保留的记录数。 */
  ringSize: number;
  /** ring 保留的 body 文本总 MB；最旧 body 先丢，元信息永留。0 = 不保留 body。 */
  ringBodyMb: number;
  /** 可选 .mjs 路径，导出 count(url, bodyText) -> number|null 用于实体计数。 */
  countScript: string;
  /** 可选 JSON 文件，跨重启持久化实体计数。 */
  entityStateFile: string;
}

/** 最低优先级默认配置；不含任何个人路径或下游地址。 */
export const DEFAULT_RECEIVER_CONFIG: Readonly<ReceiverConfig> = Object.freeze({
  host: '127.0.0.1',
  port: 17890,
  path: DEFAULT_WS_PATH,
  outDir: 'captures',
  token: '',
  forwardUrl: '',
  storeBody: true,
  logUrls: true,
  verbose: false,
  debug: false,
  quiet: false,
  ringSize: 10000,
  ringBodyMb: 1024,
  countScript: '',
  entityStateFile: '',
});

/** 连接参数：三端都从同一份协议常量取默认端点。 */
export interface ConnectionConfig {
  /** HTTP 服务地址，如 http://127.0.0.1:17890。 */
  endpoint: string;
  token: string;
}
