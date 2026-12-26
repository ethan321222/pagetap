/**
 * PageTap service worker（后台逻辑中枢）。
 *
 * 职责：
 *   - 独占持有 WebSocket 的那个 offscreen document
 *   - 应用 URL 包含/排除过滤，附上 tab/frame 上下文
 *   - 为 body 无法从 JS 观测的资源类型（img / video / audio / 字体……）
 *     收集 webRequest.onCompleted 元数据
 *   - 同 URL 的 webRequest 条目与 fetch/XHR 条目去重
 *   - 应答 popup 命令并缓存连接状态
 *   - 承载 18 个浏览器能力（open / getDom / wait* / scroll / 标签工具 / 动作家族）
 *
 * 服务边界：
 *   - 唯一服务分发器 dispatchService 校验 ServiceCall → 执行能力 → 返回
 *     ServiceResult；它同时服务本地 UI（MSG_COMMAND）与接收端下行调用
 *     （offscreen 中转的 MSG_RPC），所以一个能力只有一份实现。
 *   - 能力 handler 只返回各服务的 *Data，失败抛 ServiceError 子类；
 *     信封与错误序列化集中在 dispatchService，handler 不认识 wire。
 *   - 采集控制（pause / resume / reconnect / flush）不进服务层。
 */
import {
  SERVICE_NAMES, validateCall, serializeError,
  UnknownServiceError, CommandNotAllowedError,
} from '@pagetap/protocol';
import type { ServiceResult } from '@pagetap/protocol';

importScripts(
  'protocol.js', 'open-page.js', 'get-dom.js', 'tab-lookup.js',
  'tab-list.js', 'activate-tab.js', 'close-tab.js',
  'wait-tabs.js', 'wait-navigation.js', 'wait-content.js', 'scroll-page.js',
  'actions/action-common.js', 'actions/capture-screenshot.js', 'actions/click-element.js',
  'actions/get-page-meta.js', 'actions/get-page-state.js', 'actions/execute-script.js',
  'actions/fetch-page.js', 'get-interactives.js',
);

const P = globalThis.PAGETAP;

let CFG = { ...P.DEFAULTS };
const log = P.logger('SW', () => CFG.debug !== false);
const short = P.shortUrl;
const swStats = {
  batches: 0, records: 0, withBody: 0, rejected: 0,
  pushed: 0, pushFail: 0, webRequest: 0
};
log('service worker BOOT', `v${P.VERSION}`, `debug=${CFG.debug}`);
// 一次性诊断：在本 SW 的 inspect 视图里打印一行"生效 / 未生效"。
// 真实的 set->get->remove 往返，所以命名空间存在但 lastError 被置位的
// 静默权限拦截也能被发现。
P.checkStoragePermission('SW');
let STATUS = {
  connected: false,
  paused: false,
  queued: 0,
  received: 0,
  sent: 0,
  dropped: 0,
  lastError: '',
  wsUrl: P.DEFAULTS.wsUrl
};

// method + URL -> 时间戳，供 webRequest 去重
const recentJsRequests = new Map();

async function loadCfg() {
  try {
    const stored = await chrome.storage.local.get(P.DEFAULTS);
    CFG = { ...P.DEFAULTS, ...(stored || {}) };
  } catch (_) { /* keep defaults */ }
  return CFG;
}

// 防御性兜底：如果扩展重载时旧 offscreen/SW 实例还活着，或者带
// "storage" 权限的 manifest 还没生效，chrome.storage 可能是 undefined。
// 绝不能让它中断 SW 的顶层执行 —— 否则 onMessage/onCompleted 监听器
// 一个都注册不上，Chrome 会把 Service Worker 标记为 invalid。
if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const k of Object.keys(changes)) CFG[k] = changes[k].newValue;
  });
} else {
  log('chrome.storage.onChanged unavailable; config hot-reload disabled, using defaults');
}

/** 只有 http(s) URL 才会被采集。协议守卫，不是采集规则。 */
function isHttpUrl(url) {
  return !!url && /^https?:\/\//i.test(String(url));
}

function pruneRecent(now) {
  if (recentJsRequests.size < 2500) return;
  for (const [k, t] of recentJsRequests) if (now - t > 5000) recentJsRequests.delete(k);
}

/** JS 请求记录器与 webRequest 过滤器共用的规范去重 key。 */
const requestKey = (method, url) => `${String(method || 'GET')} ${url}`;

let offscreenLogged = false;

async function ensureOffscreen() {
  try {
    if (chrome.runtime.getContexts) {
      const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      if (contexts && contexts.length) {
        if (!offscreenLogged) { offscreenLogged = true; log('offscreen document ALREADY EXISTS'); }
        return;
      }
    }
  } catch (_) { /* older Chrome: fall through to createDocument */ }

  try {
    await chrome.offscreen.createDocument({
      url: P.OFFSCREEN_URL,
      reasons: ['WORKERS'],
      justification: 'Keep a persistent WebSocket connection to the local PageTap receiver.'
    });
    offscreenLogged = true;
    log('offscreen document CREATED', P.OFFSCREEN_URL);
  } catch (err) {
    // "Only a single offscreen document may be created" 只是表示它已存在。
    if (!/single offscreen|already exists/i.test(String((err && err.message) || err))) {
      log('offscreen createDocument FAILED', String((err && err.message) || err));
    } else if (!offscreenLogged) {
      offscreenLogged = true;
      log('offscreen document ALREADY EXISTS (createDocument said so)');
    }
  }
}

async function pushToOffscreen(records) {
  await ensureOffscreen();
  const message = { type: P.MSG_PUSH, records };
  const withBody = records.filter((r) => r && r.hasBody === true).length;
  log('pushToOffscreen', `records=${records.length}`, `withBody=${withBody}`);
  try {
    await chrome.runtime.sendMessage(message);
    swStats.pushed += records.length;
    log('  -> offscreen sendMessage OK');
    return;
  } catch (err) {
    log('  -> offscreen sendMessage FAILED, retry in 150ms', String(err?.message || err));
    // offscreen document 可能还在执行脚本。
    await new Promise((resolve) => setTimeout(resolve, 150));
    try {
      await chrome.runtime.sendMessage(message);
      swStats.pushed += records.length;
      log('  -> retry OK');
    } catch (err2) {
      swStats.pushFail += records.length;
      log('  -> retry FAILED, records DROPPED', String(err2?.message || err2));
    }
  }
}

/**
 * 18 个浏览器能力的实现表：只返回 *Data，失败抛 ServiceError 子类。
 * 加能力 = 加一行；顺序无关。
 */
const CAPABILITY_HANDLERS = new Map<string, (req: any) => Promise<any>>([
  ['status', async () => ({
    enabled: CFG.enabled,
    connected: STATUS.connected === true,
    queued: Number(STATUS.queued) || 0,
    dropped: Number(STATUS.dropped) || 0,
    sent: Number(STATUS.sent) || 0,
    received: Number(STATUS.received) || 0,
    ...(STATUS.lastError ? { lastError: STATUS.lastError } : {}),
  })],
  ['open', async (req) => {
    const data = await globalThis.PAGETAP_OPEN_PAGE.openPage(req);
    log('SERVICE open', `mode=${data.mode}`, short(data.url));
    return data;
  }],
  ['getTabIdByUrl', async (req) => {
    const data = await globalThis.PAGETAP_TAB_LOOKUP.getTabIdByUrl(req);
    log('SERVICE getTabIdByUrl', `tab=${data.tabId || '-'}`, `matches=${data.matchedTabs || 0}`, short(req.url));
    return data;
  }],
  ['getTabList', async (req) => {
    const data = await globalThis.PAGETAP_TAB_LIST.listTabs(req);
    log('SERVICE getTabList', `count=${data.count || 0}`);
    return data;
  }],
  ['activateTab', async (req) => {
    const data = await globalThis.PAGETAP_ACTIVATE_TAB.activateTab(req);
    log('SERVICE activateTab', `tab=${data.tabId || '-'}`, `focused=${data.focused || false}`);
    return data;
  }],
  ['closeTab', async (req) => {
    const data = await globalThis.PAGETAP_CLOSE_TAB.closeTab(req);
    log('SERVICE closeTab', `tab=${data.tabId || '-'}`);
    return data;
  }],
  ['getDom', async (req) => {
    const data = await globalThis.PAGETAP_GET_DOM.getDom(req);
    log('SERVICE getDom', `tab=${data.tabId || '-'}`, `chars=${data.chars || 0}`, short(data.url));
    return data;
  }],
  ['getInteractives', async (req) => {
    const data = await globalThis.PAGETAP_GET_INTERACTIVES.getInteractives(req);
    log('SERVICE getInteractives', `tab=${data.tabId || '-'}`, `count=${data.count || 0}`, `truncated=${data.truncated || false}`);
    return data;
  }],
  ['waitTabs', async (req) => {
    const data = await globalThis.PAGETAP_WAIT_TABS.waitByTabs(req);
    log('SERVICE waitTabs', `tab=${data.tabId || '-'}`, `via=${data.via}`, short(data.url));
    return data;
  }],
  ['waitNavigation', async (req) => {
    const data = await globalThis.PAGETAP_WAIT_NAV.waitByNavigation(req);
    log('SERVICE waitNavigation', `tab=${data.tabId || '-'}`, `via=${data.via}`, short(data.url));
    return data;
  }],
  ['waitContent', async (req) => {
    const data = await globalThis.PAGETAP_WAIT_CONTENT.waitByContent(req);
    log('SERVICE waitContent', `tab=${data.tabId || '-'}`, `via=${data.via}`, short(data.url));
    return data;
  }],
  ['scroll', async (req) => {
    const data = await globalThis.PAGETAP_SCROLL_PAGE.scrollPage(req);
    log('SERVICE scroll', `tab=${data.tabId || '-'}`, `dir=${data.direction || '-'}`, `y=${data.scrollY || 0}/${data.maxScroll || 0}`);
    return data;
  }],
  ['captureScreenshot', async (req) => {
    const data = await globalThis.PAGETAP_CAPTURE_SCREENSHOT.capture(req);
    log('SERVICE captureScreenshot', `tab=${data.tabId || '-'}`, `fmt=${data.format || '-'}`, `chars=${data.chars || 0}`);
    return data;
  }],
  ['clickElement', async (req) => {
    const data = await globalThis.PAGETAP_CLICK_ELEMENT.click(req);
    log('SERVICE clickElement', `tab=${data.tabId || '-'}`, `ref=${req.ref || '-'}`, `sel=${short(req.selector)}`);
    return data;
  }],
  ['getPageMeta', async (req) => {
    const data = await globalThis.PAGETAP_GET_PAGE_META.get(req);
    log('SERVICE getPageMeta', `tab=${data.tabId || '-'}`, short(data.document && data.document.url));
    return data;
  }],
  ['getPageState', async (req) => {
    const data = await globalThis.PAGETAP_GET_PAGE_STATE.get(req);
    log('SERVICE getPageState', `tab=${data.tabId || '-'}`,
        `vis=${data.state ? data.state.visibilityState : '-'}`,
        `y=${data.state ? data.state.scrollY : 0}/${data.state ? data.state.maxScroll : 0}`);
    return data;
  }],
  ['executeScript', async (req) => {
    const data = await globalThis.PAGETAP_EXECUTE_SCRIPT.execute(req);
    log('SERVICE executeScript', `tab=${data.tabId || '-'}`, `world=${data.world || '-'}`, `chars=${data.value ? data.value.length : 0}`);
    return data;
  }],
  ['fetchPage', async (req) => {
    const data = await globalThis.PAGETAP_FETCH_PAGE.fetchPage(req);
    log('SERVICE fetchPage', `tab=${data.tabId || '-'}`, `status=${data.status || '-'}`, short(data.url));
    return data;
  }],
]);

/** 接收端查询服务由 server 本地执行，扩展只执行浏览器能力。 */
const RECEIVER_SERVICES = new Set(['health', 'records', 'recordStates', 'entityState']);

/** 扩展允许调用的服务白名单，从协议服务清单派生。 */
const RPC_ALLOWED = new Set<string>(
  SERVICE_NAMES.filter((name) => !RECEIVER_SERVICES.has(name))
);

/** 唯一服务分发器：校验 → 白名单 → 执行 → 统一 ServiceResult。 */
async function dispatchService(input: unknown): Promise<ServiceResult<unknown>> {
  try {
    const call = validateCall(input);
    if (!RPC_ALLOWED.has(call.name)) {
      throw new CommandNotAllowedError(`service not available on extension: ${call.name}`);
    }
    const handler = CAPABILITY_HANDLERS.get(call.name);
    if (!handler) {
      throw new CommandNotAllowedError(`unknown service: ${call.name}`);
    }
    const data = await handler(call.request);
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: serializeError(err) };
  }
}

/** popup 采集控制命令，不是 ServiceCall。 */
const CONTROL_CMDS = new Set(['status', 'pause', 'resume', 'reconnect', 'flush']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const cfg = await loadCfg();

    if (msg && msg.type === P.MSG_RECORDS) {
      const list = Array.isArray(msg.records) ? msg.records : [];
      swStats.batches++;
      const sources = {};
      for (const r of list) {
        const k = (r && r.source) || '?';
        sources[k] = (sources[k] || 0) + 1;
      }
      log('MSG_RECORDS batch', `count=${list.length}`,
          `fromTab=${sender.tab ? sender.tab.id : -1}`,
          `frameId=${sender.frameId}`, `sources=${JSON.stringify(sources)}`);
      const out = [];
      const now = Date.now();
      pruneRecent(now);

      for (const r of list) {
        // send/skip 已在 MAIN world 经 P.decide 决定。
        // SW 只执行 http(s) 协议守卫，绝不二次判定。
        if (!r || !isHttpUrl(r.url)) {
          swStats.rejected++;
          log('  FILTERED OUT (non-http)', short(r && r.url));
          continue;
        }
        swStats.records++;
        if (r.hasBody === true) swStats.withBody++;
        log('  REC', r.source || '?', `status=${r.status}`,
            `hasBody=${!!r.hasBody}`,
            `b64len=${r.bodyBase64 ? r.bodyBase64.length : 0}`,
            `skipReason=${r.skipReason || '-'}`, short(r.url));
        r.tabId = sender.tab ? sender.tab.id : -1;
        r.frameId = sender.frameId;
        r.tabUrl = sender.tab ? sender.tab.url : '';
        r.pageUrl = r.documentUrl || r.tabUrl || '';
        r.receivedAt = now;
        if (r.source === 'fetch' || r.source === 'xhr') {
          recentJsRequests.set(requestKey(r.method, r.url), now);
        }
        out.push(r);
      }
      log('  batch DONE', `accepted=${out.length}`, `rejected=${list.length - out.length}`,
          `totals=${JSON.stringify(swStats)}`);
      if (out.length) await pushToOffscreen(out);
      sendResponse({ ok: true, accepted: out.length });
      return;
    }

    if (msg && msg.type === P.MSG_STATUS) {
      STATUS = { ...STATUS, ...(msg.status || {}) };
      try { await chrome.storage.session.set({ pagetapStatus: STATUS }); } catch (_) { /* ignore */ }
      sendResponse({ ok: true });
      return;
    }

    if (msg && msg.type === P.MSG_COMMAND) {
      if (CONTROL_CMDS.has(msg.cmd)) {
        if (msg.cmd === 'status') {
          sendResponse({ ok: true, status: { ...STATUS, paused: !cfg.enabled }, config: cfg });
          return;
        }
        // 采集控制发给 offscreen document，不经 dispatchService。
        await ensureOffscreen();
        try { await chrome.runtime.sendMessage(msg); } catch (_) { /* ignore */ }
        sendResponse({ ok: true });
        return;
      }
      // 本地 UI 的能力调用归一为 ServiceCall，与接收端下行共用同一分发器。
      sendResponse(await dispatchService({ name: msg.cmd, request: msg.request || {} }));
      return;
    }

    if (msg && msg.type === P.MSG_RPC) {
      // offscreen 中转的接收端服务调用：payload 就是 ServiceCall。
      log('MSG_RPC', `name=${msg.call && msg.call.name}`);
      sendResponse(await dispatchService(msg.call));
      return;
    }

    sendResponse({ ok: false, error: serializeError(new UnknownServiceError('unknown message')) });
  })().catch((err) => sendResponse({ ok: false, error: serializeError(err) }));
  return true;
});

// 仅元数据的兜底路径：为从不走 fetch/XHR 的资源提供 URL / status /
// header。无 body、不可回放，纯观察。
chrome.webRequest.onCompleted.addListener((d) => {
  (async () => {
    const cfg = await loadCfg();
    if (!cfg.enabled || !cfg.captureWebRequestMeta) return;
    if (!isHttpUrl(d.url)) return;

    // webRequest 能看到 response header 但没有 request header。在该残缺
    // 上下文上跑同一套规则引擎；UNKNOWN（字段缺失）fail-open 放行。
    const headers = {};
    for (const h of (d.responseHeaders || [])) {
      headers[String(h.name).toLowerCase()] = h.value;
    }
    let decision;
    try {
      decision = P.decide(cfg.rules, { url: d.url, method: d.method || 'GET', responseHeaders: headers, status: d.statusCode });
    } catch (_) {
      decision = { action: 'send', rule: 'engine-error', verdict: 'unknown' };
    }
    if (decision.action === 'skip') {
      swStats.rejected++;
      return;
    }

    // 聚合统计，不逐条打日志：一个新闻首页能吐出几百条这种事件。
    swStats.webRequest++;
    if (swStats.webRequest === 1 || swStats.webRequest % 50 === 0) {
      log('webRequest onCompleted', `count=${swStats.webRequest}`,
          `type=${d.type}`, short(d.url));
    }

    if (cfg.dedupeWebRequest) {
      const t = recentJsRequests.get(requestKey(d.method, d.url));
      if (t && Date.now() - t < 5000) return;
    }

    await pushToOffscreen([{
      id: P.uid(),
      version: P.VERSION,
      source: 'webRequest',
      decision: decision.action,
      rule: decision.rule,
      startedAt: Math.round(d.timeStamp),
      finishedAt: Date.now(),
      method: d.method || 'GET',
      url: d.url,
      status: d.statusCode,
      statusText: d.statusLine || '',
      requestHeaders: {},
      responseHeaders: headers,
      tabId: d.tabId,
      frameId: d.frameId,
      documentUrl: '',
      durationMs: 0,
      hasBody: false,
      bodySize: 0,
      bodyTruncated: false,
      bodyBase64: null,
      skipReason: 'webrequest-metadata-only'
    }]);
  })().catch(() => { /* ignore */ });
}, { urls: ['<all_urls>'] }, ['responseHeaders']);

chrome.runtime.onInstalled.addListener(() => { ensureOffscreen(); });
chrome.runtime.onStartup.addListener(() => { ensureOffscreen(); });
ensureOffscreen();
