import type { Prisma } from '@prisma/client';
import { jstDate } from '../../lib/jst-date.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { completedScheduleDays, scheduleRowPresenceCutoff } from './schedule-row-presence.service.js';

// 12/17〜12/25 の本番原本では、そろった日の最小が67.4%、1通欠けた日の最大が4.5%。
const MIN_REVIEW_RATIO = 0.2;
type Message = { received: Date; rows: number };

export function evaluateScheduleDay(base: Date | null, messages: Message[], remaining: Map<number, number>) {
  const latest = messages.reduce((max, m) => Math.max(max, +m.received), -Infinity);
  const cutoff = messages.length ? scheduleRowPresenceCutoff(jstDate(new Date(latest))) : null;
  const sizes = new Map<number, number>();
  for (const { received, rows } of messages) {
    if (base && cutoff && received >= base && received < cutoff) {
      sizes.set(+received, Math.max(rows, sizes.get(+received) ?? 0));
    }
  }
  const ratios = [...sizes].map(([time, rows]) => ({
    received: new Date(time), rows, ratio: (rows - (remaining.get(time) ?? 0)) / rows
  }));
  const insufficient = ratios.filter(m => m.ratio < MIN_REVIEW_RATIO);
  return { cutoff, ratios, insufficient, complete: ratios.length > 0 && insufficient.length === 0 };
}

export async function readScheduleDayReview(tx: Prisma.TransactionClient, base: Date | null, through?: string) {
  const runs = await tx.csvDashboardIngestRun.findMany({
    where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, messageId: { not: null } },
    select: { id: true, sourceReceivedAt: true, startedAt: true, completedAt: true, rowsProcessed: true,
      status: true, rowSeenRecordedAt: true, messageId: true }
  });
  const finished = runs.filter(r => r.status === 'COMPLETED');
  const messages = finished.filter(r => r.rowSeenRecordedAt && r.rowsProcessed > 0)
    .map(r => ({ id: r.id, received: r.sourceReceivedAt ?? r.startedAt,
      completedAt: r.completedAt, rows: r.rowsProcessed }))
    .filter(m => base && m.received >= base && (!through || jstDate(m.received) <= through))
    .sort((a, b) => +b.received - +a.received || Number(b.completedAt) - Number(a.completedAt) || b.id.localeCompare(a.id));
  const last = messages[0];
  const counts = last && base ? await tx.productionScheduleRowSeen.groupBy({
    by: ['lastSeenAt'], where: { lastSeenAt: { gte: base, lt: scheduleRowPresenceCutoff(jstDate(last.received))! } },
    _count: true
  }) : [];
  // 止まっている間に次の通が届いても通知が閉じないよう、基準日より後で最初に終わった通から数える。
  const waitingSince = Math.min(...messages.filter(m => base && m.completedAt && jstDate(m.received) > jstDate(base))
    .map(m => +m.completedAt!));
  const review = evaluateScheduleDay(base, messages, new Map(counts.map(c => [+c.lastSeenAt, c._count])));
  const pending = new Map<string, Date>();
  if (!through && review.cutoff) {
    const done = new Set(finished.map(r => r.messageId));
    for (const run of runs) {
      const received = run.sourceReceivedAt ?? run.startedAt;
      if (run.messageId === null || received < review.cutoff || done.has(run.messageId)) continue;
      const previous = pending.get(run.messageId);
      if (!previous || received < previous) pending.set(run.messageId, received);
    }
  }
  const unfinished = [...pending.values()].sort((a, b) => +a - +b);
  return { last, waitingSince, ...review, unfinished, complete: review.complete && !unfinished.length };
}

export async function scheduleDayNotice(tx: Prisma.TransactionClient, now: Date) {
  const days = await completedScheduleDays(tx);
  const key = days.at(-1);
  if (!key) return null;
  const base = scheduleRowPresenceCutoff(key)!;
  const review = await readScheduleDayReview(tx, base);
  const time = (at: Date) => at.toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' });
  const details = (messages: typeof review.ratios) => messages.map(m =>
    `${time(m.received)}受信 ${m.rows}行 ${(100 * m.ratio).toFixed(1)}%`
  ).join('、');
  if (review.cutoff && review.cutoff > base && +now - review.waitingSince >= 2 * 3600_000) {
    const reasons = [details(review.insufficient), ...review.unfinished.map(at =>
      `${time(at)}受信の取り込みが終わっていません`)].filter(Boolean);
    return `日程がそろった日が ${key} で止まっています。${reasons.join('、') || '切り替えの処理が終わっていません。次の取り込みでやり直します'}`;
  }
  const previous = days.at(-2);
  if (!previous) return null;
  const interval = await readScheduleDayReview(tx, scheduleRowPresenceCutoff(previous), key);
  const low = interval.ratios.filter(m => m.ratio >= MIN_REVIEW_RATIO && m.ratio < 0.6);
  return low.length ? `${key} の日程で見直しが少ない通があります。${details(low)}` : null;
}
