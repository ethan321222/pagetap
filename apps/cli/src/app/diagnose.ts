/**
 * 组合诊断 —— 只用协议里的查询服务拼出面向人的总览。
 *
 * 不引入新服务、不绕过协议：status 是 health + status 两次调用；
 * doctor 把 health / version / 扩展连接检查整理成一张表。
 * 两者自身「执行成功」时都返回 ok:true，健康与否体现在 data 与退出码。
 */

import {
  PROTOCOL_VERSION,
  type HealthData,
  type ServiceResult,
  type StatusData,
} from '@pagetap/protocol';
import type { ServiceClient } from '../core/client.js';

export interface StatusSummary {
  receiver: HealthData;
  /** 无扩展连接时为 null（接收端可达本身就是正常状态）。 */
  extension: StatusData | null;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DoctorReport {
  ok: boolean;
  checks: DoctorCheck[];
}

/** doctor 表格列顺序。 */
export const DOCTOR_COLUMNS: readonly string[] = ['name', 'ok', 'detail'];

/** status：接收端探活；有扩展连接时再取扩展运行状态。 */
export async function buildStatusSummary(client: ServiceClient): Promise<ServiceResult<StatusSummary>> {
  const health = await client.call({ name: 'health', request: {} });
  if (!health.ok) return health;
  const receiver = health.data as HealthData;
  if (receiver.clients <= 0) {
    return { ok: true, data: { receiver, extension: null } };
  }
  const extension = await client.call({ name: 'status', request: {} });
  if (!extension.ok) return extension;
  return { ok: true, data: { receiver, extension: extension.data as StatusData } };
}

/** doctor：逐项检查并汇总，rc = 0 表示全部通过。 */
export async function runDoctor(client: ServiceClient): Promise<{ result: ServiceResult<DoctorReport>; rc: number }> {
  const checks: DoctorCheck[] = [];
  const finish = (): { result: ServiceResult<DoctorReport>; rc: number } => {
    const ok = checks.length > 0 && checks.every((check) => check.ok);
    return { result: { ok: true, data: { ok, checks } }, rc: ok ? 0 : 1 };
  };

  const health = await client.call({ name: 'health', request: {} });
  if (!health.ok) {
    checks.push({
      name: 'receiver',
      ok: false,
      detail: `${client.endpoint} — ${health.error.message}`,
    });
    return finish();
  }
  const receiver = health.data as HealthData;
  checks.push({
    name: 'receiver',
    ok: true,
    detail: `${client.endpoint} (protocol ${receiver.version})`,
  });

  const versionOk = receiver.version === PROTOCOL_VERSION;
  checks.push({
    name: 'protocol',
    ok: versionOk,
    detail: versionOk
      ? `cli ${PROTOCOL_VERSION} matches receiver`
      : `cli ${PROTOCOL_VERSION} != receiver ${receiver.version}`,
  });

  const connected = receiver.clients > 0;
  checks.push({
    name: 'extension',
    ok: connected,
    detail: connected
      ? `${receiver.clients} client(s) connected`
      : 'no extension connected; load the PageTap extension in Chrome',
  });

  if (connected) {
    const extension = await client.call({ name: 'status', request: {} });
    if (!extension.ok) {
      checks.push({ name: 'extension-status', ok: false, detail: extension.error.message });
    } else {
      const status = extension.data as StatusData;
      checks.push({
        name: 'extension-status',
        ok: status.enabled && status.connected,
        detail: `enabled=${status.enabled} connected=${status.connected} queued=${status.queued} dropped=${status.dropped} sent=${status.sent} received=${status.received}${status.lastError ? ` lastError=${status.lastError}` : ''}`,
      });
    }
  }

  return finish();
}
