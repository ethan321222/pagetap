/**
 * PageTap wire protocol —— 扩展、接收端与 CLI 共享的唯一契约真源。
 *
 * 消费方一律从包入口 import（`@pagetap/protocol`），不依赖子路径。
 * 四层职责互不重叠：
 *
 *   service.ts    服务层：ServiceSchemas / ServiceCall / ServiceResult / validateCall
 *   errors.ts     服务错误：ServiceError 类层级 / ERROR_NAMES / 序列化与反序列化
 *   transport.ts  传输层：统一 WsFrame 信封 / 连接常量 / 守卫
 *   capture.ts    事件流层：CaptureEvent / CaptureRecord / 采集规则
 *   config.ts     配置层：三端共享配置 schema 与通用默认值
 *   page.ts      页面级服务的 Request / Data
 *   tabs.ts      标签页服务的 Request / Data
 *   actions.ts   显式动作服务的 Request / Data
 *
 * 除错误类层级与字段校验外，全部为纯类型声明，零运行时依赖。
 */

export * from './errors.js';
export * from './service.js';
export * from './transport.js';
export * from './capture.js';
export * from './config.js';
export * from './page.js';
export * from './tabs.js';
export * from './actions.js';
