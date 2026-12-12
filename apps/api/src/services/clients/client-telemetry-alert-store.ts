import crypto from 'crypto';
import { AlertChannel, AlertDeliveryStatus, Prisma, type AlertSeverity } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';

export interface TelemetryAlertInput {
  type: string;
  severity: AlertSeverity;
  message: string;
  details: Record<string, unknown>;
  source: Record<string, unknown>;
  fingerprint: string;
  timestamp: Date;
}

/** Alert と Slack 配信待ちを1トランザクションで作る。tx を渡せばその中で作る。skipDelivery なら配信行は作らない。 */
export async function createAlertWithSlackDelivery(params: {
  alert: TelemetryAlertInput;
  routeKey: string;
  requestId: string;
  skipDelivery?: boolean;
  tx?: Prisma.TransactionClient;
}): Promise<string> {
  const { alert: input, routeKey, requestId, skipDelivery } = params;
  const create = async (tx: Prisma.TransactionClient) => {
    const alert = await tx.alert.create({
      data: {
        id: crypto.randomUUID(),
        type: input.type,
        severity: input.severity,
        message: input.message,
        details: input.details as Prisma.InputJsonValue,
        source: input.source as Prisma.InputJsonValue,
        context: { requestId } as Prisma.InputJsonValue,
        fingerprint: input.fingerprint,
        timestamp: input.timestamp,
        acknowledged: false
      }
    });

    if (!skipDelivery) {
      await tx.alertDelivery.create({
        data: {
          alertId: alert.id,
          channel: AlertChannel.SLACK,
          routeKey,
          status: AlertDeliveryStatus.PENDING,
          attemptCount: 0
        }
      });
    }
    return alert.id;
  };
  return params.tx ? create(params.tx) : prisma.$transaction(create);
}
