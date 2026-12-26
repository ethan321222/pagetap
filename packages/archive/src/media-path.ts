/**
 * 媒体路径解析入口（Node 侧，使用 node:path，不触碰文件系统）。
 *
 * 纯路径段计算由 `mediaSegments` 完成；本模块只负责在给定 root 时
 * 拼出跨平台绝对路径、所在目录，以及从末段提取扩展名。
 *
 * 布局：<root>/<host>/<dir-seg-1>/.../<last-seg>（query/hash 丢弃，无日期目录）。
 */
import path from 'node:path';
import { MAX_ABS_PATH, MediaPathError, mediaSegments } from './url-path.js';

/** 传入 root 时的配置形态。 */
export interface MediaPathOptions {
  root: string;
  url: unknown;
}

export interface MediaPathBase {
  /** 相对 root 的路径段数组（首段为 host，末段为文件名） */
  segments: string[];
  /** 用 '/' 连接的相对路径，不含 root；可作账本的 local_path */
  relativePath: string;
  /** 文件名（segments 最后一段） */
  fileName: string;
  /** 末段扩展名（小写、不含点）；无扩展名时为 ''，由调用方按 Content-Type 嗅探 */
  ext: string;
}

/** 仅传 URL 时的返回：只有相对路径信息。 */
export interface MediaPathRelative extends MediaPathBase {
  absolutePath?: undefined;
  dir?: undefined;
}

/** 传入 root 时的返回：额外给出绝对路径与所在目录。 */
export interface MediaPathResolved extends MediaPathBase {
  /** 可直接传给 writeFileSync 的绝对路径 */
  absolutePath: string;
  /** absolutePath 所在目录，可直接传给 mkdirSync */
  dir: string;
}

function isMediaPathOptions(value: unknown): value is MediaPathOptions {
  return typeof value === 'object' && value !== null &&
    typeof (value as { root?: unknown }).root === 'string' &&
    'url' in value;
}

/** 末段扩展名：仅接受 1-8 位字母数字，否则视为无扩展名。 */
function mediaExtension(fileName: string): string {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(fileName);
  return m?.[1]?.toLowerCase() ?? '';
}

/** 传配置对象（含 root）时额外返回绝对路径与所在目录；必须排在 unknown 重载之前。 */
export function mediaPath(options: MediaPathOptions): MediaPathResolved;
/** 仅传 URL 时返回相对路径信息；非法 URL 抛 MediaPathError。 */
export function mediaPath(url: unknown): MediaPathRelative;
export function mediaPath(urlOrOptions: unknown): MediaPathRelative | MediaPathResolved {
  const opts = isMediaPathOptions(urlOrOptions) ? urlOrOptions : null;
  if (opts && !opts.root) {
    throw new MediaPathError('BAD_URL', 'root 未配置');
  }

  const url = opts ? opts.url : urlOrOptions;
  const segments = mediaSegments(url);
  const fileName = segments[segments.length - 1]!;
  const base: MediaPathBase = {
    segments,
    relativePath: segments.join('/'),
    fileName,
    ext: mediaExtension(fileName),
  };
  if (!opts) return base;

  // 规整 root：绝对路径、去结尾分隔符；不要求目录已存在（由调用方 mkdirSync）。
  const root = path.resolve(opts.root).replace(/[\\/]+$/, '');
  const absolutePath = path.join(root, ...segments);
  if (absolutePath.length > MAX_ABS_PATH) {
    throw new MediaPathError(
      'PATH_TOO_LONG',
      `绝对路径超 ${MAX_ABS_PATH} 字符（检查 root 是否过深）: ${absolutePath}`,
    );
  }
  return { ...base, absolutePath, dir: path.dirname(absolutePath) };
}
