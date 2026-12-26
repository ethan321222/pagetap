/**
 * 通用配置加载 + 热加载引擎（零依赖、泛型、可多实例）。
 *
 * 业务侧接线一次，调用处直接用句柄：
 *   const cfg = createConfig<AppConfig>({
 *     dir: ROOT,
 *     files: ['config.json5', 'config.json'], // 候选按优先级，第一个存在的胜出
 *     parse: (t) => JSON5.parse(t) as AppConfig, // 默认 JSON.parse；JSON5 由调用方注入
 *   });
 *   cfg.get();          // 长跑用：缓存 + mtime 热加载（intervalMs 内只 stat 一次）
 *   cfg.load();         // 强制读盘（启动校验 / 一次性脚本）
 *   cfg.onChange(cb);   // 注册变更回调（打日志 / 重建依赖配置的对象）
 *
 * 语义：
 *   - 解析失败抛「配置文件解析失败 <文件名>：<原错误>」，原样透出（JSON5 的行列号）
 *   - 热加载发现 mtime 变了 → 重载 → 逐个触发 onChange（回调异常吞掉，不影响主流程）
 *   - 文件写一半、解析失败 → 保留旧配置，下一轮再试
 */
import fs from 'node:fs';
import path from 'node:path';

export interface ConfigOptions<T> {
  /** 配置所在目录，默认 process.cwd() */
  dir?: string;
  /** 候选文件名按优先级，默认 ['config.json']；第一个存在的胜出 */
  files?: string[];
  /** 文本 → 配置对象，默认 JSON.parse；要 JSON5 就传 JSON5.parse */
  parse?: (text: string) => T;
  /** 热加载检查间隔：间隔内多次 get() 只 stat 一次，默认 3000ms */
  intervalMs?: number;
}

export interface ConfigHandle<T> {
  /** 长跑用：带缓存，mtime 变了自动重载并触发 onChange */
  get(): T;
  /** 强制读盘 */
  load(): T;
  /** 注册配置变更回调 */
  onChange(cb: (cfg: T) => void): void;
  /** 解析后的配置文件路径（按候选序找，找过一次就记住） */
  readonly file: string;
  /** 清缓存 + 清文件解析记忆（测试用） */
  reset(): void;
}

export function createConfig<T>(opts: ConfigOptions<T> = {}): ConfigHandle<T> {
  const dir = opts.dir ?? process.cwd();
  const files = opts.files && opts.files.length > 0 ? opts.files : ['config.json'];
  const parse = opts.parse ?? ((text: string) => JSON.parse(text) as T);
  const intervalMs = opts.intervalMs ?? 3000;

  let resolvedFile: string | null = null;
  let cached: T | null = null;
  let cachedMtime = 0;
  let lastCheckAt = 0;
  const handlers: Array<(cfg: T) => void> = [];

  /** 解析一次就记住：热加载每轮要用，不必反复 existsSync */
  function resolveFile(): string {
    if (resolvedFile) return resolvedFile;
    for (const name of files) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) {
        resolvedFile = p;
        return p;
      }
    }
    // 都不存在：记住第一个，报错时能指出在找哪个文件
    resolvedFile = path.join(dir, files[0]!);
    return resolvedFile;
  }

  function mtimeOf(file: string): number {
    try {
      return fs.statSync(file).mtimeMs;
    } catch {
      return 0;
    }
  }

  function load(file = resolveFile()): T {
    const text = fs.readFileSync(file, 'utf8');
    try {
      return parse(text);
    } catch (e) {
      // 解析器的报错带行列号，直接透出方便定位（比如少写一个逗号）
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(`配置文件解析失败 ${path.basename(file)}：${msg}`);
    }
  }

  function get(): T {
    const file = resolveFile();
    if (!cached) {
      cached = load(file);
      cachedMtime = mtimeOf(file);
      return cached;
    }
    const now = Date.now();
    if (now - lastCheckAt < intervalMs) return cached;
    lastCheckAt = now;
    const m = mtimeOf(file);
    if (m && m !== cachedMtime) {
      try {
        const next = load(file);
        cached = next;
        cachedMtime = m;
        for (const cb of handlers) {
          try {
            cb(next);
          } catch {
            /* 回调异常不影响主流程 */
          }
        }
      } catch {
        /* 文件正在写入/JSON 半截：保留旧配置，下一轮再试 */
      }
    }
    return cached;
  }

  function reset(): void {
    cached = null;
    cachedMtime = 0;
    lastCheckAt = 0;
    resolvedFile = null;
  }

  return {
    get,
    load,
    onChange: (cb) => handlers.push(cb),
    get file() {
      return resolveFile();
    },
    reset,
  };
}
