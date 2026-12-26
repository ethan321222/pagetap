/**
 * @pagetap/protocol 四层契约的编译期测试。
 *
 * 本文件从不执行 —— `npm run typecheck` 通过它证明公共契约内部自洽，
 * 且在不 import 任何扩展代码的情况下可被第三方直接使用。
 */
import {
  ERROR_NAMES, ERROR_CTORS, SERVICE_NAMES,
  ServiceError, MissingTabIdError, SelectorTimeoutError, deserializeError,
  validateCall, isWsFrame, serializeError,
  DEFAULT_WS_URL, DEFAULT_HTTP_URL, HTTP_CALL_PATH, PROTOCOL_VERSION,
  DEFAULT_RECEIVER_CONFIG,
} from '@pagetap/protocol';
import type {
  CaptureRecord, CaptureEvent, CaptureRule, RuleDecision, HeaderBag,
  PageTapConfig, ReceiverConfig,
  ServiceRequest, ServiceResult, ServiceName, ServiceCall, ServiceReply,
  ServiceSchemas, ServiceErrorWire, ErrorName,
  WsFrame,
  OpenMode, OpenPageRequest, OpenPageData,
  DomFormat, GetDomRequest, GetDomData,
  InteractiveElement, GetInteractivesRequest, GetInteractivesData,
  GetTabIdByUrlRequest, GetTabIdByUrlData, TabListItem,
  GetTabListRequest, GetTabListData,
  ActivateTabRequest, ActivateTabData, CloseTabRequest, CloseTabData,
  WaitLoadVia, WaitLoadRequest, WaitLoadData,
  ScrollDirection, ScrollPageRequest, ScrollPageData,
  ActionWorld, CaptureScreenshotRequest, CaptureScreenshotData,
  ClickElementRequest, ClickElementData,
  GetPageMetaRequest, GetPageMetaData, PageMeta,
  PageState, GetPageStateRequest, GetPageStateData,
  ExecuteScriptRequest, ExecuteScriptData, FetchPageRequest, FetchPageData,
  StatusData, HealthData, RecordsRequest, RecordsData,
  RecordStatesRequest, RecordStatesData, EntityStateRequest, EntityStateData,
} from '@pagetap/protocol';

// ── 配置层 ────────────────────────────────────────────────────────────
const headers: HeaderBag = { 'content-type': 'json' };
const rules: CaptureRule[] = [
  { id: 'json', enabled: true, match: { responseHeaders: headers }, action: 'send' },
  { id: 'fallback', enabled: true, match: {}, action: 'skip' },
];
const decision: RuleDecision = { action: 'send', rule: 'json', verdict: 'match' };
const cfg: PageTapConfig = {
  enabled: true, wsUrl: DEFAULT_WS_URL, token: '', debug: true, rules,
  captureFetch: true, captureXhr: true, captureMediaDom: true,
  captureWebRequestMeta: true, dedupeWebRequest: true,
  maxBodyBytes: 1024 * 1024, batchMs: 60, queueLimit: 2000,
};
const receiverCfg: ReceiverConfig = DEFAULT_RECEIVER_CONFIG;

// ── 事件流层 ──────────────────────────────────────────────────────────
const fullRecord: CaptureRecord = {
  id: 'r1', version: PROTOCOL_VERSION, source: 'fetch',
  url: 'https://api.example.org/v1/data', method: 'POST', status: 200,
  responseHeaders: headers, decision: decision.action, rule: decision.rule,
  hasBody: true, bodySize: 12, bodyBase64: 'eyJvayI6MX0=',
  startedAt: 1, finishedAt: 2, tabId: 3,
};
const minimalRecord: CaptureRecord = { url: 'https://example.org/x' };
const event: CaptureEvent = { records: [fullRecord, minimalRecord] };

// ── 服务层：Request / Data / ServiceResult ─────────────────────────────
const openMode: OpenMode = 'background';
const openReq: OpenPageRequest = { url: 'https://example.org', mode: openMode, active: false };
const openData: OpenPageData = { url: 'https://example.org/', mode: openMode, tabId: 7 };
const openReply: ServiceReply<'open'> = { ok: true, data: openData };

const domFormat: DomFormat = 'text';
const domReq: GetDomRequest = { tabId: 7, format: domFormat, selector: 'main' };
const domData: GetDomData = { tabId: 7, content: '<p>x</p>', chars: 9, truncated: false };
const interactive: InteractiveElement = {
  ref: '@e3', role: 'button', name: '登录', tag: 'button', disabled: false, visible: true, frameId: 0,
};
const interReq: GetInteractivesRequest = { tabId: 7 };
const interData: GetInteractivesData = {
  tabId: 7, elements: [interactive], text: '- button "登录" [ref=@e3]', count: 1,
};
const lookupReq: GetTabIdByUrlRequest = { url: 'example.org' };
const lookupData: GetTabIdByUrlData = { tabId: 7, url: 'https://example.org/', matchedTabs: 2 };
const tabRow: TabListItem = {
  tabId: 7, url: 'https://example.org/', title: 'Example', active: true, windowId: 1, status: 'complete',
};
const listReq: GetTabListRequest = { url: 'example.org', windowId: 1 };
const listData: GetTabListData = { tabs: [tabRow], count: 1 };
const actReq: ActivateTabRequest = { tabId: 7 };
const actData: ActivateTabData = { tabId: 7, windowId: 1, activated: true, focused: true };
const closeReq: CloseTabRequest = { tabId: 7 };
const closeData: CloseTabData = { tabId: 7, url: 'https://example.org/', closed: true };
const waitVia: WaitLoadVia = 'webNavigation';
const waitReq: WaitLoadRequest = { tabId: 7, selector: 'main article' };
const waitData: WaitLoadData = { via: waitVia, tabId: 7, url: 'https://example.org/', selectorMatched: true, timedOut: false };
const scrollDir: ScrollDirection = 'bottom';
const scrollReq: ScrollPageRequest = { tabId: 7, direction: scrollDir, behavior: 'auto' };
const scrollData: ScrollPageData = { tabId: 7, direction: scrollDir, before: 0, scrollY: 3200, maxScroll: 3200 };
const actionWorld: ActionWorld = 'MAIN';
const shotReq: CaptureScreenshotRequest = { tabId: 7, format: 'png' };
const shotData: CaptureScreenshotData = { tabId: 7, dataUrl: 'data:image/png;base64,', activated: false };
const clickReq: ClickElementRequest = { tabId: 7, selector: 'button.submit', index: 0 };
const clickData: ClickElementData = { tabId: 7, tag: 'button', matched: 1 };
const metaReq: GetPageMetaRequest = { tabId: 7 };
const metaData: GetPageMetaData = {
  tabId: 7,
  document: {
    title: 'x', lang: 'zh', charset: 'UTF-8', readyState: 'complete', url: 'https://example.org/',
    description: '', ogTitle: '', ogImage: '', canonical: '',
    viewport: { innerWidth: 1280, innerHeight: 720, devicePixelRatio: 1, scrollWidth: 1280, scrollHeight: 2000, scrollY: 0 },
  },
};
const state: PageState = {
  url: 'https://example.org/', title: 'x', readyState: 'complete',
  visibilityState: 'hidden', hidden: true, hasFocus: false, windowFocused: false,
  scrollY: 1200, docHeight: 9000, viewportHeight: 720, maxScroll: 8280,
};
const stateReq: GetPageStateRequest = { tabId: 7 };
const stateData: GetPageStateData = { tabId: 7, state };
const evalReq: ExecuteScriptRequest = { tabId: 7, code: 'document.title', world: actionWorld };
const evalData: ExecuteScriptData = { tabId: 7, value: 'x', world: actionWorld };
const fetchReq: FetchPageRequest = { tabId: 7, url: 'https://example.org/api', method: 'GET' };
const fetchData: FetchPageData = { tabId: 7, status: 200, body: '{}', chars: 2 };

const statusData: StatusData = { enabled: true, connected: true, queued: 0, dropped: 0, sent: 1, received: 0 };
const healthData: HealthData = { service: 'pagetap-receiver', version: PROTOCOL_VERSION, clients: 1, path: '/pagetap' };
const recordsReq: RecordsRequest = { tabId: 7, limit: 100, body: true };
const recordsData: RecordsData = { records: [], count: 0, matched: 0, buffered: 0 };
const statesReq: RecordStatesRequest = { tabId: 7 };
const statesData: RecordStatesData = {
  records: 0, bySource: {}, byMethod: {}, byDecision: {}, firstAt: null, lastAt: null,
  totalBodyBytes: 0, withBody: 0, buffered: 0, entityCount: 0, entityCounter: 'none',
};
const entityReq: EntityStateRequest = { tabId: 7 };
const entityData: EntityStateData = { totals: {}, seen: 0 };

// ServiceSchemas 键集合锁定
const schemaCheck: ServiceSchemas['getTabList'] = { request: listReq, data: listData };
const nameCheck: ServiceName = 'getTabList';
const callCheck: ServiceCall<'getTabList'> = { name: 'getTabList', request: listReq };
const baseCheck: ServiceRequest = domReq;

// 判别联合：name 确定后 request 类型随之锁定
function handleCall(call: ServiceCall): string {
  switch (call.name) {
    case 'getDom': return String(call.request.tabId);
    case 'getTabList': return String(call.request.windowId ?? 'all');
    case 'status': return 'status';
    default: return call.name;
  }
}

// 结果信封按 ok 判别
function handleResult<T>(res: ServiceResult<T>): string {
  return res.ok ? JSON.stringify(res.data) : res.error.message;
}

// ── 传输层：统一 WsFrame ──────────────────────────────────────────────
const hello: WsFrame = {
  type: 'hello', payload: { client: 'pagetap-extension', version: PROTOCOL_VERSION, token: '' },
};
const welcome: WsFrame = {
  type: 'welcome', payload: { service: 'pagetap-receiver', version: PROTOCOL_VERSION, at: 1 },
};
const ping: WsFrame = { type: 'ping', payload: { at: 1 } };
const pong: WsFrame = { type: 'pong', payload: { at: 1 } };
const frameEvent: WsFrame = { type: 'event', payload: event };
const frameCall: WsFrame = { type: 'call', id: 'c1', payload: callCheck };
const frameResult: WsFrame = {
  type: 'callResult',
  id: 'c1',
  payload: { ok: false, error: serializeError(new MissingTabIdError()) },
};

function handleFrame(frame: WsFrame): string {
  switch (frame.type) {
    case 'hello': return frame.payload.client;
    case 'ping': return String(frame.payload.at);
    case 'event': return String(frame.payload.records.length);
    case 'call': return frame.payload.name;
    case 'callResult': return frame.payload.ok ? 'ok' : frame.payload.error.name;
    default: return frame.type;
  }
}

// ── 错误契约 ──────────────────────────────────────────────────────────
const errName: ErrorName = 'selector_timeout';
const err: ServiceError = new SelectorTimeoutError(undefined, { tabId: 7, via: 'content' });
const wire: ServiceErrorWire = err.toWire();
const restored: ServiceError = deserializeError(wire);
const errCtor = ERROR_CTORS[errName];

// 引用一遍，让开启 noUnusedLocals 的配置也不报错。
void [
  cfg, receiverCfg, event, openReq, openData, openReply, domReq, domData, interReq, interData,
  lookupReq, lookupData, listReq, listData, actReq, actData, closeReq, closeData,
  waitReq, waitData, scrollReq, scrollData, shotReq, shotData, clickReq, clickData,
  metaReq, metaData, stateReq, stateData, evalReq, evalData, fetchReq, fetchData,
  statusData, healthData, recordsReq, recordsData, statesReq, statesData, entityReq, entityData,
  schemaCheck, nameCheck, baseCheck, handleCall, handleResult,
  hello, welcome, ping, pong, frameEvent, frameCall, frameResult, handleFrame,
  ERROR_NAMES, SERVICE_NAMES, errCtor, restored,
  DEFAULT_HTTP_URL, HTTP_CALL_PATH, validateCall, isWsFrame,
];
