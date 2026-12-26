/** @pagetap/media 统一出口：URL → 媒体文件落地 + 目录回调。 */
export { mediaPath, mediaSegments, MediaPathError } from '@pagetap/archive';
export type {
  MediaPathOptions, MediaPathBase, MediaPathRelative, MediaPathResolved, MediaPathErrorCode,
} from '@pagetap/archive';
export { downloadImages } from './download.js';
export { MediaQueue } from './queue.js';
export type {
  MediaRecord, MediaCatalog, MediaLogger, MediaOptions, DownloadStats,
} from './types.js';
