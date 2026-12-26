/**
 * 极简 RFC 6455 WebSocket 服务端 + 最小 HTTP/1.1 入口，只用 Node 内置模块。
 *
 * 只实现 PageTap 真正需要的部分：
 *   - 单一 TCP 端口同时承载 HTTP（POST /call）与 WebSocket upgrade
 *   - HTTP/1.1 upgrade 握手与 Sec-WebSocket-Accept
 *   - 客户端掩码帧、7/16/64 位 payload 长度
 *   - continuation 帧、ping/pong/close 控制帧
 *   - 服务端非掩码帧（文本 ping / pong / ack）
 *   - 握手前可选的 path + token 校验
 *
 * HTTP 入口直接跑在 node:net 上而不用 node:http：Bun 的 node:http 在
 * upgrade 事件里给的 socket 不可写（_handle=false），裸 socket 解析则在
 * Node 与 Bun（含 bun build --compile 的单文件 exe）下行为完全一致。
 *
 * 无 npm 包、无 Electron、无 UI。
 */
import net from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import crypto from 'node:crypto';
import { isWsFrame, RpcTimeoutError, RelayFailedError } from '@pagetap/protocol';
import type { ServiceCall, ServiceResult } from '@pagetap/protocol';
import { newId } from '@pagetap/core';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;

// 操作码（opcode）
const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

export interface MessageHandler {
  (conn: Connection, text: string, opcode: number): void;
}

export interface ConnectionOptions {
  onMessage?: MessageHandler;
  onClose?: (conn: Connection) => void;
}

/** 等待 `callResult` 回包的下行服务调用。 */
interface PendingCall {
  resolve: (result: ServiceResult<unknown>) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

/** 传输无关的 HTTP 请求视图：上层（app.ts）只依赖这两个接口。 */
export interface HttpRequestInit {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Buffer;
}

/** 传输无关的 HTTP 响应视图。 */
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface WsServerOptions extends ConnectionOptions {
  host?: string;
  port?: number;
  path?: string;
  token?: string;
  onConnection?: (conn: Connection) => void;
  onError?: (err: Error) => void;
  /** HTTP 入口钩子：返回响应即视为已处理；未提供时统一 404。 */
  onHttpRequest?: (req: HttpRequestInit) => HttpResponse | Promise<HttpResponse>;
}

function buildFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) {
    head = Buffer.allocUnsafe(2);
    head[0] = 0x80 | opcode;
    head[1] = len;
  } else if (len < 65536) {
    head = Buffer.allocUnsafe(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.allocUnsafe(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

export class Connection {
  socket: Socket;
  opts: ConnectionOptions;
  buf: Buffer;
  fragOpcode: number | null;
  fragments: Buffer[];
  fragLength: number;
  closed: boolean;
  pingTimer: NodeJS.Timeout;
  pending: Map<string, PendingCall>;

  constructor(socket: Socket, opts: ConnectionOptions) {
    this.socket = socket;
    this.opts = opts;
    this.buf = Buffer.alloc(0);
    this.fragOpcode = null;
    this.fragments = [];
    this.fragLength = 0;
    this.closed = false;
    this.pending = new Map();

    socket.setNoDelay(true);
    socket.setTimeout(120000, () => this.destroy());
    socket.on('data', (chunk: Buffer) => this.onData(chunk));
    socket.on('error', () => this.destroy());
    socket.on('close', () => {
      this.closed = true;
      if (opts.onClose) opts.onClose(this);
    });

    this.pingTimer = setInterval(() => {
      if (!this.closed) this.send(OP_PING, Buffer.alloc(0));
    }, 25000);
    this.pingTimer.unref();
  }

  destroy(): void {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.pingTimer);
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      try { p.reject(new Error('connection closed')); } catch (_) { /* ignore */ }
    }
    this.pending.clear();
    try { this.socket.destroy(); } catch (_) { /* ignore */ }
  }

  /**
   * 调用扩展上的一个服务并等待其 `callResult`。
   * 返回统一 ServiceResult；只有传输失败或超时才 reject。
   */
  call(service: ServiceCall, timeoutMs = 45000): Promise<ServiceResult<unknown>> {
    if (this.closed) return Promise.reject(new RelayFailedError('connection closed'));
    const id = newId('call-');
    return new Promise<ServiceResult<unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcTimeoutError(`rpc timed out after ${timeoutMs}ms: ${service.name}`));
      }, timeoutMs);
      timer.unref();
      this.pending.set(id, { resolve, reject, timer });
      const ok = this.sendText(JSON.stringify({
        type: 'call',
        id,
        payload: service,
      }));
      if (!ok) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new RelayFailedError('send failed'));
      }
    });
  }

  /** 把 `callResult` 帧匹配到对应的 pending 调用上。 */
  private resolveCallResult(msg: unknown): boolean {
    if (!isWsFrame(msg) || msg.type !== 'callResult') return false;
    const p = this.pending.get(msg.id);
    if (!p) return false;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    p.resolve(msg.payload);
    return true;
  }

  onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;

    for (;;) {
      const buf = this.buf;
      if (buf.length < 2) return;

      const b0 = buf[0] ?? 0;
      const b1 = buf[1] ?? 0;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let length = b1 & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (buf.length < offset + 2) return;
        length = buf.readUInt16BE(offset);
        offset += 2;
      } else if (length === 127) {
        if (buf.length < offset + 8) return;
        const big = buf.readBigUInt64BE(offset);
        if (big > BigInt(MAX_MESSAGE_BYTES)) { this.destroy(); return; }
        length = Number(big);
        offset += 8;
      }

      let mask: Buffer | null = null;
      if (masked) {
        if (buf.length < offset + 4) return;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
      }

      if (length > MAX_MESSAGE_BYTES) { this.destroy(); return; }
      if (buf.length < offset + length) return;

      let payload = buf.subarray(offset, offset + length);
      this.buf = buf.subarray(offset + length);

      if (masked && mask) {
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) {
          payload[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
        }
      }

      this.handleFrame(fin, opcode, payload);
      if (this.closed) return;
    }
  }

  handleFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === OP_CLOSE) {
      try { this.socket.write(buildFrame(OP_CLOSE, Buffer.alloc(0))); } catch (_) { /* ignore */ }
      this.destroy();
      return;
    }
    if (opcode === OP_PING) {
      this.send(OP_PONG, payload);
      return;
    }
    if (opcode === OP_PONG) return;

    if (opcode === OP_TEXT || opcode === OP_BINARY) {
      if (this.fragOpcode !== null) { this.destroy(); return; }
      if (fin) {
        this.emitMessage(opcode, payload);
      } else {
        this.fragOpcode = opcode;
        this.fragments = [payload];
        this.fragLength = payload.length;
      }
      return;
    }

    if (opcode === OP_CONT) {
      if (this.fragOpcode === null) { this.destroy(); return; }
      this.fragLength += payload.length;
      if (this.fragLength > MAX_MESSAGE_BYTES) { this.destroy(); return; }
      this.fragments.push(payload);
      if (fin) {
        const full = Buffer.concat(this.fragments, this.fragLength);
        const op = this.fragOpcode;
        this.fragOpcode = null;
        this.fragments = [];
        this.fragLength = 0;
        this.emitMessage(op, full);
      }
      return;
    }

    this.destroy();
  }

  emitMessage(opcode: number, payload: Buffer): void {
    // 扩展始终发 UTF-8 JSON 文本帧。
    const text = payload.toString('utf8');
    // 先把 callResult 帧配对到 pending 调用，之后仍照常走 onMessage（供日志用）。
    try {
      const probe: unknown = JSON.parse(text);
      if (probe && typeof probe === 'object' && (probe as { type?: unknown }).type === 'callResult') {
        this.resolveCallResult(probe);
      }
    } catch (_) { /* not JSON: normal path only */ }
    if (this.opts.onMessage) {
      try { this.opts.onMessage(this, text, opcode); } catch (_) { /* ignore */ }
    }
  }

  send(opcode: number, payload: Buffer): boolean {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(buildFrame(opcode, payload));
      return true;
    } catch (_) {
      return false;
    }
  }

  sendText(text: string): boolean {
    return this.send(OP_TEXT, Buffer.from(text, 'utf8'));
  }
}

// ─────────────────────────────────────────────────────────────────────
// 最小 HTTP/1.1 前端（node:net）
// ─────────────────────────────────────────────────────────────────────

const HEADER_DELIMITER = Buffer.from('\r\n\r\n', 'latin1');
const MAX_HEADER_BYTES = 64 * 1024;
const MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024;
const REQUEST_LINE_RE = /^HTTP\/1\.[01]$/;

const STATUS_TEXT: Readonly<Record<number, string>> = Object.freeze({
  200: 'OK',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  411: 'Length Required',
  413: 'Payload Too Large',
  500: 'Internal Server Error',
});

interface ParsedHead {
  method: string;
  url: string;
  headers: Record<string, string>;
  upgrade: boolean;
}

function parseRequestHead(text: string): ParsedHead | null {
  const lines = text.split('\r\n');
  const requestLine = lines[0] ?? '';
  const parts = requestLine.split(' ');
  if (parts.length !== 3) return null;
  const [method, url, version] = parts;
  if (!method || !url || !version || !REQUEST_LINE_RE.test(version)) return null;

  const headers: Record<string, string> = {};
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.length === 0) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) return null;
    const name = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    // 同名头按 HTTP 语义用逗号合并（如多个 Cookie）。
    headers[name] = name in headers ? `${headers[name] ?? ''}, ${value}` : value;
  }
  return {
    method: method.toUpperCase(),
    url,
    headers,
    upgrade: (headers.upgrade ?? '').toLowerCase() === 'websocket',
  };
}

function textResponse(status: number, message: string): Buffer {
  const payload = Buffer.from(message.endsWith('\n') ? message : `${message}\n`, 'utf8');
  const head = [
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Error'}`,
    'Content-Type: text/plain; charset=utf-8',
    `Content-Length: ${payload.length}`,
    'Connection: close',
    '', '',
  ].join('\r\n');
  return Buffer.concat([Buffer.from(head, 'latin1'), payload]);
}

// ─────────────────────────────────────────────────────────────────────
// 服务端：单端口承载 HTTP + WebSocket
// ─────────────────────────────────────────────────────────────────────

export class WsServer {
  opts: WsServerOptions;
  connections: Set<Connection>;
  tcpServer: net.Server;
  /** 所有尚未关闭的 TCP socket（HTTP 阶段 + WS 阶段），close() 时统一销毁。 */
  sockets: Set<Socket>;

  constructor(opts: WsServerOptions = {}) {
    this.opts = opts;
    this.connections = new Set();
    this.sockets = new Set();
    this.tcpServer = net.createServer((socket) => this.acceptSocket(socket));
    this.tcpServer.on('error', (err) => {
      if (this.opts.onError) this.opts.onError(err);
    });
  }

  /** 每条 TCP 连接的状态机：请求头 → (WebSocket upgrade | HTTP body → 单次响应)。 */
  acceptSocket(socket: Socket): void {
    this.sockets.add(socket);
    socket.on('close', () => this.sockets.delete(socket));
    socket.on('error', () => { try { socket.destroy(); } catch (_) { /* ignore */ } });
    socket.setNoDelay(true);
    socket.setTimeout(120000, () => socket.destroy());

    let buf: Buffer = Buffer.alloc(0);
    let stage: 'head' | 'body' = 'head';
    let parsed: ParsedHead | null = null;
    let expectedBody = 0;

    const onData = (chunk: Buffer): void => {
      buf = buf.length > 0 ? Buffer.concat([buf, chunk]) : chunk;

      if (stage === 'head') {
        const end = buf.indexOf(HEADER_DELIMITER);
        if (end === -1) {
          if (buf.length > MAX_HEADER_BYTES) socket.destroy();
          return;
        }
        parsed = parseRequestHead(buf.subarray(0, end).toString('latin1'));
        buf = buf.subarray(end + HEADER_DELIMITER.length);
        if (!parsed) {
          socket.end(textResponse(400, 'Malformed HTTP request'));
          return;
        }
        if (parsed.upgrade) {
          const rest = buf;
          buf = Buffer.alloc(0);
          socket.removeListener('data', onData);
          this.acceptUpgrade(socket, parsed, rest);
          return;
        }

        const lengthHeader = parsed.headers['content-length'];
        if (lengthHeader === undefined && parsed.headers['transfer-encoding']) {
          socket.end(textResponse(411, 'Content-Length required'));
          return;
        }
        const length = lengthHeader === undefined ? 0 : Number(lengthHeader);
        if (!Number.isInteger(length) || length < 0) {
          socket.end(textResponse(400, 'Invalid Content-Length'));
          return;
        }
        if (length > MAX_HTTP_BODY_BYTES) {
          socket.end(textResponse(413, 'Payload too large'));
          return;
        }
        if ((parsed.headers.expect ?? '').toLowerCase() === '100-continue') {
          socket.write('HTTP/1.1 100 Continue\r\n\r\n');
        }
        expectedBody = length;
        stage = 'body';
      }

      if (stage === 'body') {
        if (buf.length < expectedBody) return;
        const request: HttpRequestInit = {
          method: parsed?.method ?? 'GET',
          url: parsed?.url ?? '/',
          headers: parsed?.headers ?? {},
          body: buf.subarray(0, expectedBody),
        };
        buf = Buffer.alloc(0);
        socket.removeListener('data', onData);
        void this.respondHttp(socket, request);
      }
    };

    socket.on('data', onData);
  }

  /** 调上层 HTTP 钩子并写出唯一响应；无论成功失败都 Connection: close。 */
  async respondHttp(socket: Socket, request: HttpRequestInit): Promise<void> {
    let response: HttpResponse;
    try {
      response = this.opts.onHttpRequest
        ? await this.opts.onHttpRequest(request)
        : { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'PageTap receiver: not found\n' };
    } catch (err) {
      response = {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: `receiver error: ${err instanceof Error ? err.message : String(err)}\n`,
      };
    }
    if (socket.destroyed) return;
    const payload = Buffer.from(response.body, 'utf8');
    const head = [
      `HTTP/1.1 ${response.status} ${STATUS_TEXT[response.status] ?? 'OK'}`,
      ...Object.entries(response.headers).map(([name, value]) => `${name}: ${value}`),
      `Content-Length: ${payload.length}`,
      'Connection: close',
      '', '',
    ].join('\r\n');
    try {
      socket.end(Buffer.concat([Buffer.from(head, 'latin1'), payload]));
    } catch (_) {
      try { socket.destroy(); } catch (_) { /* ignore */ }
    }
  }

  reject(socket: Socket, status: number, reason: string): void {
    try { socket.end(textResponse(status, reason)); } catch (_) { /* ignore */ }
    const timer = setTimeout(() => { try { socket.destroy(); } catch (_) { /* ignore */ } }, 200);
    timer.unref?.();
  }

  /** 校验 upgrade 请求并移交 Connection；rest 是紧随请求头到达的首批帧数据。 */
  acceptUpgrade(socket: Socket, head: ParsedHead, rest: Buffer): void {
    const key = head.headers['sec-websocket-key'];
    const upgrade = (head.headers.upgrade ?? '').toLowerCase();
    if (upgrade !== 'websocket' || !key) {
      this.reject(socket, 400, 'Expected a WebSocket upgrade');
      return;
    }

    let pathname = '/';
    let search = new URLSearchParams();
    try {
      const u = new URL(head.url || '/', 'http://127.0.0.1');
      pathname = u.pathname;
      search = u.searchParams;
    } catch (_) { /* ignore */ }

    const expectedPath = this.opts.path || '/pagetap';
    if (pathname !== expectedPath) {
      this.reject(socket, 404, `Unknown path ${pathname}`);
      return;
    }
    if (this.opts.token && search.get('token') !== this.opts.token) {
      this.reject(socket, 401, 'Invalid or missing token');
      return;
    }

    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    try {
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
    } catch (_) {
      try { socket.destroy(); } catch (_) { /* ignore */ }
      return;
    }

    // Connection 构造器接管 socket 的 data 事件与超时（120s 空闲销毁）。
    const conn = new Connection(socket, {
      onMessage: this.opts.onMessage,
      onClose: (c) => {
        this.connections.delete(c);
        if (this.opts.onClose) this.opts.onClose(c);
      },
    });
    this.connections.add(conn);
    if (this.opts.onConnection) this.opts.onConnection(conn);
    if (rest.length > 0) conn.onData(rest);
  }

  /** 调用第一个已连接扩展上的服务。 */
  call(service: ServiceCall, timeoutMs = 45000): Promise<ServiceResult<unknown>> {
    for (const c of this.connections) {
      if (!c.closed) return c.call(service, timeoutMs);
    }
    return Promise.reject(new RelayFailedError('no extension connected'));
  }

  listen(): Promise<AddressInfo> {
    return new Promise((resolve, reject) => {
      this.tcpServer.once('error', reject);
      this.tcpServer.listen(this.opts.port ?? 0, this.opts.host, () => {
        this.tcpServer.removeListener('error', reject);
        resolve(this.tcpServer.address() as AddressInfo);
      });
    });
  }

  close(): Promise<void> {
    for (const conn of this.connections) conn.destroy();
    this.connections.clear();
    for (const socket of this.sockets) {
      try { socket.destroy(); } catch (_) { /* ignore */ }
    }
    this.sockets.clear();
    return new Promise((resolve) => this.tcpServer.close(() => resolve()));
  }
}
