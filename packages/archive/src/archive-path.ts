/**
 * 归档路径解析入口（Node 侧，使用 node:path，不触碰文件系统）。
 *
 * 纯路径段计算由 `archiveSegments` 完成；本模块只负责在给定 root 时
 * 拼出跨平台绝对路径，以及提取所在目录供调用方 mkdirSync。
 * 参数名 `root` 与 @pagetap/media 的 MediaOptions.root 对齐。
 */
import path from 'node:path';
import { archiveSegments } from './url-path.js';

/** 传入 root 时的配置形态。 */
export interface ArchivePathOptions {
  root: string;
  url: unknown;
  startedAt?: number;
}

/** 不传 root 时的返回：只有相对路径信息。 */
export interface ArchivePathRelative {
  /** 相对 root 的路径段数组（首段为日期目录，末段为文件名） */
  segments: string[];
  /** 用 '/' 连接的相对路径，不含 root */
  relativePath: string;
  /** 文件名（segments 最后一段） */
  fileName: string;
  absolutePath?: undefined;
  dir?: undefined;
}

/** 传入 root 时的返回：额外给出绝对路径与所在目录。 */
export interface ArchivePathResolved extends ArchivePathBase {
  /** 可直接传给 writeFileSync 的绝对路径 */
  absolutePath: string;
  /** absolutePath 所在目录，可直接传给 mkdirSync */
  dir: string;
}

interface ArchivePathBase {
  segments: string[];
  relativePath: string;
  fileName: string;
}

function isArchivePathOptions(value: unknown): value is ArchivePathOptions {
  return typeof value === 'object' && value !== null &&
    typeof (value as { root?: unknown }).root === 'string' &&
    'url' in value;
}

/** 传配置对象（含 root）时额外返回绝对路径与所在目录；必须排在 unknown 重载之前。 */
export function archivePath(options: ArchivePathOptions): ArchivePathResolved;
/** 仅传 URL 时返回相对路径信息；不传 startedAt 则取当前时间。 */
export function archivePath(url: unknown, startedAt?: number): ArchivePathRelative;
export function archivePath(
  urlOrOptions: unknown,
  startedAt?: number,
): ArchivePathRelative | ArchivePathResolved {
  const opts = isArchivePathOptions(urlOrOptions) ? urlOrOptions : null;
  const url = opts ? opts.url : urlOrOptions;
  const ts = opts ? opts.startedAt : startedAt;
  const segments = archiveSegments(url, ts);
  const fileName = segments[segments.length - 1]!;
  const base: ArchivePathBase = {
    segments,
    relativePath: segments.join('/'),
    fileName,
  };
  if (!opts) return base;

  const absolutePath = path.join(opts.root, ...segments);
  return { ...base, absolutePath, dir: path.dirname(absolutePath) };
}
