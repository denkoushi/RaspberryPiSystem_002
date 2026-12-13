import crypto from 'crypto';
import { AlertSeverity, type Prisma } from '@prisma/client';
import {
  TERMINAL_AGENT_DISCONNECT_SIGNALS,
  TERMINAL_AGENTS_ALERTING_ON_DISCONNECT
} from '@raspi-system/shared-types';

import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { loadAlertsDispatcherConfig, resolveRouteKey } from '../alerts/alerts-config.js';
import { terminalAgentAlertType } from './client-telemetry-alert-policy.js';
import { createAlertWithSlackDelivery } from './client-telemetry-alert-store.js';
import type { DeliverTelemetryNotice } from './client-telemetry.service.js';
import {
  nextPeripheralState,
  type PeripheralReportInput,
  type PeripheralState
} from './client-peripheral-state-policy.js';

export type { PeripheralReportInput } from './client-peripheral-state-policy.js';

// 外れの警報を出す種類と信号名はカタログの peripheralDisconnect から作る。
// トルクはレンチの電源オフ・自動オフでも ready が偽になる。実機で自動電源オフの長さを確かめるまでは表示だけで警報を出さない。
const ALERTING_AGENTS: ReadonlySet<string> = new Set(TERMINAL_AGENTS_ALERTING_ON_DISCONNECT);
const DISCONNECT_SIGNALS: Readonly<Record<string, string>> = TERMINAL_AGENT_DISCONNECT_SIGNALS;

const signalOf = (agent: string) => DISCONNECT_SIGNALS[agent] ?? 'reader';
// 旧経路(端末が送る unhealthy ログ)と同じ型。旧経路で開いた件もこの型で引き継いで閉じる。
const alertTypeOf = (agent: string) => terminalAgentAlertType(agent, signalOf(agent));
const openAlertWhere = (clientId: string, agent: string): Prisma.AlertWhereInput => ({
  type: alertTypeOf(agent),
  acknowledged: false,
  source: { path: ['clientId'], equals: clientId }
});

type RouteConfig = Awaited<ReturnType<typeof loadAlertsDispatcherConfig>>;

/** 未確認の件(旧経路の分も含む)を確認済みにし、開いている通知があれば「復旧しました。」で閉じる。 */
async function closeCase(
  tx: Prisma.TransactionClient,
  clientId: string,
  agent: string,
  now: Date,
  deliverNotice: DeliverTelemetryNotice
): Promise<void> {
  await tx.alert.updateMany({
    where: openAlertWhere(clientId, agent),
    data: { acknowledged: true, acknowledgedAt: now }
  });
  const signal = signalOf(agent);
  await deliverNotice(
    clientId,
    {
      level: 'INFO',
      message: `Terminal agent recovered: ${agent}/${signal}`,
      context: { category: 'terminal_agent_health', agent, signal, action: 'recovery' }
    },
    tx
  );
}

async function openCase(
  tx: Prisma.TransactionClient,
  clientId: string,
  agent: string,
  now: Date,
  requestId: string,
  config: RouteConfig,
  deliverNotice: DeliverTelemetryNotice
): Promise<string> {
  const signal = signalOf(agent);
  const type = alertTypeOf(agent);
  const message = `端末周辺機器異常: ${clientId}: ${agent}/${signal}`;
  const alertId = await createAlertWithSlackDelivery({
    alert: {
      type,
      severity: AlertSeverity.ERROR,
      message,
      details: { clientId, agent, signal, state: 'disconnected' },
      source: { service: 'status-agent', clientId, category: 'terminal_agent_health' },
      // 端末・機器ごとのロックの中で、外れが確定した時刻で1件に決まる。
      fingerprint: crypto
        .createHash('sha256')
        .update(JSON.stringify([type, clientId, agent, 'disconnected', now.toISOString()]))
        .digest('hex'),
      timestamp: now
    },
    routeKey: resolveRouteKey(type, config.routing),
    requestId,
    tx
  });
  await deliverNotice(
    clientId,
    {
      level: 'ERROR',
      message,
      context: { category: 'terminal_agent_health', agent, signal, action: 'unhealthy' }
    },
    tx
  );
  return alertId;
}

/**
 * 1台の1機器ぶんを、端末・機器ごとのロックの中で1トランザクションで処理する。
 * 警報・通知・状態の保存のどれかが失敗すると全部戻り、次の報告でやり直す。
 */
async function applyOne(
  clientId: string,
  agent: string,
  report: PeripheralReportInput | null,
  now: Date,
  requestId: string,
  config: RouteConfig,
  deliverNotice: DeliverTelemetryNotice
): Promise<void> {
  await prisma.$transaction(
    async (tx) => {
      const lockKey = `client-peripheral:${clientId}:${agent}`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))::text`;
      const row = await tx.clientPeripheralState.findUnique({ where: { clientId_agent: { clientId, agent } } });
      // 後から届いた古い報告で、先に処理した新しい報告の状態を上書きしない。
      if (row && row.updatedAt.getTime() > now.getTime()) return;

      if (!report) {
        if (!row) return;
        if (row.state === 'disconnected') await closeCase(tx, clientId, agent, now, deliverNotice);
        await tx.clientPeripheralState.delete({ where: { id: row.id } });
        return;
      }

      const next = nextPeripheralState(
        row
          ? { state: row.state as PeripheralState, pendingState: row.pendingState as PeripheralState | null, pendingCount: row.pendingCount }
          : null,
        report
      );
      if (!next) return;

      let alertId = row?.alertId ?? null;
      if (!row) {
        // 旧経路で外れの件が開いたまま新方式に切り替わった端末: 外れたままなら引き継ぎ、もうつながっていれば閉じる。
        const legacy = await tx.alert.findFirst({
          where: openAlertWhere(clientId, agent),
          orderBy: { timestamp: 'desc' },
          select: { id: true }
        });
        if (legacy && next.state === 'disconnected') alertId = legacy.id;
        else if (legacy) await closeCase(tx, clientId, agent, now, deliverNotice);
      }
      if (next.transition === 'disconnected' && ALERTING_AGENTS.has(agent)) {
        alertId = await openCase(tx, clientId, agent, now, requestId, config, deliverNotice);
      } else if (next.transition === 'closed') {
        // 警報を出さないトルクでも閉じる: 旧経路で開いた件と通知がこの型で残っていることがあるため(無ければ何もしない)。
        await closeCase(tx, clientId, agent, now, deliverNotice);
        alertId = null;
      }

      const changed = !row || row.state !== next.state;
      const data = {
        state: next.state,
        pendingState: next.pendingState,
        pendingCount: next.pendingCount,
        alertId,
        ...(changed ? { changedAt: now } : {}),
        ...(report.connected !== null ? { observedAt: now } : {})
      };
      await tx.clientPeripheralState.upsert({
        where: { clientId_agent: { clientId, agent } },
        create: { clientId, agent, changedAt: now, observedAt: now, ...data },
        update: data
      });
    },
    { timeout: 15_000 }
  );
}

/** 端末が報告した周辺機器のつながりを保存し、外れ・復旧の確定時に1回だけ通知する。失敗しても status POST は止めない。 */
export async function applyPeripheralReports(
  clientId: string,
  reports: PeripheralReportInput[],
  now: Date,
  requestId: string,
  deliverNotice: DeliverTelemetryNotice
): Promise<void> {
  let agents: string[];
  let config: RouteConfig;
  try {
    const rows = await prisma.clientPeripheralState.findMany({ where: { clientId }, select: { agent: true } });
    agents = [...new Set([...rows.map((row) => row.agent), ...reports.map((report) => report.agent)])];
    config = await loadAlertsDispatcherConfig();
  } catch (error) {
    logger.warn({ err: error, clientId }, '[ClientPeripheral] failed to load peripheral state');
    return;
  }
  // 1機器の失敗で残りの機器を止めない。
  for (const agent of agents) {
    const report = reports.find((candidate) => candidate.agent === agent) ?? null;
    try {
      await applyOne(clientId, agent, report, now, requestId, config, deliverNotice);
    } catch (error) {
      logger.warn({ err: error, clientId, agent }, '[ClientPeripheral] failed to apply peripheral report');
    }
  }
}
