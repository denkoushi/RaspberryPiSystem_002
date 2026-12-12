import type { Prisma } from '@prisma/client';

import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { isMonitoredClient, loadHeartbeatAlertConfig } from '../clients/client-heartbeat-alert-policy.js';

import { deliverSystemNotice, STORAGE_NOTICE_QUIET_MS, TERMINAL_STALE_MS } from './system-notice.service.js';

/**
 * 同じ原因の SD カードの知らせを、端末ごとではなく1本にまとめる(11/25 に8台が同じ日に書き込めなくなり、1時間ごとの出し直しで112通になった)。
 * キーは JSON でも status: でもない形にする。端末ごとのキーを読む他の閉じ方(resolveUnmonitoredTerminalNotices など)に拾われないように。
 */
export const STORAGE_GROUP_NOTICE_PREFIX = 'storage-group:';
export const GROUPED_STORAGE_SIGNALS: readonly string[] = ['root_filesystem_read_only'];

type Db = Prisma.TransactionClient | typeof prisma;

function signalLogWhere(signal: string, since: Date): Prisma.ClientLogWhereInput {
  return {
    level: { in: ['WARN', 'ERROR'] }, createdAt: { gte: since },
    AND: [
      { context: { path: ['category'], equals: 'storage_health' } },
      { context: { path: ['signal'], equals: signal } }
    ]
  };
}

async function monitoredClientsWithSignal(db: Db, signal: string, since: Date): Promise<string[]> {
  const config = loadHeartbeatAlertConfig();
  const rows = await db.clientLog.findMany({
    where: signalLogWhere(signal, since), distinct: ['clientId'], select: { clientId: true }, orderBy: { clientId: 'asc' }
  });
  return rows.map((row) => row.clientId).filter((clientId) => isMonitoredClient(clientId, config));
}

/** 閉じてよいかを見る端末: 知らせが立つ48時間前から今までに、この症状を出した見張り対象の端末。黙った端末で閉じないために使う。 */
export async function storageGroupMembers(db: Db, signal: string, openedAt: Date): Promise<string[]> {
  return monitoredClientsWithSignal(db, signal, new Date(openedAt.getTime() - STORAGE_NOTICE_QUIET_MS));
}

/** 知らせに今出す端末: 48時間以内にこの症状を出した見張り対象の端末(端末ごとの知らせが開いていた範囲と同じ)。直った端末は外れる。 */
export async function currentStorageGroupMembers(db: Db, signal: string, now = new Date()): Promise<string[]> {
  return monitoredClientsWithSignal(db, signal, new Date(now.getTime() - STORAGE_NOTICE_QUIET_MS));
}

/** 開いたまとめの知らせに、この端末が今入っているか(相談の「把握済み」の判定に使う)。 */
export async function storageGroupNoticeIncludes(db: Db, noticeKey: string, clientId: string, now = new Date()): Promise<boolean> {
  if (!noticeKey.startsWith(STORAGE_GROUP_NOTICE_PREFIX)) return false;
  return (await currentStorageGroupMembers(db, noticeKey.slice(STORAGE_GROUP_NOTICE_PREFIX.length), now)).includes(clientId);
}

export type StorageGroupText = { subject: string; body: string };

export async function deliverStorageGroupNotice(
  clientId: string, signal: string, error: boolean, text: StorageGroupText, label: (clientId: string) => Promise<string>, now = new Date()
): Promise<void> {
  const key = `${STORAGE_GROUP_NOTICE_PREFIX}${signal}`;
  const thread = await prisma.kioskInquiryThread.findFirst({
    where: { kind: 'SYSTEM_NOTICE', noticeKey: key, noticeResolvedAt: null }, select: { noticeTitle: true }
  });
  const members = await currentStorageGroupMembers(prisma, signal, now);
  if (!members.includes(clientId)) members.push(clientId);
  const labels = await Promise.all(members.map(label));
  const single = members.length === 1;
  const title = single ? `${labels[0]} ${text.subject}` : `${text.subject} ${members.length}台`;
  // 端末が増えて件名が変わったら、出し直しを待たずにその時点の一覧を1通出す。
  const joined = !!thread && thread.noticeTitle !== title;
  await deliverSystemNotice({
    key, title,
    body: single ? text.body : `${members.length}台で${text.body}\n${labels.join('、')}`,
    state: 'open',
    ...(joined ? { repeatMs: 1 } : error ? { repeatMs: 60 * 60 * 1000 } : {})
  }, now);
}

/**
 * 端末ごとの静かな閉じ方(resolveQuietStorageNotices)と同じ条件を、入っている全端末について満たしたら、知らせを足さずに閉じる。
 * どの端末も48時間この症状を出しておらず、どの端末も15分以内に連絡している時だけ。黙った端末は直ったとみなさない。
 */
export async function resolveQuietStorageGroupNotices(now = new Date()): Promise<void> {
  const threads = await prisma.kioskInquiryThread.findMany({
    where: { kind: 'SYSTEM_NOTICE', noticeKey: { startsWith: STORAGE_GROUP_NOTICE_PREFIX }, noticeResolvedAt: null },
    select: { id: true, noticeKey: true, createdAt: true }
  });
  for (const thread of threads) {
    const key = thread.noticeKey!;
    const signal = key.slice(STORAGE_GROUP_NOTICE_PREFIX.length);
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))::text`;
        if ((await currentStorageGroupMembers(tx, signal, now)).length > 0) return;
        const members = await storageGroupMembers(tx, signal, thread.createdAt);
        const fresh = await tx.clientStatus.count({
          where: { clientId: { in: members }, lastSeen: { gte: new Date(now.getTime() - TERMINAL_STALE_MS) } }
        });
        if (fresh < members.length) return;
        await tx.kioskInquiryThread.updateMany({ where: { id: thread.id, noticeResolvedAt: null }, data: { noticeResolvedAt: now } });
      });
    } catch (err) {
      logger.warn({ err, key }, '[SystemNotice] Quiet storage group notice resolution failed');
    }
  }
}
