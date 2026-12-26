/**
 * 进程 I/O 抽象 —— run() 的唯一环境出口。
 *
 * 命令逻辑只通过此接口写出、读环境变量、发请求；
 * 测试注入内存实现即可完全接管，不依赖真实终端与网络。
 */

export interface Io {
  /** 写 stdout（成功数据）。实现方负责原样写出，不追加换行。 */
  out(text: string): void;
  /** 写 stderr（错误对象与提示）。 */
  err(text: string): void;
  /** 环境变量来源，如 $PAGETAP_ENDPOINT / $PAGETAP_TAB。 */
  env: Readonly<Record<string, string | undefined>>;
  /** HTTP 实现；默认 globalThis.fetch，测试可注入录制/桩实现。 */
  fetch: typeof fetch;
}

/** 真实进程实现：stdout / stderr / process.env / 内置 fetch。 */
export function nodeIo(): Io {
  return {
    out: (text) => { process.stdout.write(text); },
    err: (text) => { process.stderr.write(text); },
    env: process.env,
    fetch: globalThis.fetch,
  };
}
