/**
 * 命令注册表 —— 纯数据：把日常命令名映射到一个 ServiceName。
 *
 * 这里不写解析、不写请求、不写展示逻辑。新增别名只是加一条记录；
 * 字段与校验永远来自 @pagetap/protocol 的 SERVICE_FIELD_SPECS。
 * 不想加别名也可以直接用 `pt call <service> ...`。
 */

import type { ServiceName } from '@pagetap/protocol';

export type CommandGroup = 'general' | 'page' | 'tabs' | 'actions' | 'capture' | 'receiver' | 'diagnose';

export const GROUP_ORDER: readonly CommandGroup[] = [
  'general', 'page', 'tabs', 'actions', 'capture', 'receiver', 'diagnose',
];

export const GROUP_TITLES: Readonly<Record<CommandGroup, string>> = {
  general: '通用',
  page: '页面读取（只读）',
  tabs: '标签页',
  actions: '页面动作与等待',
  capture: '采集与实体状态',
  receiver: '接收端',
  diagnose: '状态与诊断',
};

/** 位置参数 → 请求字段的绑定。 */
export interface PositionalSpec {
  /** 帮助与 usage 里的占位名，如 `selector`。 */
  arg: string;
  /** 目标请求字段名（必须是该服务 FieldSpec 里的键）。 */
  field: string;
  required?: boolean;
}

export interface CliCommandSpec {
  /** CLI 命令名。 */
  name: string;
  /** 目标服务。 */
  service: ServiceName;
  group: CommandGroup;
  summary: string;
  /** 位置参数绑定（按顺序映射到 args[0..]）。 */
  positional?: readonly PositionalSpec[];
  /** 命令自带的默认请求字段；用户显式 flag 可覆盖。 */
  defaults?: Readonly<Record<string, unknown>>;
  /** --pretty 表格列顺序（对象数组数据）。 */
  columns?: readonly string[];
}

/** 非别名命令（通用调用 / 组合诊断）：有专属处理逻辑，只在这里登记元数据用于帮助。 */
export interface SpecialCommandSpec {
  name: string;
  /** cac 注册用的原始命令名（只含 cac 能解析的位置参数占位符）。 */
  rawName: string;
  group: CommandGroup;
  summary: string;
}

/**
 * 缺省 tabId 允许回退到「当前活动标签页」的服务。
 * 只放只读服务：写操作/导航类必须显式 --tab，避免误伤活动页面。
 */
export const AUTO_TAB_SERVICES: ReadonlySet<ServiceName> = new Set<ServiceName>([
  'getDom', 'getInteractives', 'getPageMeta', 'getPageState',
]);

const SELECTOR: PositionalSpec = { arg: 'selector', field: 'selector' };

export const REGISTRY: readonly CliCommandSpec[] = Object.freeze([
  // ── 页面读取 ───────────────────────────────────────────────────
  {
    name: 'dom',
    service: 'getDom',
    group: 'page',
    summary: '读取页面 HTML（--format text 读纯文本，--selector 限定元素）',
    positional: [SELECTOR],
  },
  {
    name: 'read',
    service: 'getDom',
    group: 'page',
    summary: '读取页面或元素的纯文本',
    positional: [SELECTOR],
    defaults: { format: 'text' },
  },
  {
    name: 'snapshot',
    service: 'getInteractives',
    group: 'page',
    summary: '可交互元素的语义快照（ref / role / name）',
    positional: [SELECTOR],
    columns: ['ref', 'role', 'name', 'tag', 'visible', 'disabled'],
  },
  {
    name: 'meta',
    service: 'getPageMeta',
    group: 'page',
    summary: '标签页与文档元信息',
  },
  {
    name: 'state',
    service: 'getPageState',
    group: 'page',
    summary: '页面状态快照（滚动、加载、可见性等）',
  },

  // ── 标签页 ─────────────────────────────────────────────────────
  {
    name: 'tabs',
    service: 'getTabList',
    group: 'tabs',
    summary: '列出标签页（--url / --windowId 过滤）',
    columns: ['tabId', 'active', 'status', 'title', 'url', 'windowId'],
  },
  {
    name: 'tab-id',
    service: 'getTabIdByUrl',
    group: 'tabs',
    summary: '按 URL 子串查找 tabId',
    positional: [{ arg: 'url', field: 'url', required: true }],
  },
  {
    name: 'open',
    service: 'open',
    group: 'tabs',
    summary: '打开 http(s) 页面（--mode tab|background|window|reuse）',
    positional: [{ arg: 'url', field: 'url', required: true }],
  },
  {
    name: 'activate',
    service: 'activateTab',
    group: 'tabs',
    summary: '激活标签页并聚焦窗口',
    positional: [{ arg: 'tabId', field: 'tabId' }],
  },
  {
    name: 'close',
    service: 'closeTab',
    group: 'tabs',
    summary: '关闭标签页',
    positional: [{ arg: 'tabId', field: 'tabId' }],
  },

  // ── 动作与等待 ─────────────────────────────────────────────────
  {
    name: 'wait-tabs',
    service: 'waitTabs',
    group: 'actions',
    summary: '等待标签页加载完成（可选等待元素出现）',
    positional: [SELECTOR],
  },
  {
    name: 'wait-nav',
    service: 'waitNavigation',
    group: 'actions',
    summary: '等待导航与页面加载完成',
    positional: [SELECTOR],
  },
  {
    name: 'wait-content',
    service: 'waitContent',
    group: 'actions',
    summary: '等待内容/元素出现',
    positional: [SELECTOR],
  },
  {
    name: 'scroll',
    service: 'scroll',
    group: 'actions',
    summary: '滚动页面（top|bottom|down|up 或 --selector 滚入视口）',
    positional: [{ arg: 'direction', field: 'direction' }],
  },
  {
    name: 'shot',
    service: 'captureScreenshot',
    group: 'actions',
    summary: '截取标签页截图（返回 dataUrl）',
  },
  {
    name: 'click',
    service: 'clickElement',
    group: 'actions',
    summary: '点击元素（选择器位置参数或 --ref @e3）',
    positional: [{ arg: 'selector', field: 'selector' }],
  },
  {
    name: 'eval',
    service: 'executeScript',
    group: 'actions',
    summary: '在页面上下文执行 JS 并取回结果',
    positional: [{ arg: 'code', field: 'code', required: true }],
  },
  {
    name: 'fetch',
    service: 'fetchPage',
    group: 'actions',
    summary: '在页面上下文发起 fetch（--headers JSON、--body）',
    positional: [{ arg: 'url', field: 'url', required: true }],
  },

  // ── 采集与实体状态 ─────────────────────────────────────────────
  {
    name: 'records',
    service: 'records',
    group: 'capture',
    summary: '查询采集环最近记录（--pattern / --tab / --limit / --no-body）',
    columns: ['startedAt', 'method', 'status', 'tabId', 'decision', 'url', 'bodySize'],
  },
  {
    name: 'record-states',
    service: 'recordStates',
    group: 'capture',
    summary: '采集记录的聚合统计',
  },
  {
    name: 'entity-state',
    service: 'entityState',
    group: 'capture',
    summary: '读取 / 重置实体计数（需接收端启用实体计数）',
  },

  // ── 接收端 ─────────────────────────────────────────────────────
  {
    name: 'health',
    service: 'health',
    group: 'receiver',
    summary: '接收端探活（版本、已连接扩展数）',
  },
]);

export const REGISTRY_BY_NAME: ReadonlyMap<string, CliCommandSpec> = new Map(
  REGISTRY.map((spec) => [spec.name, spec]),
);

export const SPECIAL_COMMANDS: readonly SpecialCommandSpec[] = Object.freeze([
  {
    name: 'call',
    rawName: 'call <service>',
    group: 'general',
    summary: '调用任意服务；字段由协议规格校验（pt call <service> --help 看字段）',
  },
  {
    name: 'status',
    rawName: 'status',
    group: 'diagnose',
    summary: '接收端 + 扩展状态总览',
  },
  {
    name: 'doctor',
    rawName: 'doctor',
    group: 'diagnose',
    summary: '诊断接收端可达性、协议版本、扩展连接（健康退出码 0，否则 1）',
  },
]);

export const SPECIAL_BY_NAME: ReadonlyMap<string, SpecialCommandSpec> = new Map(
  SPECIAL_COMMANDS.map((spec) => [spec.name, spec]),
);

/** 别名命令的 cac 原始命令名：`read [selector]`。 */
export function rawNameOf(spec: CliCommandSpec): string {
  const parts = spec.positional ?? [];
  return [spec.name, ...parts.map((p) => (p.required ? `<${p.arg}>` : `[${p.arg}]`))].join(' ');
}

/** CLI 认得的全部命令名（别名 + 通用 + 帮助），用于未知命令时的拼写建议。 */
export const CLI_COMMAND_NAMES: readonly string[] = Object.freeze([
  ...REGISTRY.map((spec) => spec.name),
  ...SPECIAL_COMMANDS.map((spec) => spec.name),
  'help',
]);
