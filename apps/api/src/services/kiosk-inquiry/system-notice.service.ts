import type { Prisma } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { isMonitoredClient, loadHeartbeatAlertConfig } from '../clients/client-heartbeat-alert-policy.js';
import { KIOSK_ALERT_COOLDOWN_MS, KIOSK_NETWORK_ALERT_COOLDOWN_MS, KIOSK_NETWORK_ERROR_KINDS } from '../clients/client-telemetry-alert-policy.js';

export const SYSTEM_NOTICE_REPEAT_MS = 24 * 60 * 60 * 1000;
export const FILE_NOTICE_EXPIRY_MS = 48 * 60 * 60 * 1000;
// The backup runs weekly, so its failure must stay visible through a long holiday.
const fileNoticeExpiryMsByType = new Map([['storage-backup-pi4-sd-failed', 14 * 24 * 60 * 60 * 1000]]);
export const fileNoticeExpiryMs = (type: string) => fileNoticeExpiryMsByType.get(type) ?? FILE_NOTICE_EXPIRY_MS;
export const KIOSK_NOTICE_QUIET_MS = KIOSK_ALERT_COOLDOWN_MS;
// Must stay longer than the 24h re-post interval so an active signal is never closed between posts.
export const STORAGE_NOTICE_QUIET_MS = 48 * 60 * 60 * 1000;
// Silence from a terminal that stopped reporting is not a recovery.
const STORAGE_NOTICE_FRESH_REPORT_MS = 15 * 60 * 1000;
export const FILE_NOTICE_PREFIX = 'file:';
export type SystemNotice = { key: string; title: string; body: string; state: 'open' | 'recovered'; repeatMs?: number; once?: boolean };

async function lockNotice(tx: Prisma.TransactionClient, key: string) {
  // Transaction-scoped, shared by all API processes; the partial unique index is a second guard.
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
}

export async function deliverSystemNotice(notice: SystemNotice, now = new Date(), transaction?: Prisma.TransactionClient): Promise<void> {
  const deliver = async (tx: Prisma.TransactionClient) => {
    await lockNotice(tx, notice.key);
    const thread = await tx.kioskInquiryThread.findFirst({
      where: { kind: 'SYSTEM_NOTICE', noticeKey: notice.key, ...(notice.once ? {} : { noticeResolvedAt: null }) },
      include: { messages: { where: { side: 'SYSTEM' }, orderBy: { createdAt: 'desc' }, take: 1 } }
    });
    if (!thread) {
      if (notice.state === 'recovered') return;
      await tx.kioskInquiryThread.create({ data: {
        kind: 'SYSTEM_NOTICE', noticeKey: notice.key, noticeTitle: notice.title,
        page: '/kiosk', receiverUnread: true, lastMessageAt: now,
        messages: { create: { side: 'SYSTEM', body: notice.body, createdAt: now } }
      } });
      return;
    }
    if (notice.once) return;
    if (notice.state === 'open' && thread.messages[0]
      && now.getTime() - thread.messages[0].createdAt.getTime() < (notice.repeatMs ?? SYSTEM_NOTICE_REPEAT_MS)) {
      // Keep the terminal label current (renamed device, changed wording) without marking unread.
      if (thread.noticeTitle !== notice.title) {
        await tx.kioskInquiryThread.update({ where: { id: thread.id }, data: { noticeTitle: notice.title } });
      }
      return;
    }
    await tx.kioskInquiryThread.update({ where: { id: thread.id }, data: {
      receiverUnread: true, lastMessageAt: now,
      ...(notice.state === 'recovered' ? { noticeResolvedAt: now } : {}),
      messages: { create: { side: 'SYSTEM', body: notice.state === 'recovered' ? '復旧しました。' : notice.body, createdAt: now } }
    } });
  };
  if (transaction) await deliver(transaction);
  else await prisma.$transaction(deliver);
}

export async function resolveInactiveFileNotices(now = new Date(), type?: string): Promise<void> {
  const threads = await prisma.kioskInquiryThread.findMany({
    where: { kind: 'SYSTEM_NOTICE', noticeKey: type ? `${FILE_NOTICE_PREFIX}${type}` : { startsWith: FILE_NOTICE_PREFIX }, noticeResolvedAt: null },
    select: { id: true, noticeKey: true }
  });
  for (const thread of threads) {
    const key = thread.noticeKey!;
    const fileType = key.slice(FILE_NOTICE_PREFIX.length);
    const cutoff = new Date(now.getTime() - fileNoticeExpiryMs(fileType));
    await prisma.$transaction(async (tx) => {
      await lockNotice(tx, key);
      const recent = await tx.alert.findFirst({
        where: { type: fileType, timestamp: { gt: cutoff } }, select: { id: true }
      });
      if (!recent) {
        // Silence is not an observed recovery: no message and no change to unread or list ordering.
        await tx.kioskInquiryThread.updateMany({
          where: { id: thread.id, noticeResolvedAt: null }, data: { noticeResolvedAt: now }
        });
      }
    });
  }
}

export async function resolveQuietKioskUiErrorNotices(now = new Date()): Promise<void> {
  const threads = await prisma.kioskInquiryThread.findMany({
    where: { kind: 'SYSTEM_NOTICE', noticeResolvedAt: null },
    select: { id: true, noticeKey: true }
  });
  for (const thread of threads) {
    const key = thread.noticeKey;
    if (!key) continue;
    let parts: unknown;
    try {
      parts = JSON.parse(key);
    } catch {
      continue;
    }
    if (!Array.isArray(parts) || (parts.length !== 3 && !(parts.length === 4 && parts[3] === 'network'))
      || parts[0] !== 'kiosk_ui_error'
      || typeof parts[1] !== 'string' || !parts[1] || typeof parts[2] !== 'string' || !parts[2]) continue;
    const [, clientId, deviceId] = parts;
    const network = parts.length === 4;
    const cutoff = new Date(now.getTime() - (network ? KIOSK_NETWORK_ALERT_COOLDOWN_MS : KIOSK_NOTICE_QUIET_MS));
    // One failing notice must not stop the rest from being evaluated.
    try {
      await prisma.$transaction(async (tx) => {
        await lockNotice(tx, key);
        const recent = await tx.clientLog.findFirst({
          where: {
            ...(deviceId === clientId ? { clientId } : {}),
            level: 'ERROR', createdAt: { gte: cutoff },
            AND: [
              { context: { path: ['category'], equals: 'kiosk_ui_error' } },
              ...(deviceId === clientId ? [] : [{ context: { path: ['clientDeviceId'], equals: deviceId } }]),
              ...(network ? [{ OR: KIOSK_NETWORK_ERROR_KINDS.map((kind) => ({ context: { path: ['kind'], equals: kind } })) }] : [])
            ]
          }, select: { id: true }
        });
        if (!recent) {
          await tx.kioskInquiryThread.updateMany({
            where: { id: thread.id, noticeResolvedAt: null }, data: { noticeResolvedAt: now }
          });
        }
      });
    } catch (err) {
      logger.warn({ err, key }, '[SystemNotice] Quiet kiosk UI error notice resolution failed');
    }
  }
}

export async function resolveQuietStorageNotices(now = new Date()): Promise<void> {
  const cutoff = new Date(now.getTime() - STORAGE_NOTICE_QUIET_MS);
  const freshAfter = new Date(now.getTime() - STORAGE_NOTICE_FRESH_REPORT_MS);
  const threads = await prisma.kioskInquiryThread.findMany({
    where: { kind: 'SYSTEM_NOTICE', noticeResolvedAt: null },
    select: { id: true, noticeKey: true }
  });
  for (const thread of threads) {
    const key = thread.noticeKey;
    if (!key) continue;
    let parts: unknown;
    try {
      parts = JSON.parse(key);
    } catch {
      continue;
    }
    if (!Array.isArray(parts) || parts.length !== 3 || parts[0] !== 'storage_health'
      || typeof parts[1] !== 'string' || !parts[1] || typeof parts[2] !== 'string' || !parts[2]
      || parts[2] === 'unknown_signal') continue;
    const [, clientId, signal] = parts;
    // One failing notice must not stop the rest from being evaluated.
    try {
      await prisma.$transaction(async (tx) => {
        await lockNotice(tx, key);
        const status = await tx.clientStatus.findUnique({ where: { clientId }, select: { lastSeen: true } });
        if (!status || status.lastSeen < freshAfter) return;
        const recent = await tx.clientLog.findFirst({
          where: {
            clientId, level: { in: ['WARN', 'ERROR'] }, createdAt: { gte: cutoff },
            AND: [
              { context: { path: ['category'], equals: 'storage_health' } },
              { context: { path: ['signal'], equals: signal } }
            ]
          }, select: { id: true }
        });
        if (!recent) {
          await tx.kioskInquiryThread.updateMany({
            where: { id: thread.id, noticeResolvedAt: null }, data: { noticeResolvedAt: now }
          });
        }
      });
    } catch (err) {
      logger.warn({ err, key }, '[SystemNotice] Quiet storage notice resolution failed');
    }
  }
}

export async function resolveUnmonitoredTerminalNotices(now = new Date(), config = loadHeartbeatAlertConfig()): Promise<void> {
  const threads = await prisma.kioskInquiryThread.findMany({
    where: { kind: 'SYSTEM_NOTICE', noticeResolvedAt: null },
    select: { id: true, noticeKey: true }
  });
  for (const thread of threads) {
    const key = thread.noticeKey;
    if (!key) continue;
    let clientId: string | undefined;
    if (key.startsWith('status:')) {
      const end = key.lastIndexOf(':');
      if (end > 'status:'.length && end < key.length - 1) clientId = key.slice('status:'.length, end);
    } else if (key.startsWith('[')) {
      try {
        const parts: unknown = JSON.parse(key);
        if (Array.isArray(parts) && ['terminal_agent_health', 'storage_health', 'kiosk_ui_error'].includes(parts[0])
          && typeof parts[1] === 'string') clientId = parts[1];
      } catch {
        continue;
      }
    }
    if (!clientId || isMonitoredClient(clientId, config)) continue;
    await prisma.$transaction(async (tx) => {
      await lockNotice(tx, key);
      await tx.kioskInquiryThread.updateMany({
        where: { id: thread.id, noticeResolvedAt: null }, data: { noticeResolvedAt: now }
      });
    });
  }
}
