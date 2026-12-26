/**
 * 标签页服务 —— 纯 chrome.tabs API 的发现与管理。
 *
 * getTabIdByUrl / getTabList 是发现服务（不收 tabId），
 * 是「单一寻址：其余服务只收 tabId」约定的唯一入口；
 * activateTab / closeTab 收 tabId。
 */

import type { ServiceRequest } from './service.js';

// ─────────────────────────────────────────────────────────────────────
// URL → tabId 查找
// ─────────────────────────────────────────────────────────────────────

/** 把 URL 子串解析为第一个匹配的 tabId。 */
export interface GetTabIdByUrlRequest extends ServiceRequest {
  /** 不区分大小写的 URL 子串。 */
  url: string;
}

export interface GetTabIdByUrlData {
  tabId?: number;
  /** 命中标签页的完整 URL。 */
  url?: string;
  /** 大于 1 表示多个标签页命中，取了第一个。 */
  matchedTabs?: number;
}

// ─────────────────────────────────────────────────────────────────────
// 标签页枚举
// ─────────────────────────────────────────────────────────────────────

/** 一个标签页的稳定元数据；绝不包含页面内容。 */
export interface TabListItem {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
  windowId: number;
  /** chrome.tabs 上报的 'loading' | 'complete'。 */
  status: string;
}

/** 枚举标签页。两个过滤条件均可选，同时给时取 AND。 */
export interface GetTabListRequest extends ServiceRequest {
  /** 不区分大小写的 URL 子串。 */
  url?: string;
  /** 限定某个窗口。 */
  windowId?: number;
}

export interface GetTabListData {
  tabs: TabListItem[];
  count: number;
}

// ─────────────────────────────────────────────────────────────────────
// 激活 / 关闭
// ─────────────────────────────────────────────────────────────────────

/** 激活已有标签页并聚焦其窗口。 */
export interface ActivateTabRequest extends ServiceRequest {
  tabId: number;
}

export interface ActivateTabData {
  tabId?: number;
  windowId?: number;
  url?: string;
  activated?: boolean;
  focused?: boolean;
  /** 非致命提示：激活成功但窗口聚焦失败。 */
  focusError?: string;
}

/** 关闭已有标签页。内部页（chrome:// 等）会被拒绝。 */
export interface CloseTabRequest extends ServiceRequest {
  tabId: number;
}

export interface CloseTabData {
  tabId?: number;
  url?: string;
  closed?: boolean;
}
