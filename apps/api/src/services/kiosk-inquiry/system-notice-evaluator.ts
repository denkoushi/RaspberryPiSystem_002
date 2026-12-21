import { runExclusiveSchedulerTick } from '../../lib/exclusive-scheduler-tick.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { isMonitoredClient, loadHeartbeatAlertConfig } from '../clients/client-heartbeat-alert-policy.js';

import { evaluateAlertsInboxNotice } from './alerts-inbox-notice.js';
import { evaluateDgxBackupNotice } from './dgx-backup-notice.js';
import { evaluateClientClockSkewNotices } from './client-clock-skew-notice.js';
import { evaluatePi5BackupNotices } from './pi5-backup-notice.js';
import { evaluatePi5ExpiryNotices } from './pi5-expiry-notice.js';
import { evaluatePowerDispatcherNotices } from './power-dispatcher-notice.js';
import { evaluateResourceMasterCheckNotice } from './resource-master-check-notice.js';
import { resolveQuietStorageGroupNotices } from './storage-group-notice.js';
import { terminalNoticeLabel } from './system-notice-sources.js';
import { deliverSystemNotice, resolveInactiveFileNotices, resolveQuietKioskUiErrorNotices, resolveQuietStorageNotices, resolveUnmonitoredTerminalNotices, retireNoticeKeys, TERMINAL_STALE_MS } from './system-notice.service.js';

export const SYSTEM_NOTICE_EVALUATION_MS = 5 * 60 * 1000;
export { TERMINAL_STALE_MS };
export const TERMINAL_INACTIVE_MS = 14 * 24 * 60 * 60 * 1000;
export const TERMINAL_DISK_PERCENT = 90;
export const TERMINAL_TEMPERATURE_C = 80;
// 試作の Zero 端末(3Dプリンタ作業場のカメラ、自宅検証の棚番)は止まっていても障害ではない。
// 通信の途絶だけを知らせず、空き容量・温度・SD の知らせは他の端末と同じに出す。
const STALE_NOTICE_EXCLUDED_PREFIX = 'zero-edge-';
const watchesStale = (clientId: string) => !clientId.startsWith(STALE_NOTICE_EXCLUDED_PREFIX);

async function retireExcludedStaleNotices(now: Date): Promise<void> {
  const open = await prisma.kioskInquiryThread.findMany({
    where: { kind: 'SYSTEM_NOTICE', noticeKey: { startsWith: `status:${STALE_NOTICE_EXCLUDED_PREFIX}`, endsWith: ':stale' }, noticeResolvedAt: null },
    select: { noticeKey: true }
  });
  if (open.length > 0) await retireNoticeKeys(open.map((thread) => thread.noticeKey!), now);
}

export async function evaluateSystemNotices(now = new Date()): Promise<void> {
  try {
    await evaluateDgxBackupNotice(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] DGX backup evaluation failed');
  }
  try {
    await evaluatePi5BackupNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Pi5 backup evaluation failed');
  }
  try {
    await evaluatePowerDispatcherNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Pi5 power dispatcher evaluation failed');
  }
  try {
    await evaluateResourceMasterCheckNotice(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Resource master check evaluation failed');
  }
  await evaluateAlertsInboxNotice(now);
  await evaluatePi5ExpiryNotices(now);
  try {
    await evaluateClientClockSkewNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Client clock skew evaluation failed');
  }
  try {
    await resolveQuietKioskUiErrorNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Quiet kiosk UI error resolution failed');
  }
  try {
    await resolveQuietStorageNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Quiet storage notice resolution failed');
  }
  try {
    await resolveQuietStorageGroupNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Quiet storage group notice resolution failed');
  }
  const config = loadHeartbeatAlertConfig();
  await resolveUnmonitoredTerminalNotices(now, config);
  try {
    await retireExcludedStaleNotices(now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Excluded stale notice retirement failed');
  }
  const statuses = await prisma.clientStatus.findMany({ where: { lastSeen: { gt: new Date(now.getTime() - TERMINAL_INACTIVE_MS) } } });
  for (const status of statuses) {
    if (!isMonitoredClient(status.clientId, config)) continue;
    try {
      const age = now.getTime() - status.lastSeen.getTime();
      if (age >= TERMINAL_INACTIVE_MS) continue;
      const label = await terminalNoticeLabel(status.clientId);
      const conditions = [
        ...(watchesStale(status.clientId) ? [{ signal: 'stale', title: '通信', body: '端末からの連絡が途絶えています。', open: age >= TERMINAL_STALE_MS }] : []),
        { signal: 'disk', title: '空き容量', body: `保存領域の ${Math.round(status.diskUsage)}% を使っています。`, open: status.diskUsage >= TERMINAL_DISK_PERCENT },
        ...(status.temperature === null ? [] : [{ signal: 'temperature', title: '温度', body: `端末の温度が ${Math.round(status.temperature)}°C です。`, open: status.temperature >= TERMINAL_TEMPERATURE_C }])
      ];
      for (const condition of conditions) {
        await deliverSystemNotice({ key: `status:${status.clientId}:${condition.signal}`, title: `${label} ${condition.title}`,
          body: condition.body, state: condition.open ? 'open' : 'recovered' }, now);
      }
    } catch (err) {
      logger.warn({ err, clientId: status.clientId }, '[SystemNotice] Evaluation failed');
    }
  }
  // 登録済みで一度も報告しない端末。初めて報告すると上の stale が recovered で閉じる。
  const reported = new Set((await prisma.clientStatus.findMany({ select: { clientId: true } })).map((status) => status.clientId));
  const devices = await prisma.clientDevice.findMany({ where: { statusClientId: { not: null } }, select: { statusClientId: true, createdAt: true } });
  for (const device of devices) {
    const clientId = device.statusClientId;
    if (!clientId || reported.has(clientId) || !isMonitoredClient(clientId, config) || !watchesStale(clientId)) continue;
    if (now.getTime() - device.createdAt.getTime() < TERMINAL_STALE_MS) continue;
    reported.add(clientId);
    try {
      await deliverSystemNotice({ key: `status:${clientId}:stale`, title: `${await terminalNoticeLabel(clientId)} 通信`,
        body: '端末から一度も連絡がありません。', state: 'open' }, now);
    } catch (err) {
      logger.warn({ err, clientId }, '[SystemNotice] Evaluation failed');
    }
  }
  await resolveInactiveFileNotices(now);
}

class SystemNoticeEvaluator {
  private timer: NodeJS.Timeout | null = null;
  private readonly tickExclusive = { locked: false };
  private running: Promise<void> | null = null;

  start(): void {
    if (process.env.NODE_ENV === 'test' || this.timer) return;
    const tick = () => {
      this.running = runExclusiveSchedulerTick(this.tickExclusive, logger, 'SystemNoticeEvaluator', () => evaluateSystemNotices())
        .catch(err => { logger.warn({ err }, '[SystemNotice] Scheduled evaluation failed'); });
    };
    tick();
    this.timer = setInterval(() => { if (!this.tickExclusive.locked) tick(); }, SYSTEM_NOTICE_EVALUATION_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}

const evaluator = new SystemNoticeEvaluator();
export function getSystemNoticeEvaluator() { return evaluator; }
