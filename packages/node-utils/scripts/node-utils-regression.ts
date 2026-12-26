/**
 * @pagetap/node-utils 回归。
 *
 *   npm run test -w @pagetap/node-utils
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveDir, findPackageRoot, userDataDir, readLines, isPidAlive, rssMb, acquireLock, releaseLock,
  ensureLocalService, stopLocalService, servicePaths,
  listProcessesByCmd, listNamePids, listProcessTreePids, sumProcessCpu, sumProcessTreeCpu, killProcessTree,
  runLoopTask, createNotifier, createConfig,
} from '../src/index.js';

let pass = 0;
let fail = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    pass++;
    console.log(`PASS  ${name}`);
  } else {
    fail++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(here, '..');

check('resolveDir 绝对路径原样、相对路径拼接',
  resolveDir('/abs/out', '/root') === '/abs/out' &&
  resolveDir('data/out', '/root') === path.join('/root', 'data/out'));
check('findPackageRoot 从脚本位置向上找最近的 package.json',
  findPackageRoot(here) === pkgRoot && fs.existsSync(path.join(pkgRoot, 'package.json')));

const linesFile = path.join(os.tmpdir(), `pagetap-node-utils-${process.pid}-${Date.now()}.txt`);
try {
  fs.writeFileSync(linesFile, '  a  \r\n\n\t b \n', 'utf8');
  check('readLines trim 并按行读取、跳过空行',
    JSON.stringify(readLines(linesFile)) === JSON.stringify(['a', 'b']));
} finally {
  fs.rmSync(linesFile, { force: true });
}

check('isPidAlive 当前进程存活', isPidAlive(process.pid));
check('isPidAlive 不存在的 pid 返回 false', !isPidAlive(99999999));
check('rssMb 返回正数', rssMb() > 0);

// 平台 user data 目录
check('userDataDir Windows 用 LOCALAPPDATA',
  userDataDir({ appName: 'PageTap', platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, home: 'C:\\Users\\u' })
    === path.join('C:\\Users\\u\\AppData\\Local', 'PageTap'));
check('userDataDir Windows 缺 LOCALAPPDATA 时兜底 ~/AppData/Local',
  userDataDir({ appName: 'PageTap', platform: 'win32', env: {}, home: path.join('C:', 'Users', 'u') })
    === path.join('C:', 'Users', 'u', 'AppData', 'Local', 'PageTap'));
check('userDataDir macOS 用 Application Support',
  userDataDir({ appName: 'PageTap', platform: 'darwin', env: {}, home: '/Users/u' })
    === path.join('/Users/u', 'Library', 'Application Support', 'PageTap'));
check('userDataDir Linux 用 XDG_DATA_HOME 且应用名小写',
  userDataDir({ appName: 'PageTap', platform: 'linux', env: { XDG_DATA_HOME: '/data' }, home: '/home/u' })
    === path.join('/data', 'pagetap'));
check('userDataDir Linux 无 XDG_DATA_HOME 时兜底 ~/.local/share',
  userDataDir({ appName: 'PageTap', platform: 'linux', env: {}, home: '/home/u' })
    === path.join('/home/u', '.local', 'share', 'pagetap'));
check('userDataDir Linux 忽略相对 XDG_DATA_HOME',
  userDataDir({ appName: 'PageTap', platform: 'linux', env: { XDG_DATA_HOME: 'relative/dir' }, home: '/home/u' })
    === path.join('/home/u', '.local', 'share', 'pagetap'));

const lockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-lock-'));
const lockFile = path.join(lockDir, 'nested', 'run.lock');
try {
  acquireLock(lockFile, 'test');
  check('acquireLock 创建锁文件并写入当前 pid',
    fs.readFileSync(lockFile, 'utf8').trim() === String(process.pid));
  acquireLock(lockFile, 'test');
  check('acquireLock 同 pid 重复调用不报错', true);

  fs.writeFileSync(lockFile, '99999999');
  acquireLock(lockFile, 'test');
  check('acquireLock 接管死进程锁', fs.readFileSync(lockFile, 'utf8').trim() === String(process.pid));

  fs.writeFileSync(lockFile, '99999999');
  releaseLock(lockFile);
  check('releaseLock 不误删别人的锁', fs.existsSync(lockFile));

  fs.writeFileSync(lockFile, String(process.pid));
  releaseLock(lockFile);
  check('releaseLock 只删写着自己 pid 的锁', !fs.existsSync(lockFile));
} finally {
  fs.rmSync(lockDir, { recursive: true, force: true });
}

// Windows 进程族
if (process.platform === 'win32') {
  check('listProcessTreePids 包含自身', listProcessTreePids(process.pid).includes(process.pid));
  check('listNamePids 找到当前 node 进程', listNamePids('node.exe').includes(process.pid));
  const cpu = sumProcessCpu([process.pid]);
  check('sumProcessCpu 返回非负数或 null', cpu === null || cpu >= 0);
  check('sumProcessTreeCpu 覆盖子树', (sumProcessTreeCpu(process.pid) ?? 0) >= 0);
  check('killProcessTree 杀不存在的 pid 返回 false', killProcessTree(99999999) === false);
} else {
  console.log('SKIP  Windows 进程工具（非 Windows 平台）');
}

// 断点续跑循环
{
  const ran: string[] = [];
  const loop = runLoopTask([{ id: 'a' }, { id: 'b' }, { id: 'c' }], {
    doWork: (item) => { ran.push(item.id); return 'done'; },
  });
  loop.start();
  const r = await loop.get();
  check('runLoopTask 顺序跑完并写状态',
    ran.join(',') === 'a,b,c' && r.ran === 3 && r.remaining === 0 && loop.ctx.state.get('b') === 'done');
}
{
  const ran: string[] = [];
  const loop = runLoopTask([{ id: 'a' }, { id: 'b' }], {
    skip: (item) => item.id === 'a',
    doWork: (item) => { ran.push(item.id); },
  });
  loop.start();
  const r = await loop.get();
  check('runLoopTask skip 断点续跑', r.skipped === 1 && r.ran === 1 && ran.join(',') === 'b');
}

// 事件通知
{
  const eventsFile = path.join(os.tmpdir(), `pagetap-notify-${process.pid}-${Date.now()}.jsonl`);
  try {
    const notify = createNotifier({ eventsFile, popup: false });
    notify('done', '标题', '正文');
    const line = JSON.parse(fs.readFileSync(eventsFile, 'utf8').trim());
    check('createNotifier 写事件流水且不弹窗', line.kind === 'done' && line.title === '标题' && line.msg === '正文');
  } finally {
    fs.rmSync(eventsFile, { force: true });
  }
}
check('createNotifier 无 eventsFile 也不抛',
  (() => { createNotifier({ popup: false })('warn', 't', 'm'); return true; })());

// 通用配置热加载
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-config-'));
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), '{"a":1}', 'utf8');
    const cfg = createConfig<{ a: number }>({ dir, files: ['config.json'] });
    check('createConfig 读配置', cfg.get().a === 1 && cfg.file.endsWith('config.json'));
    fs.writeFileSync(path.join(dir, 'config.json'), '{"a":2}', 'utf8');
    cfg.reset();
    check('createConfig 重读配置', cfg.get().a === 2);
    let bad = false;
    try { createConfig({ dir, files: ['missing.json'] }).load(); } catch { bad = true; }
    check('createConfig 解析失败抛错', bad);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ── 本地服务托管：探活 → detached 拉起 → 就绪；按 pid 停止 ──────────────
async function freeTcpPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

const httpProbe = (url: string) => async (timeoutMs: number): Promise<boolean> => {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
};

{
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-svc-'));
  const layout = { name: 'svc', stateDir };
  const paths = servicePaths(layout);
  const port = await freeTcpPort();
  const url = `http://127.0.0.1:${port}/`;
  const probe = httpProbe(url);
  // 一个最小 HTTP 服务；-e 下 process.argv[1] 就是第一个附加参数
  const script = "require('node:http').createServer((q,s)=>s.end('ok')).listen(Number(process.argv[1]),'127.0.0.1')";
  try {
    const started = await ensureLocalService({
      ...layout, probe, command: process.execPath, args: ['-e', script, String(port)],
      readyTimeoutMs: 8000, pollIntervalMs: 50,
    });
    check('ensureLocalService 探活失败后拉起并就绪', started.status === 'started' && typeof started.pid === 'number');
    check('ensureLocalService 写 pid 文件并真的能探活',
      started.pid !== undefined && isPidAlive(started.pid) && fs.readFileSync(paths.pidFile, 'utf8').trim() === String(started.pid));

    const again = await ensureLocalService({ ...layout, probe, command: process.execPath, args: ['-e', script, String(port)] });
    check('ensureLocalService 已在跑时返回 already-ready 且不重复拉起',
      again.status === 'already-ready' && again.pid === started.pid);

    const stopped = await stopLocalService(layout);
    check('stopLocalService 停掉进程并清理 pid 文件',
      stopped.status === 'stopped' && stopped.pid === started.pid && !fs.existsSync(paths.pidFile) && !isPidAlive(started.pid ?? 0));
    check('stopLocalService 停掉后探活为 false', !(await probe(300)));

    const stoppedAgain = await stopLocalService(layout);
    check('stopLocalService 再停一次返回 not-running', stoppedAgain.status === 'not-running');

    // 探活已就绪：不拉起任何进程
    const ready = await ensureLocalService({
      ...layout, name: 'svc-ready', probe: async () => true,
      command: 'definitely-not-a-real-command', args: [],
    });
    check('ensureLocalService 探活为真时不拉起（不依赖命令可执行）', ready.status === 'already-ready');

    // 拉不起来（命令不存在）：不抛异常，超时报 failed
    const failed = await ensureLocalService({
      ...layout, name: 'svc-fail', probe: async () => false,
      command: 'definitely-not-a-real-command', args: [],
      readyTimeoutMs: 300, probeTimeoutMs: 50, pollIntervalMs: 50,
    });
    check('ensureLocalService 拉不起来时收敛为 failed 而非抛错', failed.status === 'failed' && typeof failed.detail === 'string');
  } finally {
    // 兜底：别把测试子进程留在机器上
    await stopLocalService(layout);
    await stopLocalService({ ...layout, name: 'svc-ready' });
    await stopLocalService({ ...layout, name: 'svc-fail' });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

// ── 优雅停止：先 POST /shutdown 让服务自己退出，不走强制终止 ──────────────
{
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pagetap-svc-grace-'));
  const layout = { name: 'svc-grace', stateDir };
  const paths = servicePaths(layout);
  const port = await freeTcpPort();
  const url = `http://127.0.0.1:${port}/`;
  const marker = path.join(stateDir, 'graceful.marker');
  const script = [
    "const http=require('node:http'),fs=require('node:fs');",
    "const [port,marker]=process.argv.slice(1);",
    "const s=http.createServer((q,r)=>{",
    "  if(q.url==='/shutdown'&&q.method==='POST'){fs.writeFileSync(marker,'graceful');r.end('ok');setTimeout(()=>process.exit(0),10);return;}",
    "  r.end('ok');});",
    "s.listen(Number(port),'127.0.0.1');",
  ].join('');
  try {
    const started = await ensureLocalService({
      ...layout, probe: httpProbe(url), command: process.execPath,
      args: ['-e', script, String(port), marker],
      readyTimeoutMs: 8000, pollIntervalMs: 50,
    });
    check('优雅停止用例：服务已拉起', started.status === 'started' && typeof started.pid === 'number');
    const stopped = await stopLocalService({
      ...layout,
      requestStop: async () => {
        const res = await fetch(url + 'shutdown', { method: 'POST', signal: AbortSignal.timeout(1500) });
        return res.ok;
      },
    });
    check('stopLocalService 走 requestStop 优雅停止并清理 pid 文件',
      stopped.status === 'stopped' && stopped.pid === started.pid && !fs.existsSync(paths.pidFile) && !isPidAlive(started.pid ?? 0));
    check('优雅停止由服务自己退出（不是被强制终止）', fs.existsSync(marker));
  } finally {
    await stopLocalService(layout);
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

console.log(`结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
