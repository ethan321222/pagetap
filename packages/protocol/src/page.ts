/**
 * 页面级服务 —— 打开、读 DOM、语义观察、等待加载、滚动。
 *
 * 本文件只声明各服务的业务入参（*Request）与成功数据（*Data）。
 * 统一信封（ok / error / data）由 service.ts 提供，领域文件不重复定义。
 * 这些服务都以 tabId 寻址（手里只有 URL 的调用方先查 tabs.ts 的
 * getTabIdByUrl），只读或只动滚动位置，均不进入采集管线。
 */

import type { ServiceRequest } from './service.js';

// ─────────────────────────────────────────────────────────────────────
// 打开页面
// ─────────────────────────────────────────────────────────────────────

/** URL 的打开方式。 */
export type OpenMode = 'tab' | 'background' | 'window' | 'reuse';

/** 扩展 `open` 服务接受的请求。只允许 http(s)。 */
export interface OpenPageRequest extends ServiceRequest {
  url: string;
  mode?: OpenMode;
  /** false 则新标签页/窗口留在后台。默认 true。 */
  active?: boolean;
  /** 导航指定标签页而非活动标签页（仅 `reuse` 模式使用）。 */
  tabId?: number;
  /** 新标签页的插入位置；其他模式忽略。 */
  index?: number;
}

export interface OpenPageData {
  /** 规范化后的 href。 */
  url: string;
  /** 实际使用的模式。 */
  mode: OpenMode;
  tabId?: number;
  windowId?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 读取 DOM
// ─────────────────────────────────────────────────────────────────────

/** DOM 快照的渲染形式。 */
export type DomFormat = 'html' | 'text';

/**
 * 读取页面 DOM。只收 tabId —— 手里只有 URL 的调用方必须先用
 * getTabIdByUrl 解析，不做活动标签页兜底。
 */
export interface GetDomRequest extends ServiceRequest {
  /** 必填。精确的 tab id，这是定位页面的唯一方式。 */
  tabId: number;
  /** 默认 `html`（document.documentElement.outerHTML）。 */
  format?: DomFormat;
  /** CSS selector；指定时只读取该元素。 */
  selector?: string;
  /** 读取哪个 frame；默认 0（主文档）。 */
  frameId?: number;
}

/** 只读 DOM 快照。绝不进入采集 / WebSocket 管线。 */
export interface GetDomData {
  tabId?: number;
  url?: string;
  frameId?: number;
  title?: string;
  content?: string;
  chars?: number;
  truncated?: boolean;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 语义观察 —— getInteractives
// ─────────────────────────────────────────────────────────────────────

/**
 * 读取页面可交互元素的紧凑语义视图。只读：不改 DOM、不派发合成事件、
 * 不产生网络请求、不写采集记录。只收 tabId，只处理主 frame。
 */
export interface GetInteractivesRequest extends ServiceRequest {
  /** 必填。精确的 tab id，这是定位页面的唯一方式。 */
  tabId: number;
  /** 可选 CSS selector，把扫描限定到一个子树。 */
  selector?: string;
}

/** 语义快照中的一个可交互元素。不暴露 selector。 */
export interface InteractiveElement {
  /** 只在本次快照内有效的短句柄，如 `@e3`。 */
  ref: string;
  /** ARIA role，或合理的推断 role（`button`、`textbox`、`link` …）。 */
  role: string;
  /** aria-label > labelledby > placeholder > title > 去空白文本。 */
  name: string;
  /** 小写标签名。 */
  tag: string;
  /** 适用时的 input type。 */
  type?: string;
  /** 元素被 disabled / aria-disabled 时为 true。 */
  disabled: boolean;
  /** checkbox / radio / switch 的选中状态。 */
  checked?: boolean;
  /** 节点有非空布局盒时为 true。 */
  visible: boolean;
  /** 恒为 0 —— 只处理主 frame。 */
  frameId: number;
}

/** 一份语义快照；ref 每次调用重建，页面一变即失效。 */
export interface GetInteractivesData {
  tabId?: number;
  url?: string;
  title?: string;
  frameId?: number;
  elements: InteractiveElement[];
  /** 面向模型的逐行渲染（如 `- button "登录" [ref=@e3]`）。 */
  text?: string;
  /** 返回的可交互元素数量。 */
  count?: number;
  /** 候选数或字符数触到上限时为 true。 */
  truncated?: boolean;
  elapsedMs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 等待页面加载（waitTabs / waitNavigation / waitContent 共用）
// ─────────────────────────────────────────────────────────────────────

/** 实际应答了等待的信号来源。 */
export type WaitLoadVia = 'tabs' | 'webNavigation' | 'content';

/**
 * 等待页面加载完成。`selector` 可选：指定后还会等该元素出现
 * （SPA 数据渲染的真实信号），上限固定 15s。
 */
export interface WaitLoadRequest extends ServiceRequest {
  tabId: number;
  selector?: string;
}

export interface WaitLoadData {
  /** 三种等待方法各自的信号来源。 */
  via: WaitLoadVia;
  tabId?: number;
  url?: string;
  status?: string;
  selector?: string;
  selectorMatched?: boolean;
  selectorSkipped?: boolean;
  elapsedMs?: number;
  timedOut?: boolean;
}

// ─────────────────────────────────────────────────────────────────────
// 滚动页面
// ─────────────────────────────────────────────────────────────────────

/** 滚动方向。请求中的 `selector` 优先于本字段。 */
export type ScrollDirection = 'top' | 'bottom' | 'down' | 'up';

/** 移动页面主 frame 的滚动位置。不改 DOM、不派发合成事件、不写采集记录。 */
export interface ScrollPageRequest extends ServiceRequest {
  tabId: number;
  direction?: ScrollDirection;
  /** `down` / `up` 的步长（像素）；默认 600，上限 100000。 */
  pixels?: number;
  /** 把该元素滚入视口，指定后忽略 direction。 */
  selector?: string;
  /** 默认 `auto`；`smooth` 是异步的。 */
  behavior?: 'auto' | 'smooth';
}

export interface ScrollPageData {
  tabId?: number;
  direction?: ScrollDirection;
  selector?: string;
  behavior?: 'auto' | 'smooth';
  pixels?: number;
  before?: number;
  scrollY?: number;
  maxScroll?: number;
  viewportHeight?: number;
  docHeight?: number;
  elapsedMs?: number;
}
