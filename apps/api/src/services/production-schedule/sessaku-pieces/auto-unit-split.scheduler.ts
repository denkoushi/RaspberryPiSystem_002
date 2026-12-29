import { Prisma } from '@prisma/client';
import { jstDate } from '../../../lib/jst-date.js';
import { prisma } from '../../../lib/prisma.js';
import { logger } from '../../../lib/logger.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { alignPlanningBoardMountTimingForActiveSites } from '../grinding-planning-board/mount-auto-completion.js';
import { readSourceDelta, readSourceSnapshot, sources } from '../grinding-planning-board/planning-source-delta.js';
import { stateOrder } from '../grinding-planning-board/state.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { AUTO_UNIT_SPLIT_BUDGET_MS, autoSplitSessakuUnits, hasPendingAutoSplitInputs } from './auto-unit-split.service.js';
import { restoreGrindingLaterPieceSets } from './piece-grinding-restore.js';

const START_DELAY_MS = 30000;
const ACTIVE_INTERVAL_MS = 1000;
const IDLE_INTERVAL_MS = 60000;
// Rounds that report more work but split nothing (fast transient lot failures, a budget hit
// before any lot is chosen, lots that keep exceeding the budget) back off exponentially.
const ZERO_PROGRESS_FIRST_DELAY_MS = 2000;
// Each split rewrites many planning-board rows, so a round that split something waits
// PACING_FACTOR times its own duration. The job then holds the DB at most a quarter of the time.
const PACING_FACTOR = 3;
const MAX_PACING_DELAY_MS = 300000;
// One lot per transaction gives every lot the full budget, and a flush/commit failure or
// yield can only be caused by that lot, so the per-lot deferral always blames the right lot.
const BACKGROUND_LIMITS = { maxLots: 1, budgetMs: AUTO_UNIT_SPLIT_BUDGET_MS };
// Expire after this long without a committed lot so failing work cannot hold the normal sweep.
const PRIORITY_TTL_MS = 120000;
// Priority skips pacing, so even steady progress hands the database back to the paced sweep after this.
const PRIORITY_MAX_MS = 600000;
type SplitAudit = Parameters<typeof autoSplitSessakuUnits>[0]['audit'];
let activeWake: (() => void) | undefined;
let activePrioritize: ((siteKey: string, fseibans: readonly string[], audit?: SplitAudit) => void) | undefined;

/** Legacy pages can only bring forward a running leader's next round. */
export function wakeSessakuAutoUnitSplit(): void {
  activeWake?.();
}

export function prioritizeSessakuAutoUnitSplit(siteKey: string, fseibans: readonly string[], audit?: SplitAudit): void {
  if (fseibans.length) activePrioritize?.(siteKey, fseibans, audit);
}

export async function splitSessakuUnitsForSeibans(
  params: Pick<Parameters<typeof autoSplitSessakuUnits>[0], 'siteKey' | 'audit'> & { fseibans: readonly string[] }
): Promise<{ splitCount: number; hasMore: boolean }> {
  if (process.env.SESSAKU_PIECES_CREATE_ENABLED !== 'true' || !params.fseibans.length) {
    return { splitCount: 0, hasMore: false };
  }
  // Discovery plus a single lot can exhaust the save budget on a Pi. Use the existing
  // priority runner with its full lot budget so neither database work nor retries delay saves.
  prioritizeSessakuAutoUnitSplit(params.siteKey, params.fseibans, params.audit);
  return { splitCount: 0, hasMore: true };
}

export async function readAutoSplitChanges(snapshot: string, key: string, registered: Set<string>) {
  const delta = await readSourceDelta(prisma, snapshot, key, {
    registered,
    tables: [...sources.rowsRevision!, ...sources.orderSupplement!, ...sources.progress!, ...sources.externalCompletion!,
      'ProductionScheduleGrindingPlanningBoardOverride', 'ProductionScheduleSessakuPieceSet',
      'ProductionScheduleSessakuPiece', 'ProductionScheduleSessakuPieceOpCompletion', 'ProductionScheduleSessakuPieceOpSplit']
  });
  if (!delta?.changed.size) return delta?.changed;
  // A downstream completion can block its parent even across seibans.
  const parents = await prisma.$queryRaw<{ fseiban: string }[]>(Prisma.sql`
    WITH downstream AS (
      SELECT id, "sourcePieceSetId" FROM "ProductionScheduleSessakuPieceSet"
      WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND fseiban = ANY(${[...delta.changed]}::text[])
    )
    SELECT DISTINCT s.fseiban FROM (
      SELECT "sourcePieceSetId" AS id FROM downstream
      UNION ALL
      SELECT sp."pieceSetId" FROM downstream d
        JOIN "ProductionScheduleSessakuPiece" dp ON dp."pieceSetId" = d.id
        JOIN "ProductionScheduleSessakuPiece" sp ON sp.id = dp."sourcePieceId"
    ) linked JOIN "ProductionScheduleSessakuPieceSet" s ON s.id = linked.id
  `);
  for (const { fseiban } of parents) delta.changed.add(fseiban);
  return delta.changed;
}

export async function readAutoSplitSites() {
  const dashboard = PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const digest = Prisma.sql`jsonb_build_array(count(*), sum(hash_record_extended(t, 0)))`;
  const local = Prisma.sql`t."csvDashboardId" = ${dashboard} AND t."siteKey" = s."siteKey"`;
  return prisma.$queryRaw<Array<{ siteKey: string; fingerprint: string; seibanOrder: Prisma.JsonValue }>>(Prisma.sql`
    WITH RECURSIVE overrides AS (
      (SELECT "siteKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
        WHERE "csvDashboardId" = ${dashboard} ORDER BY "siteKey" LIMIT 1)
      UNION ALL
      SELECT n."siteKey" FROM overrides o CROSS JOIN LATERAL (
        SELECT "siteKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
        WHERE "csvDashboardId" = ${dashboard} AND "siteKey" > o."siteKey" ORDER BY "siteKey" LIMIT 1
      ) n
    ), sites AS (
      SELECT "siteKey", "seibanOrder" FROM "ProductionScheduleGrindingPlanningBoardProcessState"
      WHERE "process" = 'cutting' AND "csvDashboardId" = ${dashboard}
    )
    SELECT s."siteKey", s."seibanOrder", jsonb_build_array(
      s."seibanOrder",
      (SELECT ${digest} FROM "ProductionScheduleGrindingPlanningBoardResourceCapacity" t WHERE ${local}),
      (SELECT ${digest} FROM "ProductionScheduleSameModelResourceGroup" t WHERE t."siteKey" = s."siteKey"),
      (SELECT ${digest} FROM "ProductionScheduleSameModelResourceMember" t WHERE t."siteKey" = s."siteKey"),
      (SELECT ${digest} FROM "ProductionScheduleGrindingPlanningBoardResourceMinutesSource" t WHERE ${local}),
      (SELECT ${digest} FROM "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" t WHERE ${local}),
      (SELECT jsonb_build_array(count(*), sum(hash_record_extended(op, 0)))
        FROM "ProductionScheduleGrindingPlanningBoardResourcePartOpMinutes" op
        JOIN "ProductionScheduleGrindingPlanningBoardResourcePartMinutes" t ON t.id = op."partMinutesId" WHERE ${local}),
      (SELECT ${digest} FROM "ProductionScheduleResourceCategoryConfig" t
        WHERE "csvDashboardId" = ${dashboard} AND location IN (btrim(s."siteKey"), 'shared'))
    )::text AS fingerprint FROM (SELECT * FROM sites FULL JOIN overrides USING ("siteKey")) s ORDER BY s."siteKey"
  `);
}

export function createSessakuAutoUnitSplitScheduler(importRunning: () => boolean = () => false) {
  let waitingSince: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scheduledAt = Infinity;
  let running: Promise<void> | undefined;
  let stopped = false;
  let started = false;
  let wakeRequested = false;
  let priorityWakeRequested = false;
  const priority = new Map<string, { fseibans: string[]; audit?: SplitAudit }>();
  const priorityExpiresAt = new Map<string, number>();
  const priorityStartedAt = new Map<string, number>();
  const extendPriority = (siteKey: string) => {
    const startedAt = priorityStartedAt.get(siteKey) ?? Date.now();
    priorityStartedAt.set(siteKey, startedAt);
    priorityExpiresAt.set(siteKey, Math.min(Date.now() + PRIORITY_TTL_MS, startedAt + PRIORITY_MAX_MS));
  };
  const dropPriority = (siteKey: string) => {
    priority.delete(siteKey);
    priorityExpiresAt.delete(siteKey);
    priorityStartedAt.delete(siteKey);
  };
  const dropExpiredPriority = (now: number) => {
    for (const [siteKey, expiresAt] of priorityExpiresAt) {
      if (expiresAt > now) continue;
      dropPriority(siteKey);
      logger.info({ event: 'sessaku_piece.auto_unit_split_priority_expired', siteKey }, 'Automatic unit split priority expired');
    }
  };
  let backoffMs = 0;
  let holding = false;
  let splitEnabled = false;
  type Hourly = { changed: Set<string> | undefined; missed: Set<string> };
  const emptySites = new Map<string, {
    fingerprint: string; checkedAt: number; snapshot: string; key: string; hourly?: Hourly
  }>();
  const refreshEnabled = () => {
    const enabled = process.env.SESSAKU_PIECES_CREATE_ENABLED === 'true';
    if (enabled === splitEnabled) return;
    splitEnabled = enabled;
    emptySites.clear();
    if (enabled) {
      activeWake = wake;
      activePrioritize = prioritize;
    } else {
      priority.clear();
      priorityStartedAt.clear();
      priorityExpiresAt.clear();
      if (activeWake === wake) activeWake = undefined;
      if (activePrioritize === prioritize) activePrioritize = undefined;
    }
  };
  let restoreAfter: string | undefined;
  let restoreNextAt = 0;
  // A restore page continues after a short pacing delay. Without its own due time, that round
  // reran the split sweep for every site a few seconds after an empty one (half of all calls).
  let splitDueAt = 0;
  let restoreTotals = { restoredCount: 0, retainedCount: 0, failedCount: 0 };

  const schedule = (delayMs: number) => {
    if (stopped) return;
    const due = Date.now() + delayMs;
    if (timer && scheduledAt <= due) return;
    if (timer) clearTimeout(timer);
    scheduledAt = due;
    timer = setTimeout(() => {
      timer = undefined;
      scheduledAt = Infinity;
      dropExpiredPriority(Date.now());
      if (!importRunning()) waitingSince = undefined;
      else if (priority.size === 0) {
        waitingSince ??= Date.now();
        if (Date.now() - waitingSince < 2 * 60 * 60 * 1000) {
          schedule(ACTIVE_INTERVAL_MS);
          return;
        }
      }
      running = run();
    }, delayMs);
    timer.unref();
  };
  const wake = () => {
    // Legacy pages must not defeat the pacing or the zero-progress backoff by waking every round.
    if (stopped || !started) return;
    splitDueAt = 0;
    if (holding) return;
    if (running) wakeRequested = true;
    else schedule(ACTIVE_INTERVAL_MS);
  };
  const prioritize = (siteKey: string, fseibans: readonly string[], audit?: SplitAudit) => {
    if (stopped) return;
    const previous = priority.get(siteKey);
    // Replace the entry so a running round cannot clear a request received during its work.
    priority.set(siteKey, {
      fseibans: [...new Set([...(previous?.fseibans ?? []), ...fseibans])],
      // Coalesced requests cannot share one actor or request ID.
      audit: previous ? undefined : audit
    });
    // A newly added seiban gets its own window; repeating the same seibans cannot hold the sweep.
    if (!previous || fseibans.some((fseiban) => !previous.fseibans.includes(fseiban))) extendPriority(siteKey);
    backoffMs = 0;
    if (running) priorityWakeRequested = true;
    else schedule(ACTIVE_INTERVAL_MS);
  };
  const run = async () => {
    let hasMore = false;
    let delayed = false;
    let splitCount = 0;
    let restoreVisited = 0;
    refreshEnabled();
    const roundStarted = Date.now();
    let alignMs = 0;
    dropExpiredPriority(roundStarted);
    const priorityRound = priority.size > 0;
    if (priorityRound) emptySites.clear();
    try {
      if (!priorityRound && roundStarted >= restoreNextAt) {
        try {
          const result = await restoreGrindingLaterPieceSets(restoreAfter);
          restoreAfter = result.nextCursor;
          // The cursor moved even when every set on the page was retained, so that is progress too.
          restoreVisited = result.restoredCount + result.retainedCount + result.failedCount;
          restoreTotals.restoredCount += result.restoredCount;
          restoreTotals.retainedCount += result.retainedCount;
          restoreTotals.failedCount += result.failedCount;
          if (!restoreAfter) {
            if (restoreTotals.restoredCount || restoreTotals.failedCount) {
              logger.info({ event: 'sessaku_piece.grinding_restore_sweep', ...restoreTotals }, 'Grinding piece set restore sweep');
            }
            restoreTotals = { restoredCount: 0, retainedCount: 0, failedCount: 0 };
            restoreNextAt = Date.now() + IDLE_INTERVAL_MS;
          }
        } catch (err) {
          delayed = true;
          restoreNextAt = Date.now() + IDLE_INTERVAL_MS;
          logger.warn({ event: 'sessaku_piece.grinding_restore_error', err }, 'Grinding piece set discovery failed');
        }
      }
      hasMore = !priorityRound && restoreAfter !== undefined;
      if (!splitEnabled || stopped) return;
      if (!priorityRound && roundStarted < splitDueAt) return;
      // Any failure below leaves the sweep due, so the next round retries it.
      if (!priorityRound) splitDueAt = 0;
      let splitMore = false;
      const source = priorityRound ? undefined : {
        key: (await readScheduleRowPresence()).key,
        snapshot: await readSourceSnapshot(prisma)
      };
      const checks = new Map<string, Set<string> | undefined>();
      const sites: Array<{ siteKey: string; fingerprint?: string; seibanOrder?: Prisma.JsonValue; fseibans?: string[]; audit?: SplitAudit }> = priorityRound
        ? [...priority].map(([siteKey, entry]) => ({ siteKey, ...entry }))
        : await readAutoSplitSites();
      const registered = new Set(sites.flatMap(({ seibanOrder = null }) => stateOrder({ seibanOrder })));
      for (const { siteKey, fseibans, audit, fingerprint } of sites) {
        if (stopped) return;
        if (!siteKey.trim()) continue;
        let yieldReason: string | null = null;
        try {
          const previous = emptySites.get(siteKey);
          const checkedAt = roundStarted;
          let fullReason: string | undefined;
          let changedFseibans: Set<string> | undefined;
          let hourly: Hourly | undefined;
          if (source) {
            if (!previous) fullReason = 'first';
            else if (previous.key !== source.key || previous.fingerprint !== fingerprint) fullReason = 'settings';
            else if (jstDate(new Date(checkedAt)) !== jstDate(new Date(previous.checkedAt))) fullReason = 'day';
            else if (delayed || (!previous.hourly && hasPendingAutoSplitInputs(siteKey))) fullReason = 'pending';
            else {
              const { snapshot } = previous;
              const hourlyDue = !!previous.hourly || checkedAt - previous.checkedAt >= 3600000;
              // Read again right before each hourly site, or a change made during this round would count as missed.
              if (hourlyDue || !checks.has(snapshot)) checks.set(snapshot, await readAutoSplitChanges(snapshot, source.key, registered));
              if (stopped) return;
              const changes = checks.get(snapshot);
              if (hourlyDue) {
                fullReason = 'hourly';
                hourly = previous.hourly ??= { changed: new Set<string>(), missed: new Set<string>() };
                if (!changes) hourly.changed = undefined;
                else for (const f of changes) hourly.changed?.add(f);
              } else if (!changes) fullReason = 'unknown';
              else changedFseibans = changes;
            }
          }
          const unchanged = changedFseibans?.size === 0;
          const sweep = priorityRound ? 'priority' : fullReason ? 'full' : unchanged ? 'unchanged' : 'changed';
          if (fullReason && !hourly) emptySites.delete(siteKey);
          const missed: string[] = [];
          const result = unchanged ? { splitCount: 0, skippedCount: 0, hasMore: false }
            : await autoSplitSessakuUnits({ siteKey, ...(fseibans && { fseibans }), ...(audit && { audit }),
              ...(changedFseibans && { changedFseibans }),
              onSplit: f => {
                if (hourly?.changed && (!hourly.changed.has(f) || hourly.missed.has(f))) {
                  hourly.missed.add(f);
                  missed.push(f);
                }
              },
              onYield: reason => { yieldReason = reason; } }, BACKGROUND_LIMITS);
          if (source && fingerprint && result.splitCount === 0 && yieldReason === null) {
            if (!result.hasMore && !hasPendingAutoSplitInputs(siteKey)) {
              // Only a complete traversal resets the hourly clock.
              if (previous && changedFseibans) previous.snapshot = source.snapshot;
              else emptySites.set(siteKey, { fingerprint, checkedAt, ...source });
            } else if (changedFseibans && result.hasMore) emptySites.delete(siteKey);
          }
          if (missed.length) logger.warn({ event: 'sessaku_piece.auto_unit_split_missed', siteKey,
            missedSplitCount: missed.length, fseibans: missed }, 'Hourly sweep found missed lots');
          if (fseibans) {
            if (!result.hasMore && !yieldReason && priority.get(siteKey)?.fseibans === fseibans) {
              dropPriority(siteKey);
            } else if (result.splitCount > 0) extendPriority(siteKey);
          }
          hasMore ||= result.hasMore;
          splitMore ||= result.hasMore || yieldReason !== null;
          splitCount += result.splitCount;
          const runnerBusy = yieldReason === 'runner_busy';
          delayed ||= yieldReason !== null && !(priorityRound && runnerBusy)
            && !['human_write', 'AUTO_UNIT_SPLIT_BUDGET', 'disabled'].includes(yieldReason);
          logger.info({ event: 'sessaku_piece.auto_unit_split_background', siteKey, ...result, yieldReason, skippedUnchanged: unchanged,
            sweep, ...(fullReason && { fullReason }),
            ...(sweep === 'changed' && { changedCount: changedFseibans?.size }),
            ...(hourly && { missedSplitCount: hourly.changed ? missed.length : null }) },
            'Automatic unit split background round');
          // Another process owns the global runner lock, so do not probe more sites now.
          if (runnerBusy) break;
        } catch (err) {
          delayed = true;
          splitMore = true;
          logger.warn({ event: 'sessaku_piece.auto_unit_split_background_error', siteKey, err },
            'Automatic unit split background round failed');
        }
      }
      // A wake during this sweep may concern a site it already visited, so keep the sweep due.
      if (!priorityRound && !splitMore && !wakeRequested && !stopped) splitDueAt = roundStarted + IDLE_INTERVAL_MS;
      // Splits rewrite every site's lanes for the seiban, so start counting wherever a mounted bar became the head.
      if (splitCount > 0) {
        const alignStarted = Date.now();
        await alignPlanningBoardMountTimingForActiveSites();
        alignMs = Date.now() - alignStarted;
      }
    } catch (err) {
      delayed = true;
      logger.warn({ event: 'sessaku_piece.auto_unit_split_background_error', err },
        'Automatic unit split site discovery failed');
    } finally {
      if (delayed) emptySites.clear();
      running = undefined;
      let delayMs: number;
      holding = false;
      if (priorityRound) hasMore = priority.size > 0;
      if (priorityWakeRequested) delayMs = ACTIVE_INTERVAL_MS;
      else if (delayed) {
        delayMs = IDLE_INTERVAL_MS;
        holding = priorityRound;
      } else if (hasMore && splitCount + restoreVisited === 0) {
        backoffMs = Math.min(backoffMs ? backoffMs * 2 : ZERO_PROGRESS_FIRST_DELAY_MS, IDLE_INTERVAL_MS);
        delayMs = backoffMs;
        holding = true;
        logger.info({ event: 'sessaku_piece.auto_unit_split_background_backoff', retryAfterMs: delayMs },
          'Automatic unit split made no progress; backing off');
      } else {
        backoffMs = 0;
        delayMs = priorityRound || hasMore || wakeRequested ? ACTIVE_INTERVAL_MS : IDLE_INTERVAL_MS;
        if (!priorityRound && splitCount + restoreVisited > 0 && hasMore) {
          delayMs = Math.min(Math.max(delayMs, (Date.now() - roundStarted - alignMs) * PACING_FACTOR), MAX_PACING_DELAY_MS);
          holding = true;
          logger.info({ event: 'sessaku_piece.auto_unit_split_background_pacing', splitCount, restoreVisited, retryAfterMs: delayMs },
            'Automatic unit split pacing the next round');
        }
      }
      wakeRequested = false;
      priorityWakeRequested = false;
      // Wake at expiry to resume the normal sweep, but never cut an error backoff short.
      // A round that skipped the sweep (restore page, priority) must not push the sweep past its due time.
      if (!delayed && splitEnabled && splitDueAt > Date.now()) delayMs = Math.min(delayMs, Math.max(ACTIVE_INTERVAL_MS, splitDueAt - Date.now()));
      if (!delayed) for (const expiresAt of priorityExpiresAt.values()) delayMs = Math.min(delayMs, Math.max(ACTIVE_INTERVAL_MS, expiresAt - Date.now()));
      schedule(delayMs);
    }
  };
  return {
    start() {
      if (started || stopped) return;
      started = true;
      refreshEnabled();
      schedule(START_DELAY_MS);
    },
    async stop() {
      stopped = true;
      if (activeWake === wake) activeWake = undefined;
      if (activePrioritize === prioritize) activePrioritize = undefined;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await running;
    }
  };
}
