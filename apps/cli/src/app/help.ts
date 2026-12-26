/**
 * 帮助内容 —— 业务文案与排版数据的组合。
 *
 * 版式工具在 core/help；这里只填 PageTap 的分组标题、字段语义提示、
 * 示例与帮助路由。字段清单永远从协议 SERVICE_FIELD_SPECS 生成。
 */

import {
  DEFAULT_HTTP_URL,
  HTTP_CALL_PATH,
  PROTOCOL_VERSION,
  SERVICE_FIELD_SPECS,
  SERVICE_NAMES,
  type FieldSpec,
  type ServiceFieldSpecs,
  type ServiceName,
} from '@pagetap/protocol';
import { alignColumns, formatFieldHelp, helpPage, type HelpBlock } from '../core/help.js';
import { GLOBAL_OPTION_HELP } from './globals.js';
import {
  AUTO_TAB_SERVICES,
  GROUP_ORDER,
  GROUP_TITLES,
  REGISTRY,
  REGISTRY_BY_NAME,
  SPECIAL_COMMANDS,
  SPECIAL_BY_NAME,
  rawNameOf,
  type CliCommandSpec,
  type CommandGroup,
  type SpecialCommandSpec,
} from './registry.js';

/** 帮助请求的目标。 */
export type HelpTarget =
  | { kind: 'root' }
  | { kind: 'command'; name: string }
  | { kind: 'service'; service?: string };

/** 字段的业务语义提示（只影响帮助文案，不影响校验规则）。 */
const FIELD_HINTS: Readonly<Record<string, string>> = {
  tabId: '目标标签页；也可写全局 --tab <id>',
  selector: 'CSS 选择器',
  format: '输出格式',
  frameId: 'frame 编号（默认 0）',
  mode: '打开方式',
  active: '是否激活/置于前台',
  url: 'URL（http/https）',
  windowId: '窗口编号',
  limit: '最多返回条数',
  body: '是否回放 body（--no-body 只取元数据）',
  pattern: 'URL 子串过滤（不区分大小写）',
  since: '起始时间（epoch 毫秒）',
  direction: '滚动方向',
  pixels: '步长像素',
  behavior: '滚动行为',
  ref: '快照里的元素句柄，如 @e3',
  index: '候选索引（默认 0）',
  code: 'JavaScript 源码',
  world: '执行环境 MAIN | ISOLATED',
  method: 'HTTP 方法',
  headers: '请求头（JSON 对象）',
  credentials: 'fetch credentials 模式',
  quality: 'JPEG 质量 0-100',
};

function summaryOfService(service: ServiceName): string {
  const alias = REGISTRY.find((spec) => spec.service === service);
  if (alias) return alias.summary;
  if (service === 'status') return '扩展运行状态（需扩展已连接）';
  return '';
}

function serviceRows(): Array<[string, string]> {
  return SERVICE_NAMES.map((service) => [service, summaryOfService(service)]);
}

function commandGroups(): Array<{ group: CommandGroup; rows: Array<[string, string]> }> {
  const byGroup = new Map<CommandGroup, Array<[string, string]>>();
  const push = (group: CommandGroup, row: [string, string]): void => {
    const rows = byGroup.get(group);
    if (rows) rows.push(row);
    else byGroup.set(group, [row]);
  };
  for (const spec of REGISTRY) push(spec.group, [rawNameOf(spec), spec.summary]);
  for (const spec of SPECIAL_COMMANDS) push(spec.group, [spec.rawName, spec.summary]);
  return GROUP_ORDER
    .filter((group) => byGroup.has(group))
    .map((group) => ({ group, rows: byGroup.get(group) ?? [] }));
}

function renderRootHelp(): string {
  const blocks: HelpBlock[] = [
    {
      body: `pt ${PROTOCOL_VERSION} — PageTap CLI\nargv → ServiceCall → POST ${HTTP_CALL_PATH} → ServiceResult（字段与错误规则全部来自 @pagetap/protocol）`,
    },
    {
      title: 'Usage',
      body: [
        '  pt <command> [options]',
        '  pt call <service> [--field value ...]',
        '  pt help [command | call <service>]',
      ].join('\n'),
    },
    ...commandGroups().map(({ group, rows }) => ({
      title: GROUP_TITLES[group],
      body: alignColumns(rows),
    })),
    {
      title: 'Services（pt call <service>）',
      body: alignColumns(serviceRows()),
    },
    { title: 'Global options', body: alignColumns(GLOBAL_OPTION_HELP) },
    {
      title: 'Environment',
      body: [
        `  PAGETAP_ENDPOINT   接收端地址（--endpoint 优先；默认 ${DEFAULT_HTTP_URL}）`,
        '  PAGETAP_TAB        缺省 tabId（--tab 优先；只读命令缺省取当前活动 tab）',
      ].join('\n'),
    },
    {
      title: 'Output & exit codes',
      body: [
        '  成功  stdout 输出 data（默认 JSON；--pretty 人类可读；--envelope 输出完整 ServiceResult）',
        '  失败  stderr 输出 error（ServiceErrorWire JSON）',
        '  退出码  0 成功 / 1 服务或传输错误 / 2 调用参数错误',
      ].join('\n'),
    },
    {
      title: 'Examples',
      body: [
        '  pt status --pretty',
        '  pt tabs --url github',
        '  pt snapshot --tab 7 --pretty',
        "  pt read 'article h1' --tab 7",
        '  pt call records --pattern api --limit 5 --no-body',
      ].join('\n'),
    },
  ];
  return helpPage(blocks);
}

/** 别名命令覆盖了某些字段默认值时，帮助里显示生效后的默认值。 */
function displaySpecs(spec: CliCommandSpec): ServiceFieldSpecs {
  const base = SERVICE_FIELD_SPECS[spec.service];
  const defaults = spec.defaults;
  if (!defaults) return base;
  const patched: Record<string, FieldSpec> = {};
  for (const [field, fieldSpec] of Object.entries(base)) {
    patched[field] = field in defaults ? { ...fieldSpec, default: defaults[field] } : fieldSpec;
  }
  return patched;
}

function renderAliasHelp(spec: CliCommandSpec): string {
  const specs = displaySpecs(spec);
  const hints: Record<string, string> = { ...FIELD_HINTS };
  const blocks: HelpBlock[] = [
    { body: `pt ${rawNameOf(spec)} — ${spec.summary}` },
    { title: 'Usage', body: `  pt ${rawNameOf(spec)} [options]` },
  ];

  const positional = spec.positional ?? [];
  if (positional.length > 0) {
    blocks.push({
      title: 'Arguments',
      body: alignColumns(positional.map((item) => {
        const signature = item.required ? `<${item.arg}>` : `[${item.arg}]`;
        const hint = hints[item.field] ?? item.field;
        const note = `对应字段 --${item.field}；${hint}`;
        hints[item.field] = `位置参数；${hint}`;
        return [signature, note] as const;
      })),
    });
  }

  blocks.push({
    title: `Options（service ${spec.service}）`,
    body: formatFieldHelp(specs, hints),
  });
  blocks.push({ title: 'Global options', body: alignColumns(GLOBAL_OPTION_HELP) });

  const needsTab = specs.tabId?.required === true && !AUTO_TAB_SERVICES.has(spec.service);
  blocks.push({
    title: 'Example',
    body: `  pt ${rawNameOf(spec)}${needsTab ? ' --tab 7' : ''}`,
  });

  return helpPage(blocks);
}

function renderSpecialHelp(spec: SpecialCommandSpec): string {
  if (spec.name === 'call') return renderServiceHelp(undefined);
  const blocks: HelpBlock[] = [
    { body: `pt ${spec.rawName} — ${spec.summary}` },
    { title: 'Usage', body: `  pt ${spec.rawName} [options]` },
    { title: 'Global options', body: alignColumns(GLOBAL_OPTION_HELP) },
  ];
  if (spec.name === 'doctor') {
    blocks.push({
      title: 'Result',
      body: '  stdout 输出 { ok, checks: [{ name, ok, detail }] }；全部通过退出码 0，否则 1。',
    });
  }
  return helpPage(blocks);
}

function renderServiceHelp(service?: string): string {
  if (!service || !(SERVICE_NAMES as readonly string[]).includes(service)) {
    return helpPage([
      { body: 'pt call <service> — 通用服务调用' },
      {
        title: 'Usage',
        body: [
          '  pt call <service> [--field value ...]',
          '  --field 与协议字段同名（kebab-case 亦可）；未知字段与类型错误在本地按协议规格拒绝。',
        ].join('\n'),
      },
      { title: 'Services', body: alignColumns(serviceRows()) },
      { title: 'Global options', body: alignColumns(GLOBAL_OPTION_HELP) },
      {
        title: 'Example',
        body: [
          '  pt call records --pattern api --limit 5 --no-body',
          '  pt call getDom --tab 7 --format text --selector h1',
        ].join('\n'),
      },
    ]);
  }

  const name = service as ServiceName;
  const summary = summaryOfService(name);
  return helpPage([
    { body: `pt call ${name}${summary ? ` — ${summary}` : ''}` },
    {
      title: 'Usage',
      body: `  pt call ${name} [--field value ...]\n  JSON 对象/数组用单引号包裹，例如 --headers '{"x-a":"1"}'。`,
    },
    { title: 'Fields', body: formatFieldHelp(SERVICE_FIELD_SPECS[name], FIELD_HINTS) },
    { title: 'Global options', body: alignColumns(GLOBAL_OPTION_HELP) },
  ]);
}

function renderCommandHelp(name: string): string {
  const alias = REGISTRY_BY_NAME.get(name);
  if (alias) return renderAliasHelp(alias);
  const special = SPECIAL_BY_NAME.get(name);
  if (special) return renderSpecialHelp(special);
  return renderRootHelp();
}

/** 按帮助目标生成完整帮助文本（纯函数，便于测试）。 */
export function renderHelp(target: HelpTarget): string {
  if (target.kind === 'service') return renderServiceHelp(target.service);
  if (target.kind === 'command') return renderCommandHelp(target.name);
  return renderRootHelp();
}
