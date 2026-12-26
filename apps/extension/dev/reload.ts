/**
 * 仅开发用：轮询本地构建 stamp，变化时重载扩展。
 * 作为 esbuild 入口打包；不属于任何运行时路径。
 */
function boot() {
  const ENDPOINT = 'http://127.0.0.1:17894/stamp';
  const INTERVAL = 700;
  const stateEl = document.getElementById('state')!;
  const stampEl = document.getElementById('stamp')!;

  let seen: string | null = null;
  let failed = 0;

  function setState(text: string, bad: boolean): void {
    stateEl.textContent = text;
    stateEl.className = bad ? 'bad' : 'ok';
  }

  async function tick(): Promise<void> {
    try {
      const res = await fetch(`${ENDPOINT}?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as { stamp: string; ok: boolean };
      failed = 0;
      stampEl.textContent = String(data.stamp);

      if (seen === null) {
        seen = data.stamp;
        setState('已连接（等待改动）', false);
        return;
      }
      if (data.stamp !== seen) {
        if (!data.ok) {
          setState('构建失败，未重载（看构建终端）', true);
          seen = data.stamp;
          return;
        }
        setState('检测到新构建，重载中…', false);
        setTimeout(() => {
          try { chrome.runtime.reload(); }
          catch (err) { setState(`reload 失败: ${(err as Error).message}`, true); }
        }, 120);
      } else {
        setState('已连接（等待改动）', false);
      }
    } catch (err) {
      failed++;
      setState(`开发服务器不可达（${failed}）`, true);
    }
  }

  void tick();
  setInterval(() => { void tick(); }, INTERVAL);
}

boot();
