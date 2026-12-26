function boot() {
  'use strict';
  const P = globalThis.PAGETAP;
  const $ = (id: string) => document.getElementById(id) as any;

  const BOOL_KEYS = [
    'enabled', 'captureFetch', 'captureXhr', 'captureMediaDom',
    'captureWebRequestMeta', 'dedupeWebRequest', 'debug'
  ];
  const TEXT_KEYS = ['wsUrl', 'token'];
  const NUM_KEYS = ['queueLimit', 'batchMs'];
  // maxBodyBytes 为了好用按 MB 编辑，但存储单位是字节。
  const MB_FIELD = 'maxBodyMb';
  const mbToBytes = (mb: number): number => Math.round(mb * 1024 * 1024);
  const bytesToMb = (bytes: number): number => Math.round((bytes / (1024 * 1024)) * 100) / 100;

  // 编辑器一行 = 一条 CaptureRule。header 集合按 JSON 对象编辑，
  // 这样将来任何 HTTP header（accept-ranges、content-length 等）都直接
  // 支持，无需改 UI 代码。保存时 key 统一转小写。
  interface DraftRule {
    id: string;
    enabled: boolean;
    url: string;
    method: string;              // comma separated
    requestHeaders: string;      // JSON object text
    responseHeaders: string;     // JSON object text
    action: 'send' | 'skip';
  }

  function esc(s: string): string {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function ruleToDraft(r: any): DraftRule {
    const m = r && r.match && typeof r.match === 'object' ? r.match : {};
    return {
      id: String(r && r.id || ''),
      enabled: r ? r.enabled !== false : true,
      url: String(m.url || ''),
      method: Array.isArray(m.method) ? m.method.join(', ') : '',
      requestHeaders: m.requestHeaders ? JSON.stringify(m.requestHeaders, null, 2) : '',
      responseHeaders: m.responseHeaders ? JSON.stringify(m.responseHeaders, null, 2) : '',
      action: r && r.action === 'skip' ? 'skip' : 'send'
    };
  }

  let drafts: DraftRule[] = [];

  function ruleCard(d: DraftRule, i: number): string {
    return '' +
      '<div class="rule-card" data-idx="' + i + '">' +
        '<div class="rule-head">' +
          '<span class="idx">#' + (i + 1) + '</span>' +
          '<span class="rid"><input type="text" class="r-id" value="' + esc(d.id) + '" placeholder="规则 ID"></span>' +
          '<label class="en"><input type="checkbox" class="r-enabled"' + (d.enabled ? ' checked' : '') + '> 启用</label>' +
          '<select class="r-action">' +
            '<option value="send"' + (d.action === 'send' ? ' selected' : '') + '>send</option>' +
            '<option value="skip"' + (d.action === 'skip' ? ' selected' : '') + '>skip</option>' +
          '</select>' +
          '<button type="button" class="del" title="删除此规则">删除</button>' +
        '</div>' +
        '<div class="rule-grid">' +
          '<label class="field"><span>URL 子串（留空=不限）</span>' +
            '<input type="text" class="r-url" value="' + esc(d.url) + '" placeholder="api.example.com"></label>' +
          '<label class="field"><span>method（逗号分隔，留空=不限）</span>' +
            '<input type="text" class="r-method" value="' + esc(d.method) + '" placeholder="GET, POST"></label>' +
          '<label class="field"><span>request headers（JSON，key 小写）</span>' +
            '<textarea class="r-reqh" placeholder=\'{"x-api-key": "abc"}\'>' + esc(d.requestHeaders) + '</textarea></label>' +
          '<label class="field"><span>response headers（JSON，key 小写）</span>' +
            '<textarea class="r-resh" placeholder=\'{"content-type": "json"}\'>' + esc(d.responseHeaders) + '</textarea></label>' +
        '</div>' +
      '</div>';
  }

  function renderRules(): void {
    $('rules').innerHTML = drafts.length
      ? drafts.map(ruleCard).join('')
      : '<p class="hint">暂无规则。没有规则时默认全部转发（fail-open）。</p>';
    $('rules').querySelectorAll('.del').forEach((btn: HTMLElement) => {
      btn.addEventListener('click', () => {
        const card = btn.closest('.rule-card') as HTMLElement;
        const idx = parseInt(card.getAttribute('data-idx') || '', 10);
        drafts.splice(idx, 1);
        renderRules();
      });
    });
  }

  function readDraftsFromDom(): void {
    const cards = $('rules').querySelectorAll('.rule-card');
    drafts = Array.prototype.map.call(cards, (card: HTMLElement) => ({
      id: (card.querySelector('.r-id') as HTMLInputElement).value.trim(),
      enabled: (card.querySelector('.r-enabled') as HTMLInputElement).checked,
      url: (card.querySelector('.r-url') as HTMLInputElement).value.trim(),
      method: (card.querySelector('.r-method') as HTMLInputElement).value.trim(),
      requestHeaders: (card.querySelector('.r-reqh') as HTMLTextAreaElement).value.trim(),
      responseHeaders: (card.querySelector('.r-resh') as HTMLTextAreaElement).value.trim(),
      action: (card.querySelector('.r-action') as HTMLSelectElement).value
    }));
  }

  /** 解析 header 文本域的 JSON。非法 JSON / 非对象时返回 null。 */
  function parseHeaderBag(text: string, label: string, idx: number): Record<string, string> | null | false {
    if (!text) return null; // empty = field unused
    let obj: any;
    try { obj = JSON.parse(text); }
    catch (_) { flash('规则 #' + (idx + 1) + ' 的 ' + label + ' 不是合法 JSON', true); return false; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      flash('规则 #' + (idx + 1) + ' 的 ' + label + ' 必须是 JSON 对象', true);
      return false;
    }
    const out: Record<string, string> = {};
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      const val = Array.isArray(v) ? v.map(String) : String(v);
      out[k.toLowerCase()] = val as any; // string | string[]; remains valid at runtime
    }
    return out;
  }

  function buildRules(): any[] | null {
    readDraftsFromDom();
    const out: any[] = [];
    for (let i = 0; i < drafts.length; i++) {
      const d = drafts[i]!;
      const match: any = {};
      if (d.url) match.url = d.url;
      if (d.method) match.method = d.method.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
      const reqh = parseHeaderBag(d.requestHeaders, 'request headers', i);
      if (reqh === false) return null;
      if (reqh) match.requestHeaders = reqh;
      const resh = parseHeaderBag(d.responseHeaders, 'response headers', i);
      if (resh === false) return null;
      if (resh) match.responseHeaders = resh;
      out.push({
        id: d.id || 'rule-' + (i + 1),
        enabled: d.enabled,
        match,
        action: d.action
      });
    }
    return out;
  }

  function fill(cfg: any): void {
    for (const k of BOOL_KEYS) $(k).checked = cfg[k] !== false;
    for (const k of TEXT_KEYS) $(k).value = cfg[k] || '';
    for (const k of NUM_KEYS) $(k).value = cfg[k];
    const bytes = Number(cfg.maxBodyBytes);
    $(MB_FIELD).value = bytesToMb(Number.isFinite(bytes) && bytes > 0 ? bytes : P.DEFAULTS.maxBodyBytes);
    const src = Array.isArray(cfg.rules) ? cfg.rules : P.DEFAULT_RULES;
    drafts = src.map(ruleToDraft);
    renderRules();
  }

  function read(): Record<string, any> | null {
    const rules = buildRules();
    if (!rules) return null;
    const out: Record<string, any> = { rules };
    for (const k of BOOL_KEYS) out[k] = $(k).checked;
    for (const k of TEXT_KEYS) out[k] = $(k).value.trim();
    for (const k of NUM_KEYS) {
      const n = parseInt($(k).value, 10);
      out[k] = Number.isFinite(n) && n > 0 ? n : P.DEFAULTS[k];
    }
    const mb = parseFloat($(MB_FIELD).value);
    const parsed = Number.isFinite(mb) && mb > 0 ? mbToBytes(mb) : P.DEFAULTS.maxBodyBytes;
    out.maxBodyBytes = Math.min(parsed, P.BODY_HARD_CAP);
    if (!/^wss?:\/\//i.test(out.wsUrl)) out.wsUrl = P.DEFAULTS.wsUrl;
    return out;
  }

  let flashTimer: ReturnType<typeof setTimeout> | undefined;
  function flash(text: string, bad?: boolean): void {
    const el = $('msg');
    el.textContent = text;
    el.style.color = bad ? '#c0392b' : '#16a34a';
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { el.textContent = ''; }, 3200);
  }

  async function init(): Promise<void> {
    const cfg = await chrome.storage.local.get(P.DEFAULTS);
    fill(Object.assign({}, P.DEFAULTS, cfg || {}));
  }

  $('addRule').addEventListener('click', () => {
    readDraftsFromDom();
    drafts.push(ruleToDraft({
      id: 'rule-' + (drafts.length + 1), enabled: true,
      match: { responseHeaders: { 'content-type': '' } }, action: 'send'
    }));
    // 清空自动带入的 header 值，避免它匹配到所有请求
    drafts[drafts.length - 1]!.responseHeaders = '{\n  "content-type": ""\n}';
    renderRules();
  });

  $('save').addEventListener('click', async () => {
    const cfg = read();
    if (!cfg) return;
    try {
      await chrome.storage.local.set(cfg);
      flash('已保存，扩展端会自动生效');
    } catch (err) {
      flash('保存失败：' + String(err), true);
    }
  });

  $('reset').addEventListener('click', async () => {
    await chrome.storage.local.clear();
    fill(P.DEFAULTS);
    flash('已恢复默认设置（规则回到代码内置默认）');
  });

  init();
}

boot();
