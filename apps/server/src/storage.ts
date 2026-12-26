/**
 * 落盘能力已下沉到 @pagetap/archive（CaptureStore 接口 + FileCaptureStore 默认实现），
 * 本文件保留原导出路径作为兼容层：测试脚本与外部引用不受拆分影响。
 */
export { FileCaptureStore } from '@pagetap/archive';
export type { CaptureStore, AppendOutcome, StoreCounts } from '@pagetap/archive';

// 对外保留原导出名，测试脚本 / 外部引用不受拆分影响。
export { dayName, safeHost } from '@pagetap/core';
export { urlDirSegments, captureFileName, IGNORED_REQUEST_HEADERS, IGNORED_RESPONSE_HEADERS } from '@pagetap/archive';
export type { CaptureRecord } from '@pagetap/protocol';
