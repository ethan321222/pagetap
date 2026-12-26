/**
 * 传输层 —— 连接常量、统一帧信封与入站守卫。
 *
 * WS 上只有一种帧形状 WsFrame，按 type 分派到三个互不相识的业务层：
 *   hello / welcome / ping / pong  → 连接生命周期
 *   event                          → 事件流层（CaptureEvent）
 *   call / callResult              → 服务层（ServiceCall / ServiceResult）
 *
 * 传输层不认识 CaptureRecord、ServiceName 或 ErrorName，
 * 只负责帧收发、id 配对、超时、重连与 token 校验。
 */

import type { CaptureEvent } from './capture.js';
import type { ServiceCall, ServiceResult } from './service.js';

// ─────────────────────────────────────────────────────────────────────
// 连接常量
// ─────────────────────────────────────────────────────────────────────

/** 默认 WebSocket 端点。配置了 token 时扩展追加 `?token=<token>`。 */
export const DEFAULT_WS_URL = 'ws://127.0.0.1:17890/pagetap' as const;

/** 接收端默认 WS 路径。 */
export const DEFAULT_WS_PATH = '/pagetap' as const;

/** 默认 HTTP 端点（与 WS 同源，CLI 免配置即可连上）。 */
export const DEFAULT_HTTP_URL = 'http://127.0.0.1:17890' as const;

/** 唯一 HTTP 服务入口，与 WS `call` 帧一一对称。 */
export const HTTP_CALL_PATH = '/call' as const;

/** 随 `hello` 握手发送的协议版本；破坏性变更时递增。 */
export const PROTOCOL_VERSION = '0.2.0' as const;

/** 接收端必须能接受的最大单条 WebSocket 消息（16 MiB）。 */
export const MAX_MESSAGE_BYTES = 16777216 as const;

// ─────────────────────────────────────────────────────────────────────
// 连接控制帧的载荷
// ─────────────────────────────────────────────────────────────────────

export interface HelloData {
  client: string;       // 'pagetap-extension'
  version: string;      // PROTOCOL_VERSION
  token: string;        // 未配置 token 时为空串
}

export interface WelcomeData {
  service: string;      // 'pagetap-receiver'
  version: string;
  at: number;
}

export interface PingData {
  at: number;           // epoch 毫秒
}

export interface PongData {
  at: number;
}

// ─────────────────────────────────────────────────────────────────────
// 统一帧信封
// ─────────────────────────────────────────────────────────────────────

export type WsFrame =
  | { type: 'hello';       payload: HelloData }
  | { type: 'welcome';     payload: WelcomeData }
  | { type: 'ping';        payload: PingData }
  | { type: 'pong';        payload: PongData }
  | { type: 'event';       payload: CaptureEvent }
  | { type: 'call';        id: string; payload: ServiceCall }
  | { type: 'callResult';  id: string; payload: ServiceResult<unknown> };

const FRAME_TYPES = new Set([
  'hello', 'welcome', 'ping', 'pong', 'event', 'call', 'callResult',
]);

/** 轻量结构守卫：只验判别字段与必需传输字段，业务校验交给 validateCall。 */
export function isWsFrame(value: unknown): value is WsFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const frame = value as Record<string, unknown>;
  if (typeof frame.type !== 'string' || !FRAME_TYPES.has(frame.type)) return false;
  if (frame.type === 'call' || frame.type === 'callResult') {
    return typeof frame.id === 'string' &&
      !!frame.payload && typeof frame.payload === 'object';
  }
  return !!frame.payload && typeof frame.payload === 'object';
}
