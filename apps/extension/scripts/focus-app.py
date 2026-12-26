#!/usr/bin/env python3
"""将目标应用/窗口唤醒到系统前台（Windows + macOS，零第三方依赖）。

背景：PageTap 的 activateTab 只管浏览器内部标签；Windows 前台锁定下 Chrome
窗口仍可能压在别的应用后面，目标页 visibilityState 保持 hidden，依赖
IntersectionObserver 的懒加载不会触发。本脚本补上 OS 层这一跳，供采集流程
与人工排障调用。

用法：
  python focus-app.py --pid 17036
  python focus-app.py --title "My Browser"
  python focus-app.py --app chrome
  python focus-app.py --app "Google Chrome" --retries 3 --interval 500 --json

匹配优先级：--pid > --title > --app。
--app 在 Windows 上按进程名匹配（chrome / msedge / firefox），在 macOS 上按
应用名匹配（Google Chrome / Safari / Firefox）。
输出：默认一行中文摘要；--json 输出结构化 JSON。
退出码：0 = 前台窗口确已匹配目标，1 = 未找到或未能前台化。
"""

import argparse
import ctypes
import json
import os
import platform
import subprocess
import sys
import time
from ctypes import wintypes

# 常见浏览器别名：让 --app chrome 在两个平台都能用。
APP_ALIASES = {
    "chrome": {"win": "chrome.exe", "mac": "Google Chrome"},
    "google chrome": {"win": "chrome.exe", "mac": "Google Chrome"},
    "msedge": {"win": "msedge.exe", "mac": "Microsoft Edge"},
    "edge": {"win": "msedge.exe", "mac": "Microsoft Edge"},
    "firefox": {"win": "firefox.exe", "mac": "Firefox"},
    "safari": {"win": "safari.exe", "mac": "Safari"},
}


def resolve_app(app: str, system: str) -> str:
    """把 --app 的别名规范化成当前平台的进程名 / 应用名。"""
    key = app.strip().lower()
    alias = APP_ALIASES.get(key)
    if alias:
        return alias[system]
    if system == "win" and not key.endswith(".exe"):
        return key + ".exe"
    return app


# ─────────────────────────────── Windows（ctypes + Win32 API）────────────────

def win32_setup():
    """配置 user32 函数签名，避免 64 位句柄截断。"""
    u = ctypes.windll.user32
    WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    u.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
    u.EnumWindows.restype = wintypes.BOOL
    u.IsWindowVisible.argtypes = [wintypes.HWND]
    u.IsIconic.argtypes = [wintypes.HWND]
    u.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    u.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u.GetWindowTextW.restype = ctypes.c_int
    u.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    u.GetWindowThreadProcessId.restype = wintypes.DWORD
    u.GetForegroundWindow.restype = wintypes.HWND
    ctypes.windll.kernel32.GetCurrentThreadId.restype = wintypes.DWORD
    u.AttachThreadInput.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.BOOL]
    u.BringWindowToTop.argtypes = [wintypes.HWND]
    u.SetForegroundWindow.argtypes = [wintypes.HWND]
    u.SetActiveWindow.argtypes = [wintypes.HWND]
    u.SetFocus.argtypes = [wintypes.HWND]
    u.AllowSetForegroundWindow.argtypes = [wintypes.DWORD]
    u.keybd_event.argtypes = [ctypes.c_ubyte, ctypes.c_ubyte, wintypes.DWORD, ctypes.c_size_t]
    return u, WNDENUMPROC


def window_text(u, hwnd) -> str:
    buf = ctypes.create_unicode_buffer(1024)
    u.GetWindowTextW(hwnd, buf, 1024)
    return buf.value


def window_pid(u, hwnd) -> int:
    pid = wintypes.DWORD()
    u.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    return pid.value


def image_names_by_pid() -> dict:
    """用系统自带 tasklist 建立 pid -> 进程名映射，避免 OpenProcess 权限问题。"""
    try:
        out = subprocess.check_output(
            ["tasklist", "/FO", "CSV", "/NH"], text=True, errors="ignore", timeout=10
        )
    except Exception:
        return {}
    import csv
    import io
    names = {}
    for row in csv.reader(io.StringIO(out)):
        if len(row) >= 2 and row[1].strip().isdigit():
            names[int(row[1].strip())] = row[0].strip().lower()
    return names


def enum_windows(u, WNDENUMPROC):
    """收集顶层可见、非空标题、非 0 尺寸的窗口。"""
    found = []

    def cb(hwnd, _):
        if not u.IsWindowVisible(hwnd):
            return True
        title = window_text(u, hwnd)
        if not title:
            return True
        rect = wintypes.RECT()
        if ctypes.windll.user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            if rect.right - rect.left <= 0 or rect.bottom - rect.top <= 0:
                return True
        found.append((hwnd, window_pid(u, hwnd), title))
        return True

    u.EnumWindows(WNDENUMPROC(cb), 0)
    return found


def windows_match(u, WNDENUMPROC, args, app_name: str):
    """按 pid / title / app 选出一个目标窗口，返回 (hwnd, pid, title)。"""
    wins = enum_windows(u, WNDENUMPROC)
    images = image_names_by_pid() if args.app else {}
    for hwnd, pid, title in wins:
        if args.pid is not None and pid != args.pid:
            continue
        if args.title and args.title.lower() not in title.lower():
            continue
        if app_name:
            img = images.get(pid, "")
            if img != app_name.lower() and not img.startswith(app_name.lower().removesuffix(".exe")):
                continue
        return (hwnd, pid, title)
    return None


def windows_is_foreground(u, target, args, app_name: str) -> bool:
    fg = u.GetForegroundWindow()
    fg_pid = window_pid(u, fg)
    fg_title = window_text(u, fg)
    if args.pid is not None:
        return fg_pid == args.pid
    if args.title:
        return args.title.lower() in fg_title.lower()
    if app_name:
        return image_names_by_pid().get(fg_pid, "") == app_name.lower()
    return False


def windows_raise(u, hwnd) -> None:
    """绕过 Windows 前台锁定：恢复窗口 + Alt 轻击 + AttachThreadInput + SetForegroundWindow。"""
    if u.IsIconic(hwnd):
        u.ShowWindow(hwnd, 9)  # SW_RESTORE
    u.AllowSetForegroundWindow(0xFFFFFFFF)  # ASFW_ANY
    # 轻击 Alt 解除前台锁（无实际菜单副作用），是 SetForegroundWindow 的经典兜底。
    u.keybd_event(0x12, 0, 0, 0)            # VK_MENU down
    u.keybd_event(0x12, 0, 2, 0)            # KEYEVENTF_KEYUP

    fg = u.GetForegroundWindow()
    cur_tid = ctypes.windll.kernel32.GetCurrentThreadId()
    fg_tid = u.GetWindowThreadProcessId(fg, None)
    tgt_tid = u.GetWindowThreadProcessId(hwnd, None)
    attached = []
    try:
        for tid in {fg_tid, tgt_tid}:
            if tid and tid != cur_tid and u.AttachThreadInput(cur_tid, tid, True):
                attached.append(tid)
        u.BringWindowToTop(hwnd)
        u.SetForegroundWindow(hwnd)
        u.SetActiveWindow(hwnd)
        u.SetFocus(hwnd)
    finally:
        for tid in attached:
            u.AttachThreadInput(cur_tid, tid, False)


def focus_windows(args, app_name: str) -> dict:
    u, WNDENUMPROC = win32_setup()
    target = windows_match(u, WNDENUMPROC, args, app_name)
    if not target:
        return {"ok": False, "platform": "win32", "reason": "未找到匹配窗口"}
    hwnd, pid, title = target
    for i in range(args.retries):
        windows_raise(u, hwnd)
        if windows_is_foreground(u, target, args, app_name):
            return {"ok": True, "platform": "win32", "pid": pid, "title": title, "attempts": i + 1}
        time.sleep(args.interval / 1000)
    fg = u.GetForegroundWindow()
    return {
        "ok": False, "platform": "win32", "pid": pid, "title": title,
        "foregroundPid": window_pid(u, fg), "foregroundTitle": window_text(u, fg),
        "reason": "前台化未生效（Windows 前台锁定或未授权）"
    }


# ─────────────────────────────── macOS（osascript）───────────────────────────

def osa(script: str) -> str:
    """执行 AppleScript，返回 stdout；失败时抛出带中文提示的异常。"""
    try:
        return subprocess.check_output(
            ["osascript", "-e", script], text=True, stderr=subprocess.PIPE, timeout=15
        ).strip()
    except subprocess.CalledProcessError as e:
        msg = (e.stderr or "").strip()
        if "not authorized" in msg.lower() or "assistive" in msg.lower():
            raise RuntimeError(
                "macOS 辅助功能权限不足：系统设置 → 隐私与安全性 → 辅助功能，"
                "为终端/调用进程授权后重试"
            ) from e
        raise RuntimeError(msg or "osascript 执行失败") from e


def esc(s: str) -> str:
    """AppleScript 字符串转义。"""
    return s.replace("\\", "\\\\").replace('"', '\\"')


def focus_macos(args, app_name: str) -> dict:
    if not args.pid and not args.title and not app_name:
        return {"ok": False, "platform": "darwin", "reason": "缺少匹配条件"}
    try:
        if args.pid is not None:
            script = (
                'tell application "System Events" to set frontmost of '
                f'(first process whose unix id is {int(args.pid)}) to true'
            )
            osa(script)
        elif args.title:
            script = (
                'tell application "System Events"\n'
                '  repeat with p in processes\n'
                '    repeat with w in windows of p\n'
                f'      if (name of w as text) contains "{esc(args.title)}" then\n'
                '        set frontmost of p to true\n'
                '        perform action "AXRaise" of w\n'
                '        return (unix id of p) as text\n'
                '      end if\n'
                '    end repeat\n'
                '  end repeat\n'
                '  error "未找到匹配窗口"\n'
                'end tell'
            )
            osa(script)
        else:
            osa(f'tell application "{esc(app_name)}" to activate')

        for i in range(args.retries):
            fg_pid = int(osa('tell application "System Events" to get unix id of first process whose frontmost is true'))
            if args.pid is not None and fg_pid == args.pid:
                return {"ok": True, "platform": "darwin", "pid": fg_pid, "attempts": i + 1}
            if args.title:
                title = osa('tell application "System Events" to get name of first window of (first process whose frontmost is true)')
                if args.title.lower() in title.lower():
                    return {"ok": True, "platform": "darwin", "pid": fg_pid, "title": title, "attempts": i + 1}
            if not args.pid and not args.title:
                return {"ok": True, "platform": "darwin", "pid": fg_pid, "app": app_name, "attempts": i + 1}
            time.sleep(args.interval / 1000)
        return {"ok": False, "platform": "darwin", "foregroundPid": fg_pid, "reason": "前台化未生效"}
    except (OSError, RuntimeError, ValueError) as e:
        return {"ok": False, "platform": "darwin", "reason": str(e)}


def main() -> int:
    p = argparse.ArgumentParser(description="将目标应用/窗口唤醒到系统前台（Windows + macOS）")
    p.add_argument("--pid", type=int, help="目标进程 PID（最精确）")
    p.add_argument("--title", help="窗口标题子串匹配")
    p.add_argument("--app", help="进程名 / 应用名（如 chrome、Google Chrome）")
    p.add_argument("--retries", type=int, default=3, help="前台化校验重试次数（默认 3）")
    p.add_argument("--interval", type=int, default=400, help="重试间隔毫秒（默认 400）")
    p.add_argument("--json", action="store_true", help="输出 JSON")
    args = p.parse_args()

    if args.pid is None and not args.title and not args.app:
        p.error("至少提供 --pid、--title 或 --app 之一")

    system = "win" if platform.system() == "Windows" else "mac"
    app_name = resolve_app(args.app, system) if args.app else ""
    if platform.system() == "Windows":
        result = focus_windows(args, app_name)
    elif platform.system() == "Darwin":
        result = focus_macos(args, app_name)
    else:
        result = {"ok": False, "platform": platform.system().lower(), "reason": "仅支持 Windows 与 macOS"}

    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    elif result["ok"]:
        label = result.get("title") or result.get("app") or result.get("pid")
        print(f"前台化成功：pid={result.get('pid')} {label}")
    else:
        print(f"前台化失败：{result.get('reason')}", file=sys.stderr)
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
