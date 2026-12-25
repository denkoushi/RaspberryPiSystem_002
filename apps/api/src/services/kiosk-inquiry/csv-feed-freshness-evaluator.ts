import * as path from 'node:path';
import { Prisma } from '@prisma/client';
import { runExclusiveSchedulerTick } from '../../lib/exclusive-scheduler-tick.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { getFileStorageRuntime } from '../file-storage/file-storage-runtime.js';
import { loadBackupConfigWithFkojunstImportScheduleEnsured } from '../imports/fkojunst-import-schedule.ensure.js';
import { csvImportNoticeKey, findPersistentImportFailure, persistentFailureBody } from '../imports/import-alert.service.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { scheduleDayNotice } from '../production-schedule/schedule-complete-day.js';
import { deliverSystemNotice, retireNoticeKeys } from './system-notice.service.js';

export const CSV_FEED_EVALUATION_MS = 60 * 60 * 1000;
// Production raw files (9/1-10/21) showed at most 4.0 days without new lines on healthy daily feeds.
export const CSV_FEED_FROZEN_DAYS = 5;
export const CSV_FEED_MISSING_MIN_GRACE_MS = 48 * 60 * 60 * 1000;
export const CSV_FEED_INTERVAL_SAMPLE = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_DAYS = 60;
const RUNS_PER_TICK = 500;
type FeedRun = { id: string; runAt: Date; csvFilePath: string | null };
/** One feed has one thread: the notice key all checks share. */
export const csvFeedNoticeKey = (dashboardId: string) => `csv-feed:${dashboardId}`;
// Keys used before the checks were merged; open threads under them are closed silently.
const legacyKeys = (dashboardId: string, scheduleIds: string[]) =>
  [`csv-feed:${dashboardId}:missing`, `csv-feed:${dashboardId}:frozen`, ...scheduleIds.map(csvImportNoticeKey)];

async function readLines(run: FeedRun): Promise<Set<string> | null> {
  if (!run.csvFilePath) return null;
  try {
    const { root, store } = getFileStorageRuntime();
    const key = path.relative(root, run.csvFilePath).split(path.sep).join('/');
    const bytes = await store.read(key, { verifyIntegrity: true });
    return new Set(bytes.toString('latin1').split('\n').slice(1).map(line => line.replace(/\r$/, '')).filter(line => line !== ''));
  } catch (err) {
    logger.warn({ err, runId: run.id }, '[CsvFeedFreshness] Raw CSV unavailable');
    return null;
  }
}

// The three causes share one thread; a new cause is posted at once instead of waiting for the 24h re-post.
const CAUSES = ['失敗し続けています', '届いていません', '中身が空です', '同じ中身のまま'];
const causeOf = (body: string) => CAUSES.find(cause => body.includes(cause)) ?? null;
async function causeChanged(key: string, body: string): Promise<boolean> {
  const thread = await prisma.kioskInquiryThread.findFirst({
    where: { kind: 'SYSTEM_NOTICE', noticeKey: key, noticeResolvedAt: null },
    select: { messages: { where: { side: 'SYSTEM' }, orderBy: { createdAt: 'desc' }, take: 1, select: { body: true } } }
  });
  const last = thread?.messages[0]?.body;
  return last !== undefined && causeOf(last) !== causeOf(body);
}

export async function evaluateCsvFeedFreshness(now = new Date()): Promise<void> {
  const { config } = await loadBackupConfigWithFkojunstImportScheduleEnsured();
  const schedulesByDashboard = new Map<string, string[]>();
  const scheduleNames = new Map<string, string>();
  for (const entry of (config.csvImports ?? []).filter(entry => entry.enabled === true)) {
    for (const target of (entry.targets ?? []).filter(target => target.type === 'csvDashboards')) {
      scheduleNames.set(entry.id, entry.name || entry.id);
      schedulesByDashboard.set(target.source, [...(schedulesByDashboard.get(target.source) ?? []), entry.id]);
    }
  }
  const ids = [...schedulesByDashboard.keys()];
  if (!ids.length) return;
  const dashboards = await prisma.csvDashboard.findMany({
    where: { id: { in: ids }, enabled: true },
    select: { id: true, name: true, gmailSubjectPattern: true }
  });
  const windowStart = new Date(now.getTime() - HISTORY_DAYS * DAY_MS);
  for (const dashboard of dashboards) {
    // Kept outside the try so an error in the content checks still reports a known failure or missing feed.
    let failedBody: string | null = null;
    let missingBody: string | null = null;
    const label = dashboard.gmailSubjectPattern || dashboard.name;
    const title = `CSV取込 ${label}`;
    try {
      const scheduleIds = [...new Set(schedulesByDashboard.get(dashboard.id) ?? [])];
      // Highest first: an import failure explains a missing feed, and a missing feed explains unchanged content.
      for (const scheduleId of scheduleIds) {
        const failure = await findPersistentImportFailure(prisma, scheduleId, now);
        if (failure) {
          failedBody = persistentFailureBody(label, failure);
          break;
        }
      }
      const completed = Prisma.sql`SELECT "id", "csvFilePath",
        COALESCE("sourceReceivedAt", "completedAt", "startedAt") AS "runAt"
        FROM "CsvDashboardIngestRun" WHERE "csvDashboardId" = ${dashboard.id} AND "status" = 'COMPLETED'`;
      const recent = await prisma.$queryRaw<FeedRun[]>(Prisma.sql`
        SELECT * FROM (${completed}) AS runs ORDER BY "runAt" DESC, "id" DESC LIMIT ${CSV_FEED_INTERVAL_SAMPLE + 1}`);
      let frozenAfterMs = CSV_FEED_FROZEN_DAYS * DAY_MS;
      if (recent.length >= 3) {
        const intervals = recent.slice(1).map((run, i) => recent[i].runAt.getTime() - run.runAt.getTime()).sort((a, b) => a - b);
        const middle = Math.floor(intervals.length / 2);
        const median = intervals.length % 2 ? intervals[middle] : (intervals[middle - 1] + intervals[middle]) / 2;
        const threshold = Math.max(2 * median, median + CSV_FEED_MISSING_MIN_GRACE_MS);
        // A weekly feed changes once per arrival, so "frozen" must outlast its own missing threshold.
        frozenAfterMs = Math.max(frozenAfterMs, threshold);
        const age = now.getTime() - recent[0].runAt.getTime();
        if (age > threshold) {
          missingBody = `「${label}」のCSVが ${Math.max(1, Math.floor(age / DAY_MS))}日 届いていません。メールで送っている自動フロー（Power Automate）が止まっていないか確認してください。`;
        }
      }
      const deliver = async (frozenBody: string | null) => {
        const body = failedBody ?? missingBody ?? frozenBody
          ?? (dashboard.id === PRODUCTION_SCHEDULE_DASHBOARD_ID ? await scheduleDayNotice(prisma, now) : null);
        const key = csvFeedNoticeKey(dashboard.id);
        await deliverSystemNotice({ key, title, body: body ?? '復旧しました。', state: body ? 'open' : 'recovered',
          ...(body && await causeChanged(key, body) ? { repeatMs: 1 } : {}) }, now);
        // Only after the merged state is known, so a still-open old thread is not dropped while catching up.
        await retireNoticeKeys(legacyKeys(dashboard.id, scheduleIds), now);
      };
      const state = await prisma.csvFeedFreshnessState.findUnique({ where: { csvDashboardId: dashboard.id } });
      const after = state?.lastComparedRunAt
        ? Prisma.sql`("runAt", "id") > (${state.lastComparedRunAt}, ${state.lastComparedRunId ?? ''})`
        : Prisma.sql`"runAt" >= ${windowStart}`;
      const pending = await prisma.$queryRaw<FeedRun[]>(Prisma.sql`
        SELECT * FROM (${completed}) AS runs WHERE ${after}
        ORDER BY "runAt" ASC, "id" ASC LIMIT ${RUNS_PER_TICK + 1}`);
      let lastContentChangedAt = state?.lastContentChangedAt ?? null;
      const batch = pending.slice(0, RUNS_PER_TICK);
      if (batch.length) {
        const [predecessor] = await prisma.$queryRaw<FeedRun[]>(Prisma.sql`
          SELECT * FROM (${completed}) AS runs WHERE ("runAt", "id") < (${batch[0].runAt}, ${batch[0].id})
          ${state?.lastComparedRunAt ? Prisma.empty : Prisma.sql`AND "runAt" >= ${windowStart}`}
          ORDER BY "runAt" DESC, "id" DESC LIMIT 1`);
        let previous = predecessor ? await readLines(predecessor) : null;
        for (const run of batch) {
          const current = await readLines(run);
          if (previous !== null && current !== null) {
            for (const line of current) {
              if (!previous.has(line)) {
                lastContentChangedAt = run.runAt;
                break;
              }
            }
          }
          previous = current;
        }
        const last = batch[batch.length - 1];
        const data = { lastComparedRunId: last.id, lastComparedRunAt: last.runAt, lastContentChangedAt };
        await prisma.csvFeedFreshnessState.upsert({ where: { csvDashboardId: dashboard.id },
          create: { csvDashboardId: dashboard.id, ...data }, update: data });
      }
      // An empty CSV keeps no raw file, so a feed that turned empty never shows a change: fall back to the last run that carried rows.
      let lastRowsAt: Date | null = null;
      if (lastContentChangedAt === null && pending.length <= RUNS_PER_TICK) {
        const [lastWithRows] = (await prisma.$queryRaw<{ runAt: Date }[]>(Prisma.sql`
          SELECT * FROM (${completed} AND "rowsProcessed" > 0) AS runs ORDER BY "runAt" DESC, "id" DESC LIMIT 1`)) ?? [];
        lastRowsAt = lastWithRows?.runAt ?? null;
      }
      const since = lastContentChangedAt ?? lastRowsAt;
      // Still catching up: whether the content changed is not known yet, so only a known problem is delivered.
      if (pending.length > RUNS_PER_TICK) {
        if (failedBody ?? missingBody) await deliver(null);
        continue;
      }
      if (since === null) {
        await deliver(null);
        continue;
      }
      const age = now.getTime() - since.getTime();
      const days = Math.max(1, Math.floor(age / DAY_MS));
      const hasRecentRuns = recent.length > 0 && recent[0].runAt >= windowStart;
      await deliver(hasRecentRuns && age >= frozenAfterMs
        ? lastContentChangedAt === null
          ? `「${label}」のCSVは届いていますが、${days}日間 中身が空です。送る側の設定や元データを確認してください。`
          : `「${label}」のCSVが ${days}日間 同じ中身のままです。元のPower BIレポートの自動更新が止まっていないか確認してください。`
        : null);
    } catch (err) {
      logger.warn({ err, csvDashboardId: dashboard.id }, '[CsvFeedFreshness] Evaluation failed');
      const body = failedBody ?? missingBody;
      if (body) {
        try {
          await deliverSystemNotice({ key: csvFeedNoticeKey(dashboard.id), title, body, state: 'open' }, now);
        } catch (deliverErr) {
          logger.warn({ err: deliverErr, csvDashboardId: dashboard.id }, '[CsvFeedFreshness] Notice failed');
        }
      }
    }
  }
  // The scheduler leaves every dashboard import to this evaluator, so a schedule whose dashboards are all disabled
  // or deleted still reports its own failures here under the per-schedule key.
  const covered = new Set(dashboards.flatMap(dashboard => schedulesByDashboard.get(dashboard.id) ?? []));
  for (const [scheduleId, name] of scheduleNames) {
    if (covered.has(scheduleId)) continue;
    try {
      const failure = await findPersistentImportFailure(prisma, scheduleId, now);
      await deliverSystemNotice({ key: csvImportNoticeKey(scheduleId), title: `CSV取込 ${name}`, state: failure ? 'open' : 'recovered',
        body: failure ? persistentFailureBody(name, failure) : '復旧しました。' }, now);
    } catch (err) {
      logger.warn({ err, scheduleId }, '[CsvFeedFreshness] Import failure evaluation failed');
    }
  }
}

export class CsvFeedFreshnessEvaluator {
  private timer: NodeJS.Timeout | null = null;
  private readonly tickExclusive = { locked: false };
  private running: Promise<void> | null = null;

  start(): void {
    if (process.env.NODE_ENV === 'test' || this.timer) return;
    const tick = () => {
      this.running = runExclusiveSchedulerTick(this.tickExclusive, logger, 'CsvFeedFreshnessEvaluator', () => evaluateCsvFeedFreshness())
        .catch(err => { logger.warn({ err }, '[CsvFeedFreshness] Scheduled evaluation failed'); });
    };
    tick();
    this.timer = setInterval(() => { if (!this.tickExclusive.locked) tick(); }, CSV_FEED_EVALUATION_MS);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }
}

const evaluator = new CsvFeedFreshnessEvaluator();
export function getCsvFeedFreshnessEvaluator() { return evaluator; }
