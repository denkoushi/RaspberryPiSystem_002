import { z } from 'zod';

import { deliverSystemNotice, type SystemNotice } from './system-notice.service.js';

// Alertmanager v2 の POST /api/v2/alerts の本文(vmalert が送る形)。使う項目だけを見る。
const alertSchema = z.object({
  labels: z.object({
    alertname: z.string().min(1).max(200),
    instance: z.string().max(200).optional()
  }).passthrough(),
  annotations: z.object({ summary: z.string().max(1000).optional() }).passthrough().optional(),
  startsAt: z.string().optional(),
  endsAt: z.string().optional()
}).passthrough();
export const observabilityAlertsSchema = z.array(alertSchema).max(100);
export type ObservabilityAlert = z.infer<typeof alertSchema>;

/** endsAt が現在以前の有効な時刻なら復旧。未設定・ゼロ値(0001-01-01)・未来は継続中。 */
function isResolved(endsAt: string | undefined, now: Date): boolean {
  if (!endsAt) return false;
  const ends = new Date(endsAt);
  if (Number.isNaN(ends.getTime()) || ends.getUTCFullYear() <= 1) return false;
  return ends.getTime() <= now.getTime();
}

export function toObservabilityNotice(alert: ObservabilityAlert, now: Date): SystemNotice {
  const alertname = alert.labels.alertname;
  const instance = alert.labels.instance?.trim();
  const summary = alert.annotations?.summary?.trim();
  return {
    key: instance ? `observability:${alertname}:${instance}` : `observability:${alertname}`,
    title: '監視の警告',
    body: summary || `監視で異常を検知しました(${alertname})。`,
    state: isResolved(alert.endsAt, now) ? 'recovered' : 'open'
  };
}

export async function deliverObservabilityAlerts(alerts: ObservabilityAlert[], now = new Date()): Promise<void> {
  for (const alert of alerts) await deliverSystemNotice(toObservabilityNotice(alert, now), now);
}
