/**
 * PageTap receiver —— 应用主体（可被 import，无顶层副作用）。
 *
 * 由 apps/server/src/index.ts 或打包产物 pt.exe 的 `server start` 子命令调用：
 *   const receiver = await startReceiver(cfg);
 *   ...
 *   await receiver.close();
 *
 * 纯被动接收端：监听 127.0.0.1，解码 Chrome 扩展发来的 JSON record，
 * 每条捕获请求落一个文件。无 UI、无 Electron、无第三方包。
 */
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { WsServer, type HttpRequestInit, type HttpResponse } from './ws-server.js';
import { FileCaptureStore, type CaptureStore, type CaptureRecord, type AppendOutcome } from './storage.js';
import type { Config } from './config.js';
import {
  HTTP_CALL_PATH, PROTOCOL_VERSION, isWsFrame, validateCall, serializeError,
  EntityStateNotEnabledError, CommandNotAllowedError, InvalidCallError,
} from '@pagetap/protocol';
import type {
  ServiceCall, ServiceResult, RecordInfo, RecordsData,
  RecordStatesData, EntityStateData, HealthData, WsFrame,
} from '@pagetap/protocol';
import { decodeBodyText, utf8ByteLength, sanitizeCaptureRecord } from '@pagetap/archive';

export interface Receiver {
  /** 关闭 WS/HTTP、刷盘、清定时器；可重复调用（幂等）。 */
  close(): Promise<void>;
  /** close() 完成（含经本机 /shutdown 触发的关闭）时 resolve；宿主据此在优雅停止后退出进程。 */
  closed: Promise<void>;
}

/** 本机优雅停止端点：POST /shutdown；要求 x-pagetap-shutdown: 1，防浏览器跨站简单请求误触。 */
const SHUTDOWN_PATH = '/shutdown';
const SHUTDOWN_HEADER = 'x-pagetap-shutdown';

/**
 * 起一个完整 receiver。不读 process.argv、不挂 SIGINT/SIGTERM，
 * 启停完全由调用方控制；每次调用返回独立实例。
 */
export async function startReceiver(cfg: Config): Promise<Receiver> {
  // ── 可选的实体计数钩子（与站点无关）──────────────────────────────
  // 服务端不知道什么算一条"回答"。调用方提供的 .mjs 导出
  // count(url, bodyText) -> number | null；record 到达时把结果累加进
  // entityCount（record 出环被淘汰后计数仍然保留）。
  type EntityCounter = { count: (url: string, bodyText: string) => number | null };
  let entityCounter: EntityCounter | null = null;
  if (cfg.countScript) {
    try {
      const mod = await import(pathToFileURL(path.resolve(cfg.countScript)).href);
      if (typeof mod.count === 'function') {
        entityCounter = mod as EntityCounter;
      } else {
        process.stderr.write(`[pagetap] count-script ${cfg.countScript} has no count() export; ignored\n`);
      }
    } catch (err) {
      process.stderr.write(`[pagetap] count-script load failed: ${String((err as Error)?.message || err)}; continuing without entity counter\n`);
    }
  }

  // ── 实体计数的持久化状态（重启不丢）──────────────────────────────
  // 内存环重启即清空，entityCount（由环内 record 累加而来）会在收割中途
  // 归零。用 --entity-state 保存：
  //   seen:   已计数过的 "tabId|url" key —— 同一请求绝不重复计数
  //   totals: 每个 tabId 累计的 entityCount
  // 启动时加载，节流 + 退出时刷盘。与站点无关：服务端只按 tab/url 存数字，
  // 什么算一个实体完全由 count-script 决定。
  interface EntityStateFile {
    version: 1;
    seen: string[];
    totals: Record<string, number>;
  }
  const entityStateFile = cfg.countScript && cfg.entityStateFile
    ? path.resolve(cfg.entityStateFile) : '';
  const seenKeys = new Set<string>();
  const entityTotals = new Map<number, number>();
  let entityStateDirty = false;

  function loadEntityState(): void {
    if (!entityStateFile) return;
    try {
      const raw = fs.readFileSync(entityStateFile, 'utf8');
      const data = JSON.parse(raw) as EntityStateFile;
      if (Array.isArray(data.seen)) for (const k of data.seen) if (typeof k === 'string') seenKeys.add(k);
      if (data.totals && typeof data.totals === 'object') {
        for (const [k, v] of Object.entries(data.totals)) {
          const tab = Number(k);
          if (Number.isFinite(tab) && typeof v === 'number' && Number.isFinite(v)) entityTotals.set(tab, v);
        }
      }
      process.stderr.write(`[pagetap] entity-state loaded: ${seenKeys.size} seen, ${entityTotals.size} tabs\n`);
    } catch (err) {
      // 首次运行没有文件是正常的；文件损坏也不致命。
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        process.stderr.write(`[pagetap] entity-state load failed: ${String((err as Error)?.message || err)}; starting fresh\n`);
      }
    }
  }

  function flushEntityState(): void {
    if (!entityStateFile || !entityStateDirty) return;
    try {
      const data: EntityStateFile = {
        version: 1,
        seen: [...seenKeys],
        totals: Object.fromEntries([...entityTotals].map(([tab, n]) => [String(tab), n])),
      };
      fs.mkdirSync(path.dirname(entityStateFile), { recursive: true });
      const tmp = entityStateFile + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
      fs.renameSync(tmp, entityStateFile); // 原子替换
      entityStateDirty = false;
    } catch (err) {
      process.stderr.write(`[pagetap] entity-state flush failed: ${String((err as Error)?.message || err)}\n`);
    }
  }

  loadEntityState();
  const entityStateTimer = setInterval(flushEntityState, 2000);
  entityStateTimer.unref();

  // ↓ 换存储改这一处：实现 CaptureStore 后替换默认文件实现即可。
  const store: CaptureStore = new FileCaptureStore({
    root: cfg.outDir,
    storeBody: cfg.storeBody,
    logUrls: cfg.logUrls,
    onError: (line) => dbg(line),
    onOutcome: (r, rec) => reportOutcome(r, rec),
  });
  const t0 = Date.now();

  function log(line: string): void {
    if (!cfg.quiet) process.stdout.write(line + '\n');
  }

  function dbg(line: string): void {
    if (!cfg.quiet) process.stdout.write('[PageTap][SRV] ' + line + '\n');
  }

  const srvStats = { records: 0, withBody: 0 };

  // ── GET /records 用的内存 record 环 ─────────────────────────────────
  // 下游可能错过 WS 实时窗口。保留最近 N 条 record —— 元数据和 body 文本
  // 都留 —— 任何 record 都能随时经 /records 回放（WS 推送是发完即忘，
  // 环就是兜底）。内存有两重上限：record 条数（--ring-size，默认 10000）
  // 和 body 总字节数（--ring-body-mb，默认 1024MB）。body 预算耗尽时
  // 最老的 body 先被丢；元数据永远保留。
  const RECORD_RING_MAX = cfg.ringSize;
  const RING_BODY_BUDGET = cfg.ringBodyMb * 1024 * 1024;
  /** ring 内部条目：协议 RecordInfo 加上本地实体计数增量。 */
  interface RingEntry extends RecordInfo {
    entityDelta?: number;
  }
  const recordRing: RingEntry[] = [];
  let ringBodyBytes = 0;

  function releaseBody(info: RingEntry): void {
    if (info.body !== undefined) {
      ringBodyBytes -= Buffer.byteLength(info.body, 'utf8');
      delete info.body;
    }
  }

  function rememberRecord(rec: CaptureRecord): void {
    const info: RingEntry = {
      id: rec.id,
      source: rec.source,
      method: rec.method,
      url: rec.url,
      status: rec.status,
      tabId: typeof rec.tabId === 'number' ? rec.tabId : undefined,
      frameId: typeof rec.frameId === 'number' ? rec.frameId : undefined,
      startedAt: rec.startedAt,
      receivedAt: rec.receivedAt,
      hasBody: rec.hasBody === true,
      bodySize: typeof rec.bodySize === 'number' ? rec.bodySize : undefined,
      decision: rec.decision,
      rule: rec.rule,
      skipReason: rec.skipReason,
    };

    // 保留 body 文本供回放。与落盘共用 @pagetap/archive 的解码与字节度量；
    // 坏的 base64 绝不能砸掉接收链路。
    if (rec.hasBody === true && typeof rec.bodyBase64 === 'string' && rec.bodyBase64.length > 0) {
      try {
        const text = decodeBodyText(rec.bodyBase64);
        info.body = text;
        ringBodyBytes += utf8ByteLength(text);
        // 实体计数发生在到达时，赶在 body 被淘汰之前。
        // 按 record 存储，/record-states 的过滤（tabId/pattern/since）才生效。
        // 回调决定什么算数；返回 null 或抛错都表示"这不是我要的 record"。
        if (entityCounter && info.url) {
          // 用 --entity-state 时按 tabId|url 去重，重新滚动（或重启后）
          // 的请求不会虚增计数；累加进持久化的 per-tab 总数，
          // 而不是依赖易失的内存环。
          const dedupeKey = `${info.tabId ?? '-'}|${info.url}`;
          if (entityStateFile && seenKeys.has(dedupeKey)) {
            // 本会话或上次会话已计过数：跳过回调。
          } else {
            try {
              const n = entityCounter.count(info.url, text);
              if (typeof n === 'number' && Number.isFinite(n) && n > 0) {
                info.entityDelta = n;
                if (entityStateFile && typeof info.tabId === 'number') {
                  seenKeys.add(dedupeKey);
                  entityTotals.set(info.tabId, (entityTotals.get(info.tabId) || 0) + n);
                  entityStateDirty = true;
                }
              }
            } catch (_) { /* 坏 body 绝不能砸掉接收链路 */ }
          }
        }
      } catch (_) { /* 只留元数据也仍然有用 */ }
    }

    recordRing.push(info);

    // 上限一：record 条数 —— 整条淘汰最老的 record。
    while (recordRing.length > RECORD_RING_MAX) {
      const evicted = recordRing.shift();
      if (evicted) releaseBody(evicted);
    }

    // 上限二：body 预算 —— 最老的 body 先丢，元数据保留。
    // 刚到达的 record 总是保住自己的 body（调用方通常拉最新的）；
    // 单条 body 超预算时就让它独占。例外：预算为 0 表示一条 body 都不留。
    if (RING_BODY_BUDGET === 0) {
      releaseBody(info);
    }
    while (ringBodyBytes > RING_BODY_BUDGET) {
      const oldestWithBody = recordRing.find((r) => r.body !== undefined && r !== info);
      if (!oldestWithBody) break;
      releaseBody(oldestWithBody);
    }
  }

  // ── 转发到 ingest 服务（可选）──────────────────────────────────────
  // 被动捕获仍是唯一数据源，转发只是副作用。绝不能让慢/挂掉的 ingest
  // 服务堵住 WebSocket 接收链路：批量攒记录、异步发、带超时、失败即丢
  // （本地文件仍在）。
  const FORWARD_BATCH_MS = 400;
  const FORWARD_MAX_BATCH = 50;
  const FORWARD_TIMEOUT_MS = 8000;
  // 转发的是脱敏后的 CaptureRecord 本身，不做内容分类或解析。
  const forwardQueue: CaptureRecord[] = [];
  const fwdStats = { sent: 0, records: 0, failed: 0, dropped: 0, lastError: '' };
  let forwardTimer: NodeJS.Timeout | null = null;
  let forwarding = false;

  function scheduleForward(): void {
    if (!cfg.forwardUrl || forwardTimer) return;
    forwardTimer = setTimeout(() => { forwardTimer = null; void flushForward(); }, FORWARD_BATCH_MS);
    forwardTimer.unref();
  }

  async function flushForward(): Promise<void> {
    if (forwarding || !cfg.forwardUrl || forwardQueue.length === 0) return;
    forwarding = true;
    const batch = forwardQueue.splice(0, FORWARD_MAX_BATCH);
    const payload = JSON.stringify({ records: batch });
    let timer: NodeJS.Timeout | undefined;
    try {
      const ctl = new AbortController();
      timer = setTimeout(() => ctl.abort(), FORWARD_TIMEOUT_MS);
      const res = await fetch(cfg.forwardUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        signal: ctl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      fwdStats.sent++;
      fwdStats.records += batch.length;
      dbg('FORWARD ok batch=' + batch.length + ' total=' + fwdStats.records);
    } catch (err) {
      fwdStats.failed++;
      fwdStats.dropped += batch.length;
      fwdStats.lastError = String((err as { message?: string })?.message || err);
      dbg('FORWARD FAILED ' + fwdStats.lastError + ' (dropped ' + batch.length + '; local files kept)');
    } finally {
      if (timer) clearTimeout(timer);
      forwarding = false;
      // 把请求在途期间新排队的余量继续排出去。
      if (forwardQueue.length) scheduleForward();
    }
  }

  /** 转发是独立副作用：全量发送脱敏后的 CaptureRecord，内容由下游自行判断。 */
  function enqueueForward(rec: CaptureRecord): void {
    if (!cfg.forwardUrl) return;
    forwardQueue.push(rec);
    if (forwardQueue.length >= FORWARD_MAX_BATCH) void flushForward();
    else scheduleForward();
  }

  /** 默认文件实现的诊断日志输出（不属于 CaptureStore 契约）。 */
  function reportOutcome(result: AppendOutcome, rec: CaptureRecord): void {
    if (result.outcome === 'written') {
      // 始终打印：这正是我们要找的成功路径。
      dbg('WROTE FILE ' + result.file +
          '  bodyBytes=' + result.bodyBytes +
          ' b64len=' + (rec.bodyBase64 ? rec.bodyBase64.length : 0) +
          ' url=' + rec.url);
      return;
    }
    if (result.outcome === 'logged') {
      // 无 body 的 record：仅元数据、被规则跳过，或不透明类型。只记 URL。
      if (!cfg.quiet && cfg.logUrls) {
        process.stdout.write(`[url] ${rec.source || 'other'}\t${rec.status == null ? '-' : rec.status}\t${rec.method || 'GET'}\t${rec.url}\n`);
      }
      if (cfg.debug) {
        dbg('NO FILE  reason=' + result.reason +
            ' decision=' + (rec.decision || '-') + ' rule=' + (rec.rule || '-') +
            ' hasBody=' + rec.hasBody +
            ' source=' + (rec.source || '?') +
            ' url=' + String(rec.url).slice(0, 140));
      }
    }
  }

  function handleRecord(rec: CaptureRecord): void {
    if (!rec || typeof rec !== 'object' || !rec.url) return;
    rememberRecord(rec);
    // 对外出口统一脱敏一次：本地环保留原始，落盘与转发共用同一份安全记录。
    const safe = sanitizeCaptureRecord(rec);
    try {
      const result = store.save(safe);
      if (result && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch((err) => {
          dbg('STORE FAILED reason=' + String((err as { message?: string })?.message || err) +
            ' url=' + rec.url);
        });
      }
    } catch (err) {
      dbg('STORE FAILED reason=' + String((err as { message?: string })?.message || err) +
        ' url=' + rec.url);
    }
    enqueueForward(safe);
  }

  // ── HTTP 适配器：唯一 POST /call，与 WS call 帧一一对称 ────────────
  // 接收端对业务语义一无所知：四个状态查询本地执行，其余透明转发给扩展；
  // 包括参数错误与传输故障在内，所有结果统一为 ServiceResult 信封。
  // HTTP 请求体已由 ws-server 的 node:net 前端按 Content-Length 读全。
  function jsonResponse(body: ServiceResult<unknown>): HttpResponse {
    return {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
    };
  }

  function parseJsonBody(body: Buffer): unknown {
    if (body.length === 0) return {};
    try {
      return JSON.parse(body.toString('utf8'));
    } catch {
      throw new InvalidCallError('invalid JSON body');
    }
  }

  /** 接收端状态查询在本地执行；浏览器能力必须由扩展执行。 */
  function isLocalService(name: ServiceCall['name']): boolean {
    return name === 'health' || name === 'records' || name === 'recordStates' || name === 'entityState';
  }

  /** 按 tabId / since / pattern 过滤内存 ring。 */
  function filterRecords(filter: { tabId?: number; since?: number; pattern?: string }): RingEntry[] {
    const pattern = (filter.pattern || '').toLowerCase();
    return recordRing.filter((r) => {
      if (filter.tabId != null && r.tabId !== filter.tabId) return false;
      if (filter.since != null && !(typeof r.startedAt === 'number' && r.startedAt >= filter.since)) return false;
      if (pattern && !(r.url || '').toLowerCase().includes(pattern)) return false;
      return true;
    });
  }

  function executeLocalService(call: ServiceCall): ServiceResult<unknown> {
    switch (call.name) {
      case 'health': {
        const data: HealthData = {
          service: 'pagetap-receiver',
          version: PROTOCOL_VERSION,
          clients: server.connections.size,
          path: cfg.path,
        };
        return { ok: true, data };
      }
      case 'records': {
        const req = call.request;
        const limit = Math.min(req.limit ?? 100, RECORD_RING_MAX);
        const matched = filterRecords(req);
        const selected = matched.slice(-limit).reverse();
        const records: RecordInfo[] = req.body === false
          ? selected.map(({ body: _body, entityDelta: _delta, ...rest }) => rest)
          : selected.map(({ entityDelta: _delta, ...rest }) => rest);
        const data: RecordsData = {
          records,
          count: records.length,
          matched: matched.length,
          buffered: recordRing.length,
        };
        return { ok: true, data };
      }
      case 'recordStates': {
        const matched = filterRecords(call.request);
        const bySource: Record<string, number> = {};
        const byMethod: Record<string, number> = {};
        const byDecision: Record<string, number> = {};
        let firstAt: number | null = null;
        let lastAt: number | null = null;
        let totalBodyBytes = 0;
        let withBody = 0;
        let entityTotal = 0;

        if (entityStateFile) {
          if (call.request.tabId != null) {
            entityTotal = entityTotals.get(call.request.tabId) || 0;
          } else {
            for (const n of entityTotals.values()) entityTotal += n;
          }
        }
        for (const r of matched) {
          if (typeof r.entityDelta === 'number' && !entityStateFile) entityTotal += r.entityDelta;
          const source = r.source || 'unknown';
          bySource[source] = (bySource[source] || 0) + 1;
          const method = r.method || 'GET';
          byMethod[method] = (byMethod[method] || 0) + 1;
          const decision = r.decision || 'none';
          byDecision[decision] = (byDecision[decision] || 0) + 1;
          if (typeof r.startedAt === 'number') {
            if (firstAt == null || r.startedAt < firstAt) firstAt = r.startedAt;
            if (lastAt == null || r.startedAt > lastAt) lastAt = r.startedAt;
          }
          if (typeof r.bodySize === 'number') totalBodyBytes += r.bodySize;
          if (r.hasBody === true) withBody++;
        }
        const data: RecordStatesData = {
          records: matched.length,
          bySource,
          byMethod,
          byDecision,
          firstAt,
          lastAt,
          totalBodyBytes,
          withBody,
          buffered: recordRing.length,
          entityCount: entityTotal,
          entityCounter: entityCounter ? 'loaded' : 'none',
        };
        return { ok: true, data };
      }
      case 'entityState': {
        if (!entityStateFile) throw new EntityStateNotEnabledError();
        const tabId = call.request.tabId;
        if (tabId != null) {
          entityTotals.delete(tabId);
          for (const k of seenKeys) if (k.startsWith(`${tabId}|`)) seenKeys.delete(k);
        } else {
          entityTotals.clear();
          seenKeys.clear();
        }
        entityStateDirty = true;
        flushEntityState();
        const data: EntityStateData = {
          totals: Object.fromEntries(entityTotals),
          seen: seenKeys.size,
        };
        return { ok: true, data };
      }
      default:
        throw new CommandNotAllowedError('service is not available on receiver');
    }
  }

  function dispatchCall(call: ServiceCall): Promise<ServiceResult<unknown>> {
    return isLocalService(call.name) ? Promise.resolve(executeLocalService(call)) : server.call(call);
  }

  async function handleCallHttp(req: HttpRequestInit): Promise<HttpResponse> {
    try {
      const call = validateCall(parseJsonBody(req.body));
      const reply = await dispatchCall(call);
      dbg(`HTTP /call name=${call.name} ok=${reply.ok}`);
      return jsonResponse(reply);
    } catch (err) {
      return jsonResponse({ ok: false, error: serializeError(err) });
    }
  }

  const server = new WsServer({
    host: cfg.host,
    port: cfg.port,
    path: cfg.path,
    token: cfg.token,

    onConnection: () => log('[+] extension connected'),
    onClose: () => log('[-] extension disconnected'),
    onError: (err) => {
      if (!cfg.quiet) process.stderr.write(`[pagetap] server error: ${err.message}\n`);
    },
    onHttpRequest: (req) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === HTTP_CALL_PATH && req.method === 'POST') {
        return handleCallHttp(req);
      }
      if (url.pathname === SHUTDOWN_PATH && req.method === 'POST') {
        if (req.headers[SHUTDOWN_HEADER] !== '1') {
          return { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'forbidden\n' };
        }
        // 先让响应完整写回，再走优雅关闭（刷盘 → 关服务 → closed）；退出进程由宿主负责。
        setTimeout(() => { void shutdown(); }, 50);
        return { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: '{"ok":true}\n' };
      }
      return {
        status: 404,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body: 'PageTap receiver: POST /call only\n',
      };
    },

    onMessage: (_conn, text) => {
      let parsed: unknown;
      try { parsed = JSON.parse(text); } catch (_) { return; }
      if (!isWsFrame(parsed)) {
        if (cfg.debug) dbg(`DROP malformed frame: ${text.slice(0, 200)}`);
        return;
      }
      const frame: WsFrame = parsed;

      switch (frame.type) {
        case 'hello': {
          if (cfg.token && frame.payload.token !== cfg.token) {
            _conn.destroy();
            return;
          }
          log(`[hello] ${frame.payload.client || 'unknown'} v${frame.payload.version || '?'}`);
          _conn.sendText(JSON.stringify({
            type: 'welcome',
            payload: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, at: Date.now() },
          }));
          return;
        }
        case 'ping':
          _conn.sendText(JSON.stringify({ type: 'pong', payload: { at: Date.now() } }));
          return;
        case 'callResult':
          if (cfg.debug) {
            dbg(`CALL RESULT id=${frame.id} ok=${frame.payload.ok}`);
          }
          return;
        case 'event': {
          const records = frame.payload.records;
          const bodies = records.filter((r) => r && r.hasBody === true).length;
          srvStats.records += records.length;
          srvStats.withBody += bodies;
          if (cfg.debug || cfg.verbose) {
            dbg('BATCH records=' + records.length + ' withBody=' + bodies);
          }
          for (const rec of records) handleRecord(rec);
          if (!cfg.debug && !cfg.verbose && srvStats.records % 100 === 0) {
            dbg('RECEIVED total=' + srvStats.records + ' withBody=' + srvStats.withBody);
          }
          return;
        }
        case 'welcome':
        case 'pong':
        case 'call':
          return;
      }
    }
  });

  await server.listen();
  log(`PageTap receiver   ws://${cfg.host}:${cfg.port}${cfg.path}`);
  log(`output            ${cfg.outDir}`);
  log(`bodies            ${cfg.storeBody ? 'one JSON file per captured request' : 'disabled (--no-body)'}`);
  log(`bodyless          ${cfg.logUrls ? 'print URL + urls.log' : 'ignored (--no-urls)'}`);
  log(`token             ${cfg.token ? 'enabled' : 'disabled'}`);
  log(`forward            ${cfg.forwardUrl ? cfg.forwardUrl + ' (batch ' + FORWARD_BATCH_MS + 'ms)' : 'disabled (--forward-url)'}`);
  log(`service            POST ${HTTP_CALL_PATH}  (ServiceCall → ServiceResult; name=health|records|recordStates|entityState served locally)`);
  log(`entity counter     ${entityCounter ? cfg.countScript + ' (entityCount in recordStates)' : 'none (use --count-script <file.mjs> to enable)'}`);
  log(`entity state       ${entityStateFile ? entityStateFile + ` (${seenKeys.size} seen, ${entityTotals.size} tabs; entityState service to reset)` : 'none (use --entity-state <file> to persist across restarts)'}`);
  log(`diagnostics       ${cfg.debug ? 'verbose per-record (--debug)' : 'key events only (--debug = all records)'}`);

  function storeStatsLine(): string {
    const s = store.stats?.();
    return s ? Object.entries(s).map(([k, v]) => `${k}=${v}`).join(' ') : '';
  }

  const statsTimer = setInterval(() => {
    if (cfg.quiet) return;
    log(`[stats] ${storeStatsLine()} records=${srvStats.records} withBody=${srvStats.withBody} fwd(sent=${fwdStats.sent} recs=${fwdStats.records} failed=${fwdStats.failed} dropped=${fwdStats.dropped} queued=${forwardQueue.length}) uptime=${Math.round((Date.now() - t0) / 1000)}s`);
  }, 30000);
  statsTimer.unref();

  let closing: Promise<void> | null = null;
  let markClosed!: () => void;
  const closed = new Promise<void>((resolve) => { markClosed = resolve; });
  function shutdown(): Promise<void> {
    if (closing) return closing;
    closing = (async () => {
      clearInterval(statsTimer);
      clearInterval(entityStateTimer);
      flushEntityState();
      if (forwardTimer) { clearTimeout(forwardTimer); forwardTimer = null; }
      // 尽力做最后一次刷盘：受 FORWARD_TIMEOUT_MS 约束，绝不会无限期阻塞退出。
      if (forwardQueue.length) await flushForward();
      if (!cfg.quiet) {
        process.stdout.write(`[done] ${storeStatsLine()} -> ${cfg.outDir}\n`);
        if (cfg.forwardUrl) {
          process.stdout.write(`[done] forward sent=${fwdStats.sent} records=${fwdStats.records} failed=${fwdStats.failed} dropped=${fwdStats.dropped}\n`);
        }
      }
      await server.close();
      await store.close?.();
    })();
    void closing.then(markClosed, markClosed);
    return closing;
  }

  return { close: shutdown, closed };
}
