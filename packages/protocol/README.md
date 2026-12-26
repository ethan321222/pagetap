# PageTap Wire Protocol

`@pagetap/protocol` 是 PageTap 扩展、接收端与 CLI 共用的**唯一协议契约**。
TypeScript 项目直接依赖该包；其他语言按本文与 `src/` 下的类型定义实现相同线格式。

协议按「每种语义一套机制」分四层，层与层之间不复用彼此的契约：

| 层 | 文件 | 机制 |
| --- | --- | --- |
| 服务层 | `src/service.ts`、`page.ts`、`tabs.ts`、`actions.ts` | 唯一的请求-响应：`ServiceCall` → `ServiceResult<T>`，22 个服务由 `ServiceSchemas` 单源声明 |
| 服务错误 | `src/errors.ts` | `ServiceError` 类层级、`ERROR_NAMES`、`serializeError` / `deserializeError` |
| 传输层 | `src/transport.ts` | 统一 `WsFrame` 信封、连接常量、入站守卫；不认识任何业务概念 |
| 事件流层 | `src/capture.ts` | 单向批量 `CaptureEvent` / `CaptureRecord`；无请求、响应或失败 |
| 配置层 | `src/config.ts` | 三端共享配置 schema 与通用默认值；静态参数，不进 wire |

## 1. 传输层

| 项 | 值 |
| --- | --- |
| 协议 | RFC 6455 WebSocket，仅 **127.0.0.1** |
| 默认地址 | `ws://127.0.0.1:17890/pagetap` |
| 鉴权 | 可选 token，扩展连接时拼到 query：`?token=<token>`；不匹配则握手阶段 401 |
| 帧 | UTF-8 JSON **text** 帧（opcode 0x1，可能分片） |
| 单消息上限 | 16 MiB |
| HTTP 入口 | `POST http://127.0.0.1:17890/call`，与 WS `call` 帧一一对称 |

所有帧只有一种形状：

```ts
type WsFrame =
  | { type: 'hello';       payload: HelloData }
  | { type: 'welcome';     payload: WelcomeData }
  | { type: 'ping';        payload: PingData }
  | { type: 'pong';        payload: PongData }
  | { type: 'event';       payload: CaptureEvent }
  | { type: 'call';        id: string; payload: ServiceCall }
  | { type: 'callResult';  id: string; payload: ServiceResult<unknown> };
```

## 2. 服务层（唯一请求-响应机制）

22 个服务（18 个浏览器能力 + 4 个接收端查询）全部声明在 `ServiceSchemas`，
每个服务只有 `{ request, data }`；信封与错误由协议包统一提供：

```ts
type ServiceCall<S extends ServiceName = ServiceName> = {
  [K in S]: { name: K; request: ServiceSchemas[K]['request'] };
}[S];

type ServiceResult<T> =
  | { ok: true;  data: T;                error?: never }
  | { ok: false; error: ServiceErrorWire; data?: never };
```

一次 `getTabList` 调用在三端的形态：

| 入口 | 请求 | 结果 |
| --- | --- | --- |
| HTTP | `POST /call` body = `{"name":"getTabList","request":{"url":"zhihu"}}` | `{"ok":true,"data":{"tabs":[...],"count":1}}` |
| WS | `{"type":"call","id":"c1","payload":{"name":"getTabList","request":{...}}}` | `{"type":"callResult","id":"c1","payload":{"ok":true,"data":{...}}}` |
| CLI | `pt tabs --url zhihu` → `ServiceCall<'getTabList'>` | `data` 渲染到 stdout |

`validateCall(input)` 是三端共用的唯一入站校验：按 `SERVICE_FIELD_SPECS` 验证字段、
拒绝未知字段、应用默认值。传输层故障在接收端边界归一化为 `ok:false` 的 `ServiceResult`。

## 3. 错误契约

进程内使用 `ServiceError` 子类（`instanceof` 判断），跨边界只传 `ServiceErrorWire`
纯对象（`{ name, message, tabId?, elapsedMs?, via?, timedOut?, details?, cause? }`）：

```ts
// 发送端
catch (e) { return { ok: false, error: serializeError(e) }; }

// 接收端
const err = deserializeError(reply.error);
if (err instanceof SelectorTimeoutError) { /* ... */ }
```

`name` 是唯一判别字段，错误名与子类由 `ERROR_NAMES` / `ERROR_CTORS` 单源派生。

## 4. 事件流层

采集是单向事件流：

```ts
{ type: 'event', payload: { records: CaptureRecord[] } }
```

`decision` / `rule` / `verdict` 是记录内的诊断数据，不是调用错误；
离线队列与重传属于传输可靠性，不进入事件契约。

## 5. 约定与边界

- **header key 一律小写**，值是原始字符串。
- 扩展**不重发请求、不用 CDP / debugger**；没有响应体的资源只有 URL 元信息。
- 服务层与事件流层互不嵌套；传输层不解释任何业务语义。
