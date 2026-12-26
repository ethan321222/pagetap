/**
 * 显式动作服务 —— 截图、点击、页面元信息/状态、执行脚本、页面内 fetch。
 *
 * 与采集两条轨道：全部只收 tabId，不写 CaptureRecord、不进事件流。
 * 需要注入代码的动作区分 MAIN / ISOLATED 两个 world。
 */

import type { ServiceRequest } from './service.js';

// ─────────────────────────────────────────────────────────────────────
// 注入 world
// ─────────────────────────────────────────────────────────────────────

/** 注入动作使用的 world。MAIN 能看到页面 JS；ISOLATED 对严格 CSP 更安全。 */
export type ActionWorld = 'MAIN' | 'ISOLATED';

// ─────────────────────────────────────────────────────────────────────
// 截图
// ─────────────────────────────────────────────────────────────────────

export interface CaptureScreenshotRequest extends ServiceRequest {
  tabId: number;
  format?: 'png' | 'jpeg';
  quality?: number;
}

export interface CaptureScreenshotData {
  tabId?: number;
  windowId?: number;
  format?: 'png' | 'jpeg';
  /** 为了截图不得不先激活目标标签页时为 true。 */
  activated?: boolean;
  /** data:image/...;base64,... —— 体积大，谨慎处理。 */
  dataUrl?: string;
  chars?: number;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 点击元素
// ─────────────────────────────────────────────────────────────────────

export interface ClickElementRequest extends ServiceRequest {
  tabId: number;
  /** 最近一次 getInteractives 快照中的 ref，如 `@e3`。指定后优先于 selector。 */
  ref?: string;
  /** CSS selector。未提供 ref 时必填。 */
  selector?: string;
  /** selector 命中多个时点第几个。默认 0。 */
  index?: number;
}

export interface ClickElementData {
  tabId?: number;
  /** 点击由快照解析时实际使用的 ref。 */
  ref?: string;
  index?: number;
  matched?: number;
  tag?: string;
  id?: string;
  href?: string;
  text?: string;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 页面元信息
// ─────────────────────────────────────────────────────────────────────

export interface PageMeta {
  title: string;
  lang: string;
  charset: string;
  readyState: string;
  url: string;
  description: string;
  ogTitle: string;
  ogImage: string;
  canonical: string;
  viewport: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
    scrollWidth: number;
    scrollHeight: number;
    scrollY: number;
  };
}

export interface GetPageMetaRequest extends ServiceRequest {
  tabId: number;
}

export interface GetPageMetaData {
  tabId?: number;
  tab?: {
    id: number;
    windowId: number;
    active: boolean;
    status: string;
    title: string;
    faviconUrl: string;
  };
  document?: PageMeta;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 页面运行时状态
// ─────────────────────────────────────────────────────────────────────

/** 页面的运行时状态，只读且与站点无关。 */
export interface PageState {
  url: string;
  title: string;
  readyState: string;
  /** 'visible' | 'hidden' | 'prerender'（Page Visibility API）。 */
  visibilityState: string;
  hidden: boolean;
  hasFocus: boolean;
  /**
   * 标签页所在窗口是否是操作系统聚焦的窗口（chrome.windows）。
   * hasFocus 是文档级的，windowFocused 用来区分「活动窗口里的隐藏标签页」
   * 与「窗口本身未聚焦 / 最小化」。
   */
  windowFocused: boolean;
  scrollY: number;
  /** document.documentElement.scrollHeight */
  docHeight: number;
  /** window.innerHeight */
  viewportHeight: number;
  /** docHeight - viewportHeight，最小为 0 */
  maxScroll: number;
}

export interface GetPageStateRequest extends ServiceRequest {
  tabId: number;
}

export interface GetPageStateData {
  tabId?: number;
  state?: PageState;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 执行脚本
// ─────────────────────────────────────────────────────────────────────

export interface ExecuteScriptRequest extends ServiceRequest {
  tabId: number;
  /** JavaScript 源码；等待其结果。严格 CSP 页面可能拦截 eval。 */
  code: string;
  /** 默认 MAIN。不区分大小写；仅接受 MAIN / ISOLATED。 */
  world?: ActionWorld;
}

export interface ExecuteScriptData {
  tabId?: number;
  world?: ActionWorld;
  /** 字符串化的返回值（或对其 JSON.stringify 的结果）。 */
  value?: string;
  truncated?: boolean;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 页面上下文内的 fetch
// ─────────────────────────────────────────────────────────────────────

export interface FetchPageRequest extends ServiceRequest {
  tabId: number;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | Record<string, unknown>;
  credentials?: 'omit' | 'same-origin' | 'include';
  /** 默认 ISOLATED。不区分大小写；仅接受 MAIN / ISOLATED。 */
  world?: ActionWorld;
}

export interface FetchPageData {
  tabId?: number;
  world?: ActionWorld;
  /**
   * true = fetch 跑在 MAIN 里，会经过采集 hook；
   * false = ISOLATED，world 隔离导致页面 hook 看不见它。
   */
  recorded?: boolean;
  status?: number;
  statusText?: string;
  headers?: Record<string, string>;
  body?: string;
  chars?: number;
  truncated?: boolean;
  url?: string;
  elapsedMs?: number;
}
