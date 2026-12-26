/**
 * 服务契约 —— PageTap 唯一的「请求 → 响应」机制。
 *
 * 所有主动调用（18 个浏览器能力 + 4 个接收端查询）都在此声明：
 *   ServiceSchemas  每个服务的业务入参（*Request）与成功数据（*Data）
 *   ServiceCall     按 name 判别的请求联合
 *   ServiceResult   按 ok 判别的唯一成功/失败信封
 *   SERVICE_SPECS   与 ServiceSchemas 同源的字段规格，驱动三端运行时校验
 *
 * 领域文件（page.ts / tabs.ts / actions.ts）仅依赖本文件的 ServiceRequest 基接口；
 * 本文件以 import type 汇总各领域类型，编译后不存在运行时循环依赖。
 */

import type { ServiceErrorWire } from './errors.js';
import { InvalidCallError } from './errors.js';
import type {
  OpenPageRequest, OpenPageData, GetDomRequest, GetDomData,
  GetInteractivesRequest, GetInteractivesData, WaitLoadRequest, WaitLoadData,
  ScrollPageRequest, ScrollPageData,
} from './page.js';
import type {
  GetTabIdByUrlRequest, GetTabIdByUrlData, GetTabListRequest, GetTabListData,
  ActivateTabRequest, ActivateTabData, CloseTabRequest, CloseTabData,
} from './tabs.js';
import type {
  CaptureScreenshotRequest, CaptureScreenshotData,
  ClickElementRequest, ClickElementData,
  GetPageMetaRequest, GetPageMetaData,
  GetPageStateRequest, GetPageStateData,
  ExecuteScriptRequest, ExecuteScriptData,
  FetchPageRequest, FetchPageData,
} from './actions.js';
import type { CaptureAction, RecordSource } from './capture.js';

// ─────────────────────────────────────────────────────────────────────
// 核心基接口
// ─────────────────────────────────────────────────────────────────────

/** 所有服务请求的公共标记接口；核心不塞传输字段，入口层各自扩展。 */
export interface ServiceRequest {}

/** 唯一的成功/失败结果信封；任何服务都返回它（进程崩溃除外）。 */
export type ServiceResult<T> =
  | { ok: true; data: T; error?: never }
  | { ok: false; error: ServiceErrorWire; data?: never };

// ─────────────────────────────────────────────────────────────────────
// 查询服务的入参 / 数据（接收端状态，非浏览器能力）
// ─────────────────────────────────────────────────────────────────────

export interface StatusRequest extends ServiceRequest {}

/** 扩展运行状态。 */
export interface StatusData {
  enabled: boolean;
  connected: boolean;
  queued: number;
  dropped: number;
  sent: number;
  received: number;
  lastError?: string;
}

export interface HealthRequest extends ServiceRequest {}

/** 接收端探活状态。 */
export interface HealthData {
  service: 'pagetap-receiver';
  version: string;
  clients: number;
  path: string;
}

/** /records、/record-states 共用的过滤条件。 */
export interface RecordFilter {
  tabId?: number;
  /** epoch 毫秒；保留 startedAt >= since 的记录。 */
  since?: number;
  /** 不区分大小写的 URL 子串。 */
  pattern?: string;
}

export interface RecordsRequest extends ServiceRequest, RecordFilter {
  /** 最多返回多少条，默认 100。 */
  limit?: number;
  /** false → 仅元数据，不回放 body；默认 true。 */
  body?: boolean;
}

/** 内存 ring 中的一条记录；body 为解码后的 utf8 文本（可回放）。 */
export interface RecordInfo {
  id?: string;
  version?: string;
  source?: RecordSource;
  method?: string;
  url?: string;
  status?: number;
  tabId?: number;
  frameId?: number;
  /** epoch 毫秒，来自观察到该请求的页面。 */
  startedAt?: number;
  /** epoch 毫秒，接收端接受该记录的时间。 */
  receivedAt?: number;
  hasBody?: boolean;
  bodySize?: number;
  decision?: CaptureAction | 'engine-error';
  rule?: string;
  skipReason?: string;
  /** 解码后的 body 文本；无 body 或因预算淘汰时缺席。 */
  body?: string;
}

export interface RecordsData {
  /** 按最新在前排列，最多 limit 条。 */
  records: RecordInfo[];
  count: number;
  /** 施加 limit 之前的总数。 */
  matched: number;
  /** ring 容量。 */
  buffered: number;
}

export interface RecordStatesRequest extends ServiceRequest, RecordFilter {}

export interface RecordStatesData {
  records: number;
  bySource: Record<string, number>;
  byMethod: Record<string, number>;
  byDecision: Record<string, number>;
  firstAt: number | null;
  lastAt: number | null;
  totalBodyBytes: number;
  withBody: number;
  buffered: number;
  entityCount: number;
  entityCounter: 'loaded' | 'none';
}

export interface EntityStateRequest extends ServiceRequest {
  /** 只重置指定 tab；不传则全部重置。 */
  tabId?: number;
}

export interface EntityStateData {
  totals: Record<string, number>;
  seen: number;
}

// ─────────────────────────────────────────────────────────────────────
// 服务清单与契约表（唯一真源）
// ─────────────────────────────────────────────────────────────────────

export const SERVICE_NAMES = Object.freeze([
  // 浏览器能力（18）
  'status', 'open', 'getTabIdByUrl', 'getTabList', 'activateTab', 'closeTab',
  'getDom', 'getInteractives', 'waitTabs', 'waitNavigation', 'waitContent',
  'scroll', 'captureScreenshot', 'clickElement', 'getPageMeta', 'getPageState',
  'executeScript', 'fetchPage',
  // 接收端查询（4）
  'health', 'records', 'recordStates', 'entityState',
] as const);

export type ServiceName = (typeof SERVICE_NAMES)[number];

export interface ServiceSchemas {
  status:            { request: StatusRequest;            data: StatusData };
  open:              { request: OpenPageRequest;          data: OpenPageData };
  getTabIdByUrl:     { request: GetTabIdByUrlRequest;     data: GetTabIdByUrlData };
  getTabList:        { request: GetTabListRequest;        data: GetTabListData };
  activateTab:       { request: ActivateTabRequest;       data: ActivateTabData };
  closeTab:          { request: CloseTabRequest;          data: CloseTabData };
  getDom:            { request: GetDomRequest;            data: GetDomData };
  getInteractives:   { request: GetInteractivesRequest;   data: GetInteractivesData };
  waitTabs:          { request: WaitLoadRequest;          data: WaitLoadData };
  waitNavigation:    { request: WaitLoadRequest;          data: WaitLoadData };
  waitContent:       { request: WaitLoadRequest;          data: WaitLoadData };
  scroll:            { request: ScrollPageRequest;        data: ScrollPageData };
  captureScreenshot: { request: CaptureScreenshotRequest; data: CaptureScreenshotData };
  clickElement:      { request: ClickElementRequest;      data: ClickElementData };
  getPageMeta:       { request: GetPageMetaRequest;       data: GetPageMetaData };
  getPageState:      { request: GetPageStateRequest;      data: GetPageStateData };
  executeScript:     { request: ExecuteScriptRequest;     data: ExecuteScriptData };
  fetchPage:         { request: FetchPageRequest;         data: FetchPageData };
  health:            { request: HealthRequest;            data: HealthData };
  records:           { request: RecordsRequest;           data: RecordsData };
  recordStates:      { request: RecordStatesRequest;      data: RecordStatesData };
  entityState:       { request: EntityStateRequest;       data: EntityStateData };
}

/** 编译期断言：服务表键集合必须与 SERVICE_NAMES 完全一致。 */
type ExactKeys<T, K extends string> =
  [Exclude<keyof T, K>, Exclude<K, keyof T>] extends [never, never] ? true : never;
const _schemasMatchNames: ExactKeys<ServiceSchemas, ServiceName> = true;
void _schemasMatchNames;

/** 按 name 判别的请求联合；name 一旦确定，request 类型随之锁定。 */
export type ServiceCall<S extends ServiceName = ServiceName> = {
  [K in S]: { name: K; request: ServiceSchemas[K]['request'] };
}[S];

/** 某个服务对应的唯一结果信封。 */
export type ServiceReply<S extends ServiceName> =
  ServiceResult<ServiceSchemas[S]['data']>;

// ─────────────────────────────────────────────────────────────────────
// 声明式字段规格与运行时校验（跨线约束单源）
// ─────────────────────────────────────────────────────────────────────

export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface FieldSpec {
  type: FieldType | readonly FieldType[];
  required?: boolean;
  enum?: readonly (string | number)[];
  default?: unknown;
  min?: number;
  max?: number;
}

export type ServiceFieldSpecs = Readonly<Record<string, FieldSpec>>;

const NUMBER_ID: FieldSpec = { type: 'number', required: true, min: 1 };
const OPTIONAL_TAB: FieldSpec = { type: 'number', min: 1 };
const SELECTOR: FieldSpec = { type: 'string' };
const RECORD_FILTER_SPECS: ServiceFieldSpecs = {
  tabId: OPTIONAL_TAB,
  since: { type: 'number', min: 0 },
  pattern: { type: 'string' },
};

/** 22 个服务入参的字段规格；默认值只在这里写一次。 */
export const SERVICE_FIELD_SPECS: Readonly<Record<ServiceName, ServiceFieldSpecs>> = Object.freeze({
  status: {},
  open: {
    url: { type: 'string', required: true },
    mode: { type: 'string', enum: ['tab', 'background', 'window', 'reuse'], default: 'tab' },
    active: { type: 'boolean', default: true },
    tabId: OPTIONAL_TAB,
    index: { type: 'number', min: 0 },
  },
  getTabIdByUrl: { url: { type: 'string', required: true } },
  getTabList: { url: { type: 'string' }, windowId: { type: 'number', min: 1 } },
  activateTab: { tabId: NUMBER_ID },
  closeTab: { tabId: NUMBER_ID },
  getDom: {
    tabId: NUMBER_ID,
    format: { type: 'string', enum: ['html', 'text'], default: 'html' },
    selector: SELECTOR,
    frameId: { type: 'number', min: 0, default: 0 },
  },
  getInteractives: { tabId: NUMBER_ID, selector: SELECTOR },
  waitTabs: { tabId: NUMBER_ID, selector: SELECTOR },
  waitNavigation: { tabId: NUMBER_ID, selector: SELECTOR },
  waitContent: { tabId: NUMBER_ID, selector: SELECTOR },
  scroll: {
    tabId: NUMBER_ID,
    direction: { type: 'string', enum: ['top', 'bottom', 'down', 'up'] },
    pixels: { type: 'number', min: 1, max: 100000 },
    selector: SELECTOR,
    behavior: { type: 'string', enum: ['auto', 'smooth'], default: 'auto' },
  },
  captureScreenshot: {
    tabId: NUMBER_ID,
    format: { type: 'string', enum: ['png', 'jpeg'], default: 'png' },
    quality: { type: 'number', min: 0, max: 100 },
  },
  clickElement: {
    tabId: NUMBER_ID,
    ref: { type: 'string' },
    selector: SELECTOR,
    index: { type: 'number', min: 0, default: 0 },
  },
  getPageMeta: { tabId: NUMBER_ID },
  getPageState: { tabId: NUMBER_ID },
  executeScript: {
    tabId: NUMBER_ID,
    code: { type: 'string', required: true },
    world: { type: 'string', enum: ['MAIN', 'ISOLATED'], default: 'MAIN' },
  },
  fetchPage: {
    tabId: NUMBER_ID,
    url: { type: 'string', required: true },
    method: { type: 'string' },
    headers: { type: 'object' },
    body: { type: ['string', 'object'] },
    credentials: { type: 'string', enum: ['omit', 'same-origin', 'include'] },
    world: { type: 'string', enum: ['MAIN', 'ISOLATED'], default: 'ISOLATED' },
  },
  health: {},
  records: {
    ...RECORD_FILTER_SPECS,
    limit: { type: 'number', min: 1, max: 10000, default: 100 },
    body: { type: 'boolean', default: true },
  },
  recordStates: { ...RECORD_FILTER_SPECS },
  entityState: { tabId: OPTIONAL_TAB },
});

function matchesType(value: unknown, expected: FieldType | readonly FieldType[]): boolean {
  const types = typeof expected === 'string' ? [expected] : expected;
  return types.some((type) => {
    switch (type) {
      case 'string':  return typeof value === 'string';
      case 'number':  return typeof value === 'number' && Number.isFinite(value);
      case 'boolean': return typeof value === 'boolean';
      case 'array':   return Array.isArray(value);
      case 'object':  return !!value && typeof value === 'object' && !Array.isArray(value);
    }
  });
}

/** 三端共用的唯一入站校验：验证字段、拒绝未知字段、应用默认值。 */
export function validateCall(input: unknown): ServiceCall {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new InvalidCallError('service call must be an object');
  }
  const raw = input as Record<string, unknown>;
  if (typeof raw.name !== 'string' || !(SERVICE_NAMES as readonly string[]).includes(raw.name)) {
    throw new InvalidCallError(`unknown service: ${String(raw.name)}`, {
      details: { name: raw.name },
    });
  }
  const name = raw.name as ServiceName;
  if (raw.request !== undefined && (typeof raw.request !== 'object' || raw.request === null || Array.isArray(raw.request))) {
    throw new InvalidCallError('request must be an object', { details: { name } });
  }
  const source = (raw.request ?? {}) as Record<string, unknown>;
  const specs = SERVICE_FIELD_SPECS[name];
  const normalized: Record<string, unknown> = {};

  for (const [field, spec] of Object.entries(specs)) {
    const value = source[field] ?? spec.default;
    if (value === undefined) {
      if (spec.required) {
        throw new InvalidCallError(`missing required field: ${field}`, { details: { name, field } });
      }
      continue;
    }
    if (!matchesType(value, spec.type)) {
      throw new InvalidCallError(`invalid type for field: ${field}`, { details: { name, field } });
    }
    if (spec.enum && !(spec.enum as readonly unknown[]).includes(value)) {
      throw new InvalidCallError(`invalid value for field: ${field}`, { details: { name, field } });
    }
    if (typeof value === 'number') {
      if (spec.min !== undefined && value < spec.min) {
        throw new InvalidCallError(`field below minimum: ${field}`, { details: { name, field } });
      }
      if (spec.max !== undefined && value > spec.max) {
        throw new InvalidCallError(`field above maximum: ${field}`, { details: { name, field } });
      }
    }
    normalized[field] = value;
  }

  for (const field of Object.keys(source)) {
    if (!(field in specs)) {
      throw new InvalidCallError(`unknown field: ${field}`, { details: { name, field } });
    }
  }

  return { name, request: normalized } as ServiceCall;
}
