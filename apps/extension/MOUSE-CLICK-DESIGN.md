# PageTap 鼠标点击方案设计

> 目的：抓取时需要点击「加载更多 / 下一页 / 展开」等按钮，要求 `click` 事件 `isTrusted=true`，同时不引入 CDP 痕迹。
> 状态：方案讨论完成，尚未写入扩展代码。实测基于本机 Chrome `157.0.0.0`，验证页见 `test/istrusted-demo.html`。

---

## 1. 结论先行

| 问题 | 结论 |
| --- | --- |
| JS 层能把 `isTrusted` 改成 `true` 吗 | **不能**。Chrome 里它是事件实例的自有、不可配置 getter，连表面值都改不了 |
| 手机模式能让脚本点击变 trusted 吗 | **不能**。设备模拟只改 UA / 视口 / 输入形式，不改「谁派发事件」 |
| 那怎么拿到 `isTrusted=true` | 让输入从浏览器内核的输入路径进来：真人、OS 注入、CDP `Input.*`、Electron `sendInputEvent`、`adb input tap` |
| 推荐顺序 | **先探测定级 → 不查就直接 `el.click()` → 查就上 OS 注入** |
| 滚动怎么办 | 不用点击：`ISOLATED` 里 `window.scrollBy()`，`scroll` 事件天然 trusted |

---

## 2. 硬约束核对

| 约束 | 各路径影响 |
| --- | --- |
| ❌ 不用 `chrome.debugger` | OS 注入 / `el.click()` / 滚动均不触碰；CDP 与 debugger 路径直接排除 |
| ❌ 不主动重发请求 | 所有点击路径触发的都是页面自己发的请求，不重发、不改包 |
| ❌ 不碰 CDP | OS 注入、`el.click()`、滚动不碰；Electron `sendInputEvent` 底层同一条 Blink 输入路径，算擦边 |
| ✅ 纯被动监听 | **所有点击路径都会破这一条** —— 必须默认关闭 + 独立开关 + token + 审计日志 |

---

## 3. 判据：isTrusted 到底是什么

判据不是「有没有真人」，而是**「事件是不是由用户代理（UA）派发的」**。

| 能给 `true` 的情况 | 不需要真人 |
| --- | --- |
| UA 生命周期：`DOMContentLoaded` / `load` / `visibilitychange` / `pageshow` 等 | ✅ |
| 脚本调 DOM 方法但由 UA 派发：`focus()` → focus、`scrollBy()` / 改 `scrollTop` → scroll、`postMessage` → message | ✅ |
| 系统输入注入：OS `SendInput` / 虚拟 HID / `adb input tap` / CDP `Input.*` / Electron `sendInputEvent` | ✅ |
| 真人操作 | — |

**恒为 `false`**：`EventTarget.dispatchEvent()` 派发的一切（含补齐序列）、`el.click()`。跨 realm 不改变事件来源，ISOLATED world 派发一样是 false。

### 3.1 Chrome 157 实测（推翻早期判断）

| 实测项 | 结果 |
| --- | --- |
| `isTrusted` 所在位置 | **每个 Event 实例的自有 accessor**；`Event.prototype` 上没有 |
| descriptor | `configurable: false`, `enumerable: true`, 有 getter |
| `Object.defineProperty(e,'isTrusted',{value:true})` | `TypeError: Cannot redefine property: isTrusted` |
| 污染 `Event.prototype.isTrusted` | 新建事件仍是 `false`（实例自有 getter 遮蔽原型） |
| 真点击 / 触摸 tap | `true`，`detail=1`，坐标真实，自有 descriptor 不可配置 |

**结论**：早期设想的「B 档补齐序列 + 覆盖 `isTrusted`」在 Chrome 上不成立 —— 连表面判断都过不了，`isTrusted` 这一项只能靠真实输入路径。

**附带影响**：以前给的 getter 探针（`Object.defineProperty(Event.prototype,'isTrusted', {get(){...}})`）在 Chrome 157 上**完全无效**。定级改用差分实验 + 静态搜索 + 看风控上报请求（见第 5 节）。

---

## 4. 路径总览

| # | 路径 | `isTrusted` | 网页侧检测面 | 成本 | 适用 |
| --- | --- | --- | --- | --- | --- |
| A | 等价原生行为（导航 / form / CSS toggle） | 不适用 | 0 | 低 | **已排除**：不是每个按钮都有等价行为 |
| B | `el.click()` / `dispatchEvent` 补齐序列 | **false** | 低（站点不查时 0） | 极低 | **首选试探**：多数普通按钮命中 |
| B+ | 覆盖 `isTrusted` / 污染原型 | **false** | 反而更大 | 低 | **已排除**：Chrome 157 实测无效 |
| **D** | **OS 级输入注入** | **true** | 0 | 中高 | **强检测站点的正式方案** |
| E | Electron `sendInputEvent` | true | 高（换掉浏览器身份） | 中 | 独立抓取实例，不沿用日常登录态 |
| F | CDP `Input.dispatchMouseEvent` / `chrome.debugger` | true | 高 | 中 | **硬约束禁止** |
| G | 人在回路（提示后你自己点） | true | 0 | 极低 | 点击次数少 / 调试期 |
| H | 硬件 HID（USB 虚拟鼠标） | true | 0 | 高 | 极端对抗，软件层 OS 注入已够 |
| — | 手机模式（DevTools 设备模拟） | **不改变判据** | 增加触摸指纹不一致 | 低 | 只是输入形式，不是独立路径 |

---

## 5. 先探测定级（必做第一步）

**不要一开始就上重装备。** 用差分实验看目标站点到底查不查：

```js
// Console（上下文选 top），每级之间刷新页面，保证按钮状态一致
document.querySelector('.load-more').click()          // L0：裸 click
// L1：dispatchEvent(new MouseEvent('click'))
// L2：pointermove → pointerover → pointerdown → mousedown
//     → pointerup → mouseup → click，带真实 clientX/Y、detail=1
```

| 结果 | 结论 | 走哪档 |
| --- | --- | --- |
| L0 就成功 | 完全不查 | **B 档裸 `click()`**，到此为止 |
| L0 挂、L2 成功 | 查序列 / 坐标，不查 trusted | B 档补齐序列 |
| L2 也挂 | 查 trusted 或有服务端风控 | **D 档 OS 注入** |
| 真人点也挂 | 不是反爬（登录态 / 参数 / 按钮状态） | 别误判 |

辅助证据：
1. DevTools `Ctrl+Shift+F` 搜 `isTrusted`、`getOwnPropertyDescriptor(Event.prototype`、`coalesced`、`sensor`、`risk`。
2. Network 筛 `collect` / `fp` / `behavior` 请求 —— 服务端检测前端探不出来。
3. **要用实际抓取节奏测**：低频不查、高频才查是常见分级策略。

---

## 6. 各路径细节

### A. 等价原生行为 —— 已排除

只覆盖三类：`<a href>` 导航、原生 form submit、纯 CSS 折叠。React / Vue 的 handler 挂在 fiber props 上、闭包持有页码 state，改 class 不会触发 `setState`；直接调底层接口等于主动发请求（撞硬约束）。作为「碰巧能识别时的优化」可以，作为方案不成立。

### B. 浏览器内合成 —— 首选试探

`el.click()` 在 ISOLATED world 一行搞定，不用进 MAIN world、不用新权限。页面 `onClick`（含 React 事件委托）**会触发**，功能通常正常；浏览器默认行为（`<a>` 导航、checkbox、form submit）也会执行。

实测 6 项风控检测：`el.click()` / 单 dispatch = **3/6**，补齐序列 + 坐标 = **4/6**；真人 / 系统输入 = **6/6**。

> 注意：`navigator.userActivation.isActive` 是页面级约 5 秒窗口，不是事件属性。真人刚点过别处时脚本事件会「蹭到」true —— 连续实验静置几秒再测。

### D. OS 级输入注入 —— 强检测站点正式方案

链路：

```
POST /click → 服务端 → locate(selector) → 扩展回传坐标 + 上下文
           → 坐标换算 → OS SendInput（带轨迹）→ 回传结果
```

服务端 `child_process` 调 PowerShell `Add-Type`（`user32.dll` 的 `SendInput` / `SetCursorPos` / `SetForegroundWindow`）或 Python `ctypes` 写 `mouse.py`，不引入 npm 包，两个入口结构不变。

四个绕不开的坑：

| 坑 | 具体 | 缓解 |
| --- | --- | --- |
| 焦点 / Z 序 | OS 点击落在屏幕最上层窗口，会抢鼠标抢焦点 | 独立 `--user-data-dir` 的 Chrome 实例，固定窗口位置 |
| **坐标换算**（最易翻车） | `getBoundingClientRect()` 是 CSS 视口坐标；OS 要物理像素。中间隔标签栏 + 地址栏高度、`devicePixelRatio`、Windows 125%/150% 缩放、页面缩放、多显示器负坐标、**iframe 每层偏移** | 一次性标定：`event.screenX/Y` 与 rect 的偏差算固定 offset；注入进程声明 Per-Monitor DPI aware |
| 权限隔离 | Windows UIPI：低完整性进程不能向高完整性窗口注入（Chrome 以管理员跑就失败）；锁屏 / 远程桌面断开 / Session 0 收不到桌面输入 | 同用户会话、同等完整性级别，别做成 Windows 服务 |
| 轨迹特征 | 瞬移 + 无 pointermove + 精确间隔，行为生物特征 SDK 看得出来 | 贝塞尔轨迹 + 抖动 + 随机停顿，逐点相对移动，别一次 `SetCursorPos` 跳过去 |

**必须闭环**：`locate → 换算 → 注入 → 回传`。别用缓存坐标 —— 动画、懒加载、sticky header 都会让坐标失效。元素不在视口先滚进去，被遮挡用 `elementFromPoint` 反查。

### E. Electron `sendInputEvent`

主进程直接往渲染进程注入 Chromium 输入事件（`RenderWidgetHost` 路径，和 CDP 同源），trusted=true，不需要端口 / debugger / webdriver。

```js
const { x, y } = await win.webContents.executeJavaScript(
  `(() => { const r = document.querySelector('${sel}').getBoundingClientRect();
     return { x: r.left + r.width/2, y: r.top + r.height/2 }; })()`
);
win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
win.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
win.webContents.sendInputEvent({ type: 'mouseUp',   x, y, button: 'left', clickCount: 1 });
```

消掉了 OS 注入的焦点 / 坐标换算 / DPI / UIPI 四个坑，仍需自己做轨迹。

代价是**换掉整个浏览器身份**：UA 带 `Electron/…`、`window.chrome` 缺失、preload 可能残留 `require`、全新 profile 要重登所有站点。`isTrusted=false` 只是「这次点击可疑」，Electron 身份是「这个客户端不是正常浏览器」，归类更直接。

另外**现有扩展搬不过去**：Electron 官方明确只支持 Chrome 扩展的 subset，manifest keys 里是 `background (Manifest V2)`，不支持我们依赖的 MV3 service worker + offscreen document。要迁就得改成 preload 注入 MAIN world hook + 主进程直接连 WebSocket，等于换载体重写。

### F. CDP / `chrome.debugger`

`Input.dispatchMouseEvent` 给真 trusted，但引入 `navigator.webdriver === true`、`--remote-debugging-port`、地址栏「正受到自动测试软件的控制」提示、`Runtime.enable` 可被页面检测。**两条硬约束直接禁止**，仅作对照。

### G / H. 人在回路 / 硬件 HID

人在回路：扩展检测到需要点击时提示，你自己点 —— trusted、零检测面、零成本，适合次数少或调试期。
硬件 HID：USB 虚拟鼠标，软件层 OS 注入已经够，再往下是过度工程。

---

## 7. 滚动：单独走，不需要点击

滚动是**所有控制动作里最干净的一个**：`scroll` 事件由浏览器自己生成，`window.scrollBy()` 产生的 scroll 事件 `isTrusted` 和真人滚轮一样是 `true`。和 `el.click()` 完全不同。

```
POST /scroll → WS 下行帧 → offscreen → service worker
             → chrome.tabs.sendMessage → ISOLATED content script
             → window.scrollBy({top, behavior:'smooth'})
```

ISOLATED world 共享 DOM，直接调滚动 API 即可 —— 不注入脚本、不派发事件、不进 MAIN、不改 window、不新增检测面。参数建议：

| 参数 | 建议 |
| --- | --- |
| 间隔 | 随机抖动 800–2500ms，别固定定时器 |
| 步长 | 视口高度 ±15% 随机 |
| 速度曲线 | 原生 `behavior:'smooth'`，让浏览器插值 |
| 停止条件 | `scrollHeight` / 新节点连续 2–3 次无变化 |
| 可见性 | 只在 `visibilityState === 'visible'` 时滚 |
| 上限 | 单次 ≤50 次或设总时长 |

**明确不要做**：`dispatchEvent(new WheelEvent(...))`（`isTrusted=false`，等于举手）、插 `<script>`、暴露任意 eval 入口、伪造 UA / 指纹。

---

## 8. 推荐的统一接口形态

不建议暴露任意 JS 字符串入口（本机任意进程可在任意网页执行 JS，等于 RCE）。改成参数化固定动作表：

```
POST /scroll    → ISOLATED 直接 window.scrollBy
POST /elements  → 列出候选可点元素（文本 / selector / rect）
POST /click     → locate(selector) → 坐标换算 → OS 注入带轨迹点击
POST /locate    → 只回坐标与上下文，供外部注入器使用
```

安全条件：默认关闭、强制 token、域名白名单、全程审计日志。扩展端始终只读 DOM + 上报，采集链路完全不动。

---

## 9. 验证证据

验证页：本仓 `pagetap/test/istrusted-demo.html`（相对仓库根目录）

| 实验 | 6 项检测通过 | 关键观察 |
| --- | --- | --- |
| L0 `el.click()` | 3/6 | 表面 / 真值均 false |
| L1 单个 dispatch click | 3/6 | 同上 |
| L2 补齐序列 + 坐标 | 4/6 | trusted 两项仍 false |
| L3 尝试覆盖 `isTrusted` | 4/6 | `FAILED — Cannot redefine property: isTrusted` |
| 污染 `Event.prototype` | 3/6 | 新建事件依旧 false |
| T1 合成 TouchEvent | 无 click | 浏览器不生成兼容 click |
| U1 `focus()` / U2 scroll / U3 postMessage | 对应事件 true | UA 派发，但不是 click |
| 真人点击 / 触摸 tap | **6/6** | 唯一全过路径 |

验证方式：内嵌 JS 语法通过；Playwright 驱动真实 Chrome 跑完全部分级，无 JS 错误。

---

## 10. 最终判断

没有任何客户端方案能保证不被风控识别 —— 服务端还看账号、IP、请求序列、访问频率和内容相关性，本文只解决浏览器侧的事件痕迹。

- **多数站点**：探测后停在 B 档裸 `click()`，零 OS 复杂度。
- **强检测站点**：D 档 OS 注入，放在独立桌面会话，不影响正常使用电脑。
- **滚动需求**：始终走 ISOLATED `scrollBy`，不进点击链路。
- **Electron / CDP**：各 solves 一个子集问题，但代价是换掉浏览器身份或违反硬约束，不作为主线。

实现顺序建议：`探测定级 → 滚动 → 静默模式 → 最小 OS 注入验证 → 坐标闭环`。
