/**
 * PageTap 扩展构建脚本（阶段①：只打包，不改源码）。
 *
 *   node scripts/build-extension.mjs           一次性构建 dist/pagetap
 *   node scripts/build-extension.mjs --watch   watch + 本地 stamp server（热重载）
 *   node scripts/build-extension.mjs --zip     构建并打 zip
 *
 * 设计约束：
 * - 每个入口独立 IIFE，splitting:false — MV3 content script / SW 不能 import 共享 chunk。
 * - 源码后缀为 .ts（纯 JS 语法 + 独立 globals.d.ts 类型声明），esbuild 按 ENTRIES
 *   的 key 输出 .js，所以 manifest 和 HTML 里引用的 .js 路径完全不变，行为零变化。
 * - --watch 时给产物 manifest 的 connect-src 加本地 http 源，让 dev/reload.html
 *   能轮询 /stamp；生产构建不加。
 */
import * as esbuild from 'esbuild';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = ROOT;
const OUT = path.join(ROOT, 'dist', 'pagetap');
const DEV_PORT = 17894; // 17892 已被 search-site 占用，dev stamp server 让位

/** 不进产物的源码资产：node_modules 依赖目录、图标生成用的原始图片 */
const EXCLUDED_NAMES = new Set(['node_modules', 'dist', '.git', 'icon-source.png']);
/** 展平后源码根即包根：静态复制只允许插件运行所需目录，项目级文件不得进产物 */
const STATIC_DIRS = new Set(['src', 'popup', 'options', 'actions', 'dev', 'icons']);
const STATIC_FILES = new Set(['manifest.json']);

const args = new Set(process.argv.slice(2));
const WATCH = args.has('--watch');
const WANT_ZIP = args.has('--zip');

/** key = 产物相对路径（esbuild 输出 .js），value = .ts 源文件 */
const ENTRIES = {
  'src/protocol': 'src/protocol.ts',
  'src/open-page': 'src/open-page.ts',
  'src/get-dom': 'src/get-dom.ts',
  'src/get-interactives': 'src/get-interactives.ts',
  'src/interactives-runner': 'src/interactives-runner.ts',
  'src/tab-lookup': 'src/tab-lookup.ts',
  'src/tab-list': 'src/tab-list.ts',
  'src/activate-tab': 'src/activate-tab.ts',
  'src/close-tab': 'src/close-tab.ts',
  'src/load-probe': 'src/load-probe.ts',
  'src/wait-tabs': 'src/wait-tabs.ts',
  'src/wait-navigation': 'src/wait-navigation.ts',
  'src/wait-content': 'src/wait-content.ts',
  'src/scroll-page': 'src/scroll-page.ts',
  'src/scroller': 'src/scroller.ts',
  'src/actions/action-common': 'src/actions/action-common.ts',
  'src/actions/action-runner': 'src/actions/action-runner.ts',
  'src/actions/capture-screenshot': 'src/actions/capture-screenshot.ts',
  'src/actions/click-element': 'src/actions/click-element.ts',
  'src/actions/get-page-meta': 'src/actions/get-page-meta.ts',
  'src/actions/get-page-state': 'src/actions/get-page-state.ts',
  'src/actions/execute-script': 'src/actions/execute-script.ts',
  'src/actions/fetch-page': 'src/actions/fetch-page.ts',
  'src/main-world': 'src/main-world.ts',
  'src/content-bridge': 'src/content-bridge.ts',
  'src/dom-scanner': 'src/dom-scanner.ts',
  'src/dom-reader': 'src/dom-reader.ts',
  'src/service-worker': 'src/service-worker.ts',
  'src/offscreen': 'src/offscreen.ts',
  'popup/popup': 'popup/popup.ts',
  'actions/actions': 'actions/actions.ts',
  'options/options': 'options/options.ts',
  'dev/reload': 'dev/reload.ts',
};

const BUILD_OPTIONS = {
  absWorkingDir: ROOT,
  entryPoints: Object.fromEntries(
    Object.entries(ENTRIES).map(([out, src]) => [out, path.resolve(ROOT, src)]),
  ),
  outdir: OUT,
  bundle: true,
  format: 'iife',
  splitting: false,          // 关键：不能抽公共 chunk，content script 无法 import
  minify: false,             // 阶段①不开压缩：main-world 的 fetch 伪装依赖显式代码
  platform: 'browser',
  target: 'chrome114',
  logLevel: 'warning',
};

/** 复制 HTML/CSS/JSON/图片；.js 由 esbuild 负责，不能用源码覆盖产物 */
async function copyStatic() {
  await fs.mkdir(OUT, { recursive: true });
  async function walk(rel) {
    const from = path.join(SRC, rel);
    const entries = await fs.readdir(from, { withFileTypes: true });
    for (const ent of entries) {
      if (EXCLUDED_NAMES.has(ent.name)) continue;
      if (rel === '') {
        if (ent.isDirectory() ? !STATIC_DIRS.has(ent.name) : !STATIC_FILES.has(ent.name)) continue;
      }
      const childRel = path.join(rel, ent.name);
      const childFrom = path.join(SRC, childRel);
      if (ent.isDirectory()) {
        await fs.mkdir(path.join(OUT, childRel), { recursive: true });
        await walk(childRel);
        continue;
      }
      const ext = path.extname(ent.name).toLowerCase();
      if (ext === '.js' || ext === '.ts') continue;
      const to = path.join(OUT, childRel);
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(childFrom, to);
    }
  }
  await walk('');
}

/** dev 构建才加本地 http 源，生产 manifest 保持原样 */
async function patchDevManifest() {
  const file = path.join(OUT, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
  const csp = manifest.content_security_policy.extension_pages;
  manifest.content_security_policy.extension_pages = csp.replace(
    "connect-src 'self'",
    `connect-src 'self' http://127.0.0.1:${DEV_PORT}`,
  );
  await fs.writeFile(file, JSON.stringify(manifest, null, 2) + '\n');
}

async function zipOutput() {
  const manifest = JSON.parse(await fs.readFile(path.join(OUT, 'manifest.json'), 'utf8'));
  const zipPath = path.join(ROOT, 'dist', `pagetap-${manifest.version}.zip`);
  try { await fs.unlink(zipPath); } catch { /* first build */ }
  if (process.platform === 'win32') {
    const cmd = `Compress-Archive -Path '${OUT}\\*' -DestinationPath '${zipPath}' -Force`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', cmd], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr?.trim() || 'Compress-Archive failed');
  } else {
    const r = spawnSync('zip', ['-r', zipPath, '.'], { cwd: OUT, encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr?.trim() || 'zip failed');
  }
  console.log(`zip: ${zipPath}`);
}

let stamp = 0;
let buildOk = true;
let devServer;

function bump(ok) {
  buildOk = ok;
  stamp++;
  console.log(ok ? `build #${stamp} ready` : `build #${stamp} FAILED (stamp held)`);
}

function startStampServer() {
  devServer = http.createServer((req, res) => {
    res.setHeader('cache-control', 'no-store');
    if (req.url?.startsWith('/stamp')) {
      const body = JSON.stringify({ ok: buildOk, stamp, time: Date.now() });
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  devServer.unref();
  return new Promise((resolve) => devServer.listen(DEV_PORT, '127.0.0.1', resolve));
}

async function buildOnce() {
  await fs.rm(OUT, { recursive: true, force: true });
  await esbuild.build(BUILD_OPTIONS);
  await copyStatic();
  console.log(`built: ${OUT}`);
}

async function buildWatch() {
  const ctx = await esbuild.context({
    ...BUILD_OPTIONS,
    plugins: [{
      name: 'stamp-on-build',
      setup(build) {
        build.onEnd((result) => bump(result.errors.length === 0));
      },
    }],
  });
  await fs.rm(OUT, { recursive: true, force: true });
  await copyStatic();
  await patchDevManifest();
  await ctx.watch();
  await startStampServer();
  stamp = 1;
  console.log(`dev: http://127.0.0.1:${DEV_PORT}/stamp`);
  console.log('dev: 打开 chrome-extension://<扩展ID>/dev/reload.html 可自动重载');

  // 静态文件（HTML/CSS/manifest/图标）不走 esbuild：用轻量轮询检测变化。
  // 不用 fs.watch 是因为 Windows 上 recursive 事件不稳定，而这里只有十几个文件。
  async function snapshotStatic() {
    const out = new Map();
    async function walk(rel) {
      for (const ent of await fs.readdir(path.join(SRC, rel), { withFileTypes: true })) {
        if (EXCLUDED_NAMES.has(ent.name)) continue;
        if (rel === '') {
          if (ent.isDirectory() ? !STATIC_DIRS.has(ent.name) : !STATIC_FILES.has(ent.name)) continue;
        }
        const childRel = path.join(rel, ent.name);
        if (ent.isDirectory()) { await walk(childRel); continue; }
        const ext = path.extname(ent.name).toLowerCase();
        if (ext === '.js' || ext === '.ts') continue;
        const st = await fs.stat(path.join(SRC, childRel));
        out.set(childRel, `${st.mtimeMs}:${st.size}`);
      }
    }
    await walk('');
    return out;
  }
  let prevStatic = await snapshotStatic();
  const poll = setInterval(() => {
    void snapshotStatic().then(async (cur) => {
      let changed = false;
      for (const [k, v] of cur) if (prevStatic.get(k) !== v) changed = true;
      for (const k of prevStatic.keys()) if (!cur.has(k)) changed = true;
      prevStatic = cur;
      if (!changed) return;
      await copyStatic();
      await patchDevManifest();
      bump(buildOk);
    }).catch((e) => { buildOk = false; console.error(e.message); });
  }, 500);
  poll.unref();

  process.on('SIGINT', async () => {
    await ctx.dispose();
    devServer?.close();
    process.exit(0);
  });
}

try {
  if (WATCH) await buildWatch();
  else {
    await buildOnce();
    if (WANT_ZIP) await zipOutput();
  }
} catch (e) {
  process.stderr.write(`[build] ${e.stack || e.message || e}\n`);
  process.exit(1);
}
