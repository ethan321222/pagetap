/**
 * PageTap 跨 realm 全局对象的环境类型声明。
 *
 * 运行时源文件保持纯 JS 语法（TS 是超集），类型信息全部集中在本文件，
 * 而不写内联标注。
 *
 * 共享的数据形状（CaptureRule、RuleDecision、各服务 Request/Data、
 * ServiceError 类层级）从 `@pagetap/protocol` 再导出，扩展与接收端
 * 共用同一份契约源。
 */

export type {
  HeaderBag,
  CaptureRule,
  RuleVerdict,
  RuleDecision,
  RuleContext,
  CaptureAction,
  CaptureRecord,
  CaptureEvent,
  PageTapConfig,
  ReceiverConfig,
  ServiceRequest,
  ServiceResult,
  ServiceName,
  ServiceCall,
  ServiceSchemas,
  ServiceError,
  ServiceErrorWire,
  ErrorName,
  OpenMode,
  OpenPageRequest,
  OpenPageData,
  DomFormat,
  GetDomRequest,
  GetDomData,
  InteractiveElement,
  GetInteractivesRequest,
  GetInteractivesData,
  GetTabIdByUrlRequest,
  GetTabIdByUrlData,
  TabListItem,
  GetTabListRequest,
  GetTabListData,
  ActivateTabRequest,
  ActivateTabData,
  CloseTabRequest,
  CloseTabData,
  WaitLoadVia,
  WaitLoadRequest,
  WaitLoadData,
  ScrollDirection,
  ScrollPageRequest,
  ScrollPageData,
  ActionWorld,
  CaptureScreenshotRequest,
  CaptureScreenshotData,
  ClickElementRequest,
  ClickElementData,
  GetPageMetaRequest,
  GetPageMetaData,
  PageMeta,
  PageState,
  GetPageStateRequest,
  GetPageStateData,
  ExecuteScriptRequest,
  ExecuteScriptData,
  FetchPageRequest,
  FetchPageData,
} from '@pagetap/protocol';
import type {
  HeaderBag, CaptureRule, RuleVerdict, RuleDecision,
  PageTapConfig, ServiceResult, ServiceError, ServiceErrorWire, ErrorName,
  ServiceErrorConstructor, ServiceName,
  OpenMode, OpenPageRequest, OpenPageData,
  GetDomRequest, GetDomData, GetInteractivesRequest, GetInteractivesData,
  GetTabIdByUrlRequest, GetTabIdByUrlData,
  GetTabListRequest, GetTabListData,
  ActivateTabRequest, ActivateTabData, CloseTabRequest, CloseTabData,
  WaitLoadRequest, WaitLoadData,
  ScrollPageRequest, ScrollPageData,
  ActionWorld, CaptureScreenshotRequest, CaptureScreenshotData,
  ClickElementRequest, ClickElementData, GetPageMetaRequest, GetPageMetaData,
  GetPageStateRequest, GetPageStateData,
  ExecuteScriptRequest, ExecuteScriptData, FetchPageRequest, FetchPageData,
} from '@pagetap/protocol';

/**
 * 在各 realm 间传递的捕获 record。刻意松散：hook 在运行时会挂很多
 * 可选字段，而本代码库的要点就是异常隔离的动态行为。
 */
export interface PageTapRecord {
  [key: string]: any;
}

export interface PageTapProtocol {
  /** 线协议版本（PROTOCOL_VERSION）。 */
  VERSION: string;
  /** 扩展内部 postMessage 的标记。 */
  TAG: string;
  /** 扩展内部消息总线；与线协议 WsFrame 是两层。 */
  MSG_RECORDS: string;
  MSG_PUSH: string;
  MSG_STATUS: string;
  MSG_COMMAND: string;
  MSG_RPC: string;
  OFFSCREEN_URL: string;
  DEFAULTS: Readonly<PageTapConfig>;
  DEFAULT_RULES: readonly CaptureRule[];
  MAIN_CONFIG_KEYS: readonly string[];
  BODY_HARD_CAP: number;
  /** 服务与错误契约单源透出，供所有 importScripts realm 共享同一 Error 类层级。 */
  SERVICE_NAMES: readonly ServiceName[];
  ERROR_NAMES: readonly ErrorName[];
  ERRORS: Readonly<Record<ErrorName, ServiceErrorConstructor>>;
  ServiceError: typeof ServiceError;
  serializeError(err: unknown): ServiceErrorWire;
  deserializeError(wire: ServiceErrorWire): ServiceError;
  ok<T>(data: T): ServiceResult<T>;
  fail(err: unknown): ServiceResult<never>;
  unwrap<T>(raw: unknown): T;
  VERDICT: Readonly<{ MATCH: 'match'; NOMATCH: 'nomatch'; UNKNOWN: 'unknown' }>;
  logger(realm: string, enabled: () => boolean): (...args: unknown[]) => void;
  shortUrl(u: unknown, max?: number): string;
  uid(): string;
  checkStoragePermission(realm: string, cb?: (r: { ok: boolean; detail: string }) => void): void;
  // 唯一的规则引擎
  lowerHeaders(bag: unknown): HeaderBag;
  valueMatches(actual: unknown, expected: string | string[]): boolean;
  evalHeaders(want: HeaderBag | undefined, actualBag: unknown): RuleVerdict;
  evalCondition(spec: CaptureRule['match'] | undefined, ctx: Record<string, unknown>): RuleVerdict;
  decide(rules: CaptureRule[] | undefined, ctx: Record<string, unknown>): RuleDecision;
}

export interface PageTapBridge {
  enqueue(payload: unknown): void;
  flush(): void;
  P: PageTapProtocol;
}

/** 由 service worker 承载的 open-page 能力（不是采集规则）。 */
export interface PageTapOpenPage {
  MODES: Readonly<Record<Uppercase<OpenMode>, OpenMode>>;
  normalizeUrl(raw: unknown): string;
  modeOf(raw: unknown): OpenMode;
  openPage(req: OpenPageRequest | Record<string, unknown>): Promise<OpenPageData>;
}

/** 由 service worker 承载的 get-dom 能力（只读）。 */
export interface PageTapGetDom {
  RETRIES: number;
  isUninjectable(url: unknown): boolean;
  resolveTab(req: GetDomRequest | Record<string, unknown>): Promise<any>;
  getDom(req: GetDomRequest | Record<string, unknown>): Promise<GetDomData>;
}

/** 语义化可交互元素快照，由 service worker 承载。 */
export interface PageTapGetInteractives {
  RETRIES: number;
  MAX_ELEMENTS: number;
  MAX_TEXT_CHARS: number;
  isUninjectable(url: unknown): boolean;
  resolveTab(req: GetInteractivesRequest | Record<string, unknown>): Promise<any>;
  getInteractives(req: GetInteractivesRequest | Record<string, unknown>): Promise<GetInteractivesData>;
}

/** URL -> tabId。基于 URL 的调用方唯一解析入口。 */
export interface PageTapTabLookup {
  getTabIdByUrl(req: GetTabIdByUrlRequest | Record<string, unknown>): Promise<GetTabIdByUrlData>;
}

/** 标签工具。getTabList 是发现类能力、不收 tabId；另外两个都收。 */
export interface PageTapTabList {
  listTabs(req?: GetTabListRequest | Record<string, unknown>): Promise<GetTabListData>;
}
export interface PageTapActivateTab {
  activateTab(req: ActivateTabRequest | Record<string, unknown>): Promise<ActivateTabData>;
}
export interface PageTapCloseTab {
  closeTab(req: CloseTabRequest | Record<string, unknown>): Promise<CloseTabData>;
}

/** 三个互相独立的等待能力，各自信号源不同。 */
export interface PageTapWaitTabs {
  waitByTabs(req: WaitLoadRequest | Record<string, unknown>): Promise<WaitLoadData>;
}
export interface PageTapWaitNavigation {
  waitByNavigation(req: WaitLoadRequest | Record<string, unknown>): Promise<WaitLoadData>;
}
export interface PageTapWaitContent {
  waitByContent(req: WaitLoadRequest | Record<string, unknown>): Promise<WaitLoadData>;
}

/** 滚动页面动作，由 service worker 承载（只收 tabId）。 */
export interface PageTapScrollPage {
  scrollPage(req: ScrollPageRequest | Record<string, unknown>): Promise<ScrollPageData>;
}

/** 动作家族：由 action-common.js 装进 SW 的公共 plumbing。 */
export interface PageTapActionCommon {
  MSG_COMMAND: string;
  RETRIES: number;
  RETRY_MS: number;
  errText(err: unknown): string;
  tabIdOf(req: unknown): number;
  getPageTab(tabId: number): Promise<any>;
  sendToTab(tabId: number, cmd: string, request?: unknown): Promise<any>;
  inject(tabId: number, func: Function, args: unknown[], world?: ActionWorld): Promise<any>;
}

/** 五个显式动作，各自由独立的 SW 模块承载。 */
export interface PageTapCaptureScreenshot {
  capture(req: CaptureScreenshotRequest | Record<string, unknown>): Promise<CaptureScreenshotData>;
}
export interface PageTapClickElement {
  click(req: ClickElementRequest | Record<string, unknown>): Promise<ClickElementData>;
}
export interface PageTapGetPageMeta {
  get(req: GetPageMetaRequest | Record<string, unknown>): Promise<GetPageMetaData>;
}
export interface PageTapGetPageState {
  get(req: GetPageStateRequest | Record<string, unknown>): Promise<GetPageStateData>;
}
export interface PageTapExecuteScript {
  MAX_RESULT_CHARS: number;
  execute(req: ExecuteScriptRequest | Record<string, unknown>): Promise<ExecuteScriptData>;
}
export interface PageTapFetchPage {
  TIMEOUT_MS: number;
  MAX_BODY_CHARS: number;
  fetchPage(req: FetchPageRequest | Record<string, unknown>): Promise<FetchPageData>;
}

declare global {
  // protocol.ts 把它装进每个 realm（MAIN、ISOLATED、SW、offscreen）。
  var PAGETAP: PageTapProtocol;
  // content-bridge.ts 暴露的 record 入口，dom-scanner.ts 使用。
  var PAGETAP_BRIDGE: PageTapBridge | undefined;
  // 以下能力只装在 service worker 里。
  var PAGETAP_OPEN_PAGE: PageTapOpenPage;
  var PAGETAP_GET_DOM: PageTapGetDom;
  var PAGETAP_GET_INTERACTIVES: PageTapGetInteractives;
  var PAGETAP_TAB_LOOKUP: PageTapTabLookup;
  var PAGETAP_TAB_LIST: PageTapTabList;
  var PAGETAP_ACTIVATE_TAB: PageTapActivateTab;
  var PAGETAP_CLOSE_TAB: PageTapCloseTab;
  var PAGETAP_WAIT_TABS: PageTapWaitTabs;
  var PAGETAP_WAIT_NAV: PageTapWaitNavigation;
  var PAGETAP_WAIT_CONTENT: PageTapWaitContent;
  var PAGETAP_SCROLL_PAGE: PageTapScrollPage;
  var PAGETAP_ACTION_COMMON: PageTapActionCommon;
  var PAGETAP_CAPTURE_SCREENSHOT: PageTapCaptureScreenshot;
  var PAGETAP_CLICK_ELEMENT: PageTapClickElement;
  var PAGETAP_GET_PAGE_META: PageTapGetPageMeta;
  var PAGETAP_GET_PAGE_STATE: PageTapGetPageState;
  var PAGETAP_EXECUTE_SCRIPT: PageTapExecuteScript;
  var PAGETAP_FETCH_PAGE: PageTapFetchPage;
  // 由 interactives-runner.ts（ISOLATED realm）发布，clickElement 据此把
  // 快照 ref 解析回活的 DOM 元素。每次快照都重建。
  var PAGETAP_INTERACTIVE_REFS: Map<string, Element> | undefined;
  // 一次性安装守卫；经 defineProperty / 直接赋值写入。
  var __pagetap_main_installed__: boolean | undefined;
  var __pagetap_bridge_installed__: boolean | undefined;

  interface Window {
    PAGETAP: PageTapProtocol;
    PAGETAP_BRIDGE?: PageTapBridge;
    PAGETAP_OPEN_PAGE?: PageTapOpenPage;
    PAGETAP_GET_DOM?: PageTapGetDom;
    PAGETAP_GET_INTERACTIVES?: PageTapGetInteractives;
    PAGETAP_TAB_LOOKUP?: PageTapTabLookup;
    PAGETAP_TAB_LIST?: PageTapTabList;
    PAGETAP_ACTIVATE_TAB?: PageTapActivateTab;
    PAGETAP_CLOSE_TAB?: PageTapCloseTab;
    PAGETAP_WAIT_TABS?: PageTapWaitTabs;
    PAGETAP_WAIT_NAV?: PageTapWaitNavigation;
    PAGETAP_WAIT_CONTENT?: PageTapWaitContent;
    PAGETAP_SCROLL_PAGE?: PageTapScrollPage;
    PAGETAP_ACTION_COMMON?: PageTapActionCommon;
    PAGETAP_CAPTURE_SCREENSHOT?: PageTapCaptureScreenshot;
    PAGETAP_CLICK_ELEMENT?: PageTapClickElement;
    PAGETAP_GET_PAGE_META?: PageTapGetPageMeta;
    PAGETAP_GET_PAGE_STATE?: PageTapGetPageState;
    PAGETAP_EXECUTE_SCRIPT?: PageTapExecuteScript;
    PAGETAP_FETCH_PAGE?: PageTapFetchPage;
  }

  // service-worker.ts 使用的 SW 全局函数（lib.dom 里没有）。
  function importScripts(...urls: string[]): void;
}
