import crypto from 'crypto';
import { AlertSeverity } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { loadAlertsDispatcherConfig, resolveRouteKey } from '../alerts/alerts-config.js';
import { createAlertWithSlackDelivery } from './client-telemetry-alert-store.js';
import type { DeliverTelemetryNotice } from './client-telemetry.service.js';
import { nextPeripheralState, type PeripheralState } from './client-peripheral-state-policy.js';

export interface PeripheralReportInput {
  agent: string;
  connected: boolean | null;
  expected: boolean;
}

const signalOf = (agent: string) => (agent === 'torque' ? 'runtime' : 'reader');

async function closeCase(
  clientId: string,
  agent: string,
  alertId: string,
  now: Date,
  deliverNotice: DeliverTelemetryNotice
): Promise<void> {
  await prisma.alert.updateMany({
    where: { id: alertId, acknowledged: false },
    data: { acknowledged: true, acknowledgedAt: now }
  });
  const signal = signalOf(agent);
  await deliverNotice(clientId, {
    level: 'INFO',
    message: `Terminal agent recovered: ${agent}/${signal}`,
    context: { category: 'terminal_agent_health', agent, signal, action: 'recovery' }
  });
}

async function openCase(
  clientId: string,
  agent: string,
  now: Date,
  requestId: string,
  deliverNotice: DeliverTelemetryNotice
): Promise<string> {
  const signal = signalOf(agent);
  const type = `terminal-agent-health-${agent}-${signal}`;
  const message = `端末周辺機器異常: ${clientId}: ${agent}/${signal}`;
  const config = await loadAlertsDispatcherConfig();
  const alertId = await createAlertWithSlackDelivery({
    alert: {
      type,
      severity: AlertSeverity.ERROR,
      message,
      details: { clientId, agent, signal, state: 'disconnected' },
      source: { service: 'status-agent', clientId, category: 'terminal_agent_health' },
      fingerprint: crypto
        .createHash('sha256')
        .update(JSON.stringify([type, clientId, agent, 'disconnected', now.toISOString()]))
        .digest('hex'),
      timestamp: now
    },
    routeKey: resolveRouteKey(type, config.routing),
    requestId
  });
  await deliverNotice(clientId, {
    level: 'ERROR',
    message,
    context: { category: 'terminal_agent_health', agent, signal, action: 'unhealthy' }
  });
  return alertId;
}

/** 端末が報告した周辺機器のつながりを保存し、外れ・復旧の確定時に1回だけ通知する。失敗しても status POST は止めない。 */
export async function applyPeripheralReports(
  clientId: string,
  reports: PeripheralReportInput[],
  now: Date,
  requestId: string,
  deliverNotice: DeliverTelemetryNotice
): Promise<void> {
  try {
    const rows = await prisma.clientPeripheralState.findMany({ where: { clientId } });
    const reported = new Set(reports.map((report) => report.agent));
    for (const row of rows) {
      if (reported.has(row.agent)) continue;
      if (row.alertId) await closeCase(clientId, row.agent, row.alertId, now, deliverNotice);
      await prisma.clientPeripheralState.delete({ where: { id: row.id } });
    }

    for (const report of reports) {
      const row = rows.find((candidate) => candidate.agent === report.agent) ?? null;
      const next = nextPeripheralState(
        row
          ? { state: row.state as PeripheralState, pendingState: row.pendingState as PeripheralState | null, pendingCount: row.pendingCount }
          : null,
        report
      );
      if (!next) continue;

      let alertId = row?.alertId ?? null;
      if (next.transition === 'disconnected') {
        alertId = await openCase(clientId, report.agent, now, requestId, deliverNotice);
      } else if (next.transition === 'closed' && alertId) {
        await closeCase(clientId, report.agent, alertId, now, deliverNotice);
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
      await prisma.clientPeripheralState.upsert({
        where: { clientId_agent: { clientId, agent: report.agent } },
        create: { clientId, agent: report.agent, changedAt: now, observedAt: now, ...data },
        update: data
      });
    }
  } catch (error) {
    logger.warn({ err: error, clientId }, '[ClientPeripheral] failed to apply peripheral reports');
  }
}
