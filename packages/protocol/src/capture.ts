/**
 * 事件流层 —— 被动采集的数据契约。
 *
 * 采集是单向事件流，没有请求、响应或业务失败：
 * 发送/跳过决策是 CaptureRecord.decision 的数据内容，不是调用错误；
 * 离线队列与重传属于传输可靠性，不进入本层契约。
 */

// ─────────────────────────────────────────────────────────────────────
// 事件载荷
// ─────────────────────────────────────────────────────────────────────

/** 一批观察到的 HTTP 交换；约每 60ms 或攒满 32 条发送一次。 */
export interface CaptureEvent {
  records: CaptureRecord[];
}

// ─────────────────────────────────────────────────────────────────────
// 采集记录
// ─────────────────────────────────────────────────────────────────────

/** header 名由扩展统一归一化为小写。 */
export type HeaderBag = Record<string, string>;

/** 记录是从哪里观察到的。 */
export type RecordSource = 'fetch' | 'xhr' | 'dom' | 'webRequest';

/** 扩展的发送/跳过决策（仅供参考 —— 只有 `send` 才会携带 body）。 */
export type CaptureAction = 'send' | 'skip';

/**
 * 一次请求/响应的观察记录。
 * 结构按来源宽松可选，url 是唯一必有字段；
 * body 字节以 base64 放在 bodyBase64，原始 ArrayBuffer 绝不跨 realm 传递。
 */
export interface CaptureRecord {
  // 身份
  id?: string;
  version?: string;
  source?: RecordSource;

  // 请求行 + 请求头（所有来源都有）
  url: string;
  method?: string;
  requestHeaders?: HeaderBag;
  /** 字符串请求体的前 4096 字节，或 `[TypeName]` 形式的类型标签。 */
  requestBodyPreview?: string | null;

  // 响应行 + 响应头（仅 fetch / xhr / webRequest）
  status?: number;
  statusText?: string;
  ok?: boolean;
  redirected?: boolean;
  responseHeaders?: HeaderBag;
  /** `fetch`：Response.type；`xhr`：`"xhr:<responseType>"`。 */
  responseType?: string;

  // body（仅 fetch / xhr；base64 编码的 UTF-8 字节）
  hasBody?: boolean;
  /** 抓到的 body 解码后的字节长度。 */
  bodySize?: number;
  bodyTruncated?: boolean;
  bodyBase64?: string | null;
  /** body 因超限被预跳过时，声明的 `content-length`。 */
  declaredBytes?: number;

  // 采集决策（诊断信息，接收端不据此改变落盘行为）
  decision?: CaptureAction | 'engine-error';
  rule?: string;
  verdict?: RuleVerdict;
  skipReason?: string;

  // 时间（除特别说明外均为 epoch 毫秒）
  startedAt?: number;
  finishedAt?: number;
  receivedAt?: number;
  durationMs?: number;

  // 页面 / frame 上下文（由 ISOLATED 桥接层 + service worker 填充）
  documentUrl?: string;
  isTopFrame?: boolean;
  frameTag?: string | null;
  documentTitle?: string;
  tabId?: number;
  frameId?: number;
  tabUrl?: string;
  pageUrl?: string;

  // 仅 dom-scanner 来源的字段
  tag?: string;
  attribute?: string;

  // fetch hook 失败
  failed?: boolean;
  error?: string;
}

// ─────────────────────────────────────────────────────────────────────
// 声明式采集规则（扩展侧配置的镜像）
// ─────────────────────────────────────────────────────────────────────

/** 一条规则条件对某个阶段上下文的求值结果。 */
export type RuleVerdict = 'match' | 'nomatch' | 'unknown';

/** 一条有序的采集规则；`match` 内部字段之间是 AND 关系。 */
export interface CaptureRule {
  id: string;
  enabled: boolean;
  match: {
    /** 不区分大小写的 URL 子串。 */
    url?: string;
    /** 精确的 HTTP 方法列表，不区分大小写。 */
    method?: string[];
    requestHeaders?: HeaderBag;
    responseHeaders?: HeaderBag;
  };
  action: CaptureAction;
}

/** `decide(rules, ctx)` 的结果 —— 作为元数据拷贝到每条 record 上。 */
export interface RuleDecision {
  action: CaptureAction;
  rule: string;
  verdict: RuleVerdict;
}

/** 传给规则引擎的上下文；请求阶段不含响应字段。 */
export interface RuleContext {
  url: string;
  method?: string;
  requestHeaders?: HeaderBag;
  responseHeaders?: HeaderBag;
  status?: number;
}
