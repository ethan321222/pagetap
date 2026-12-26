function boot() {
  'use strict';
  const P = globalThis.PAGETAP;

  const $ = (id) => document.getElementById(id);

  function command(cmd) {
    return chrome.runtime.sendMessage({ type: P.MSG_COMMAND, cmd })
      .catch(() => ({ ok: false }));
  }

  function render(status, config) {
    const connected = !!(status && status.connected);
    const paused = !!(status && status.paused) || (config && config.enabled === false);

    const dot = $('dot');
    dot.className = `dot ${connected ? (paused ? 'pause' : 'on') : 'off'}`;
    $('connText').textContent = !connected ? '未连接（启动本地服务）' : (paused ? '已连接 · 已暂停' : '已连接 · 采集中');
    $('wsUrl').textContent = (status && status.wsUrl) || (config && config.wsUrl) || '—';
    $('sent').textContent = (status && status.sent) || 0;
    $('queued').textContent = (status && status.queued) || 0;
    $('dropped').textContent = (status && status.dropped) || 0;
    $('toggle').textContent = paused ? '继续采集' : '暂停采集';

    const err = status && status.lastError;
    $('error').hidden = !err;
    $('error').textContent = err || '';
  }

  async function refresh() {
    const res = await command('status');
    if (res && res.ok) render(res.status, res.config);
  }

  $('toggle').addEventListener('click', async () => {
    const res = await command('status');
    const paused = (res && res.status && res.status.paused) || (res && res.config && res.config.enabled === false);
    await command(paused ? 'resume' : 'pause');
    setTimeout(refresh, 350);
  });

  $('reconnect').addEventListener('click', async () => {
    await command('reconnect');
    setTimeout(refresh, 600);
  });

  $('options').addEventListener('click', () => chrome.runtime.openOptionsPage());

  // 能力测试放在独立扩展页。popup 只是入口：采集控制留在这里，
  // 动作测试去那边。
  $('actions').addEventListener('click', () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('actions/actions.html') });
  });

  // storage 权限自检，按需触发，好让结果可见——MV3 service worker
  // 在打开 inspect 视图前只打一次日志。直接在 popup 里显示一条
  // 大的红/绿横幅。
  $('probe').addEventListener('click', () => {
    const box = $('permResult');
    box.hidden = false;
    box.className = 'perm-result pending';
    box.textContent = '正在检查 chrome.storage 权限…';
    P.checkStoragePermission('POPUP', (r) => {
      box.className = `perm-result ${r.ok ? 'ok' : 'bad'}`;
      box.textContent = `${r.ok ? '生效' : '未生效'}：${r.detail}`;
    });
  });

  refresh();
  setInterval(refresh, 1500);
}

boot();
