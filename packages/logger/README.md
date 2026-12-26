# @pagetap/logger

统一文件日志：**按日轮转落盘 + 可选控制台双写**，用于长跑任务的事后排查（第几批、滚到哪、为什么停）——console 输出随终端消失就没了，这里全留痕。

## 定位

```
@pagetap/node-utils  (resolveDir —— 相对/绝对路径解析)
        ▲
@pagetap/logger      (log4js 封装：幂等 init、按日轮转、退出刷盘)
        ▲
apps / 业务系统       (注入 dir / level / console / keepDays / name)
```

- 本包是 `@pagetap/*` 中**唯一带第三方依赖**的包（`log4js`），轮转与压缩不值得自己复刻
- 配置全部由调用方注入，包内不含任何项目专属默认值
- `Logger` 类型可直接作为「注入式日志」参数类型；与 `@pagetap/media` 的 `MediaLogger` 结构兼容（实现天然满足它）

## API

| 导出 | 说明 |
|---|---|
| `initLogger(cfg?, root?)` | 初始化一次，返回日志目录绝对路径；重复调用返回首次结果（幂等） |
| `getLogDir()` | 已初始化返回日志目录，未初始化返回 `''` |
| `getLogger(category?)` | 取分类 logger，未初始化时退化为 stdout，不会崩 |
| `shutdownLogger()` | 退出前把缓冲刷到磁盘（log4js 内部异步写，写完 resolve） |
| `log` | 默认分类 logger（`'app'`） |
| `LogConfig` / `Logger` | 配置与 logger 类型 |

### LogConfig

| 字段 | 默认 | 说明 |
|---|---|---|
| `dir` | `'data/logs'` | 相对 `root` 或绝对路径 |
| `level` | `'info'` | `trace \| debug \| info \| warn \| error` |
| `console` | `true` | 是否同时打到控制台（后台跑建议 `false`） |
| `keepDays` | `14` | 按日轮转保留份数（= 天数） |
| `name` | `'app'` | 文件名前缀 → `app.2026-12-26.log` |

## 用法

```ts
import { initLogger, getLogger, shutdownLogger } from '@pagetap/logger';

initLogger({ dir: 'data/logs', level: 'info', console: false });
const log = getLogger('crawl');
log.info('开始抓取…');

process.on('SIGINT', async () => {
  await shutdownLogger();
  process.exit(0);
});
```

## 回归

```bash
npm run test -w @pagetap/logger
```
