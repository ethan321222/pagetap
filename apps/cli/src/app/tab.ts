/**
 * 缺省目标标签页解析 —— 只处理「必填 tabId」的服务。
 *
 * 优先级：显式字段 / --tab  >  $PAGETAP_TAB  >  活动标签页（仅只读服务）。
 * 可选 tabId 字段（open / records 过滤等）不注入默认值，避免改变语义；
 * 写操作不允许静默落到活动标签页，必须显式给 --tab。
 */

import {
  MissingTabIdError,
  SERVICE_FIELD_SPECS,
  deserializeError,
  type GetTabListData,
  type ServiceName,
} from '@pagetap/protocol';
import type { ServiceClient } from '../core/client.js';
import type { Io } from '../core/io.js';
import { AUTO_TAB_SERVICES } from './registry.js';

/** $PAGETAP_TAB → 正整数 tabId；未设置或非法返回 undefined。 */
export function envTabId(env: Io['env']): number | undefined {
  const raw = env.PAGETAP_TAB?.trim();
  if (!raw) return undefined;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 ? value : undefined;
}

async function activeTabId(client: ServiceClient): Promise<number | undefined> {
  const reply = await client.call({ name: 'getTabList', request: {} });
  if (!reply.ok) throw deserializeError(reply.error);
  const data = reply.data as GetTabListData;
  return data.tabs.find((tab) => tab.active)?.tabId;
}

/** 就地补齐 request.tabId（若该服务要求必填且尚未提供）。 */
export async function fillRequiredTab(
  service: ServiceName,
  request: Record<string, unknown>,
  env: Io['env'],
  client: ServiceClient,
): Promise<void> {
  if (SERVICE_FIELD_SPECS[service].tabId?.required !== true) return;
  if (request.tabId !== undefined) return;

  const fromEnv = envTabId(env);
  if (fromEnv !== undefined) {
    request.tabId = fromEnv;
    return;
  }
  if (!AUTO_TAB_SERVICES.has(service)) {
    throw new MissingTabIdError(`service "${service}" requires --tab <id>`, {
      details: { name: service },
    });
  }
  const active = await activeTabId(client);
  if (active === undefined) {
    throw new MissingTabIdError('no active tab; pass --tab <id> or set $PAGETAP_TAB');
  }
  request.tabId = active;
}
