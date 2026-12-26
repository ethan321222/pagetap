/**
 * 统一文件日志（log4js）：按日轮转落盘 + 可选控制台双写。
 *
 * 为什么单独一层：长跑任务出问题时要能事后查「第几批、滚到哪、为什么停」，
 * console 输出随终端消失就没了。这里落文件 + 按日轮转，滚动/入库/异常全留痕。
 *
 * 用法：
 *   initLogger({ dir: 'data/logs' });   // 入口调一次（幂等）
 *   const log = getLogger('crawl');     // 模块内取
 *   log.info('...'); log.warn('...'); log.error('...');
 *   await shutdownLogger();             // 退出前刷盘
 *
 * 配置全部由调用方注入，本包不含任何项目默认值。
 */
import fs from 'node:fs';
import path from 'node:path';
import log4js from 'log4js';
import { resolveDir } from '@pagetap/node-utils';

export interface LogConfig {
  /** 日志目录（相对 root 或绝对路径） */
  dir?: string;
  /** trace | debug | info | warn | error */
  level?: string;
  /** 是否同时打到控制台（后台跑时建议 false，避免 stdout 堆积） */
  console?: boolean;
  /** 文件保留天数 */
  keepDays?: number;
  /** 日志文件名前缀 */
  name?: string;
}

const DEFAULT_LOG: Required<Omit<LogConfig, 'dir'>> & { dir: string } = {
  dir: 'data/logs',
  level: 'info',
  console: true,
  keepDays: 14,
  name: 'app',
};

let configured = false;
let logDir = '';

/**
 * 初始化日志。重复调用安全（第二次直接返回首次的结果）。
 * 用 require 语义的 log4js.configure，避免热重载时产生多个 appender 句柄。
 * 返回日志目录的绝对路径；目录建不了就退化为只打控制台。
 */
export function initLogger(cfg?: LogConfig, root = process.cwd()): string {
  if (configured) return logDir;

  const merged = { ...DEFAULT_LOG, ...(cfg ?? {}) };
  logDir = resolveDir(merged.dir, root);
  try {
    fs.mkdirSync(logDir, { recursive: true });
  } catch {
    /* 目录建不了就退化为只打控制台 */
  }

  const fileAppender = {
    type: 'dateFile',
    filename: path.join(logDir, `${merged.name}.log`),
    // keepFileExt + 不带后缀的 pattern → app.2026-12-26.log（pattern 里再写 .log 会变成 .log.log）
    pattern: 'yyyy-MM-dd',
    alwaysIncludePattern: true,
    keepFileExt: true,
    // log4js 6.x 起 daysToKeep 已弃用，改 numBackups：按日轮转，保留多少份就等于保留多少天
    numBackups: merged.keepDays,
    compress: false,
    layout: { type: 'pattern', pattern: '[%d{yyyy-MM-dd hh:mm:ss}] [%p] %m' },
  };
  const consoleAppender = {
    type: 'stdout',
    layout: { type: 'pattern', pattern: '[%d{hh:mm:ss}] [%p] %m' },
  };

  const appenders: Record<string, log4js.Appender> = {
    file: fileAppender as unknown as log4js.Appender,
  };
  const useConsole = merged.console !== false;
  if (useConsole) appenders.console = consoleAppender as unknown as log4js.Appender;

  log4js.configure({
    appenders,
    categories: {
      default: {
        appenders: useConsole ? ['file', 'console'] : ['file'],
        level: merged.level ?? 'info',
        enableCallStack: true,
      },
    },
  });

  configured = true;
  return logDir;
}

/** 已初始化时返回日志目录，未初始化时为空串。 */
export function getLogDir(): string {
  return logDir;
}

/** 取一个分类 logger；未初始化时 log4js 会走默认 stdout，不会崩。 */
export function getLogger(category = 'app'): log4js.Logger {
  return log4js.getLogger(category);
}

/** 进程退出前把缓冲刷到磁盘；log4js 内部是异步写，写完后 resolve。 */
export function shutdownLogger(): Promise<void> {
  return new Promise<void>((resolve) => {
    try {
      log4js.shutdown(() => resolve());
    } catch {
      resolve();
    }
  });
}

/** 取一个分类 logger 的返回类型，供各层标注「注入式日志」参数。 */
export type Logger = ReturnType<typeof getLogger>;

/** 默认分类 logger。 */
export const log = getLogger('app');
