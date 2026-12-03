import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import { logger } from '../../../lib/logger.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { AUTO_UNIT_SPLIT_BUDGET_MS, autoSplitSessakuUnits } from './auto-unit-split.service.js';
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
const SAVE_SPLIT_BUDGET_MS = 8000;
const RUNNER_RETRY_MS = 200;
// Below this a lot cannot finish inside the runner's own margins, so leave it to the background.
const MIN_SAVE_ATTEMPT_MS = 2000;
// A seiban that keeps failing must not hold the normal sweep and grinding restore forever;
// once this expires the normal sweep still picks it up.
const PRIORITY_TTL_MS = 120000;
let activeWake: (() => void) | undefined;
let activePrioritize: ((siteKey: string, fseibans: readonly string[]) => void) | undefined;

/** Legacy pages can only bring forward a running leader's next round. */
export function wakeSessakuAutoUnitSplit(): void {
  activeWake?.();
}

export function prioritizeSessakuAutoUnitSplit(siteKey: string, fseibans: readonly string[]): void {
  if (fseibans.length) activePrioritize?.(siteKey, fseibans);
}

export async function splitSessakuUnitsForSeibans(
  params: Pick<Parameters<typeof autoSplitSessakuUnits>[0], 'siteKey' | 'audit'> & { fseibans: readonly string[] }
): Promise<{ splitCount: number; hasMore: boolean }> {
  if (process.env.SESSAKU_PIECES_CREATE_ENABLED !== 'true' || !params.fseibans.length) {
    return { splitCount: 0, hasMore: false };
  }
  const deadline = performance.now() + SAVE_SPLIT_BUDGET_MS;
  let remainingMs = SAVE_SPLIT_BUDGET_MS;
  let splitCount = 0;
  try {
    while (remainingMs > MIN_SAVE_ATTEMPT_MS) {
      let yieldReason: string | undefined;
      const result = await autoSplitSessakuUnits({ ...params, onYield: (reason) => { yieldReason = reason; } },
        { ...BACKGROUND_LIMITS, budgetMs: remainingMs, totalBudgetMs: remainingMs });
      splitCount += result.splitCount;
      if (yieldReason === 'runner_busy') {
        if (deadline - performance.now() <= MIN_SAVE_ATTEMPT_MS) break;
        await new Promise<void>((resolve) => setTimeout(resolve, RUNNER_RETRY_MS));
      } else {
        if (yieldReason === undefined && !result.hasMore) return { splitCount, hasMore: false };
        if (yieldReason !== undefined || result.splitCount === 0) break;
      }
      remainingMs = Math.floor(deadline - performance.now());
    }
  } catch (err) {
    logger.warn({ event: 'sessaku_piece.auto_unit_split_save_error', siteKey: params.siteKey, err }, 'Automatic unit split after board save failed');
  }
  prioritizeSessakuAutoUnitSplit(params.siteKey, params.fseibans);
  return { splitCount, hasMore: true };
}

export function createSessakuAutoUnitSplitScheduler() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let scheduledAt = Infinity;
  let running: Promise<void> | undefined;
  let stopped = false;
  let started = false;
  let wakeRequested = false;
  let priorityWakeRequested = false;
  const priority = new Map<string, string[]>();
  const priorityExpiresAt = new Map<string, number>();
  let backoffMs = 0;
  let holding = false;
  let splitEnabled = false;
  let restoreAfter: string | undefined;
  let restoreNextAt = 0;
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
      running = run();
    }, delayMs);
    timer.unref();
  };
  const wake = () => {
    // Legacy pages must not defeat the pacing or the zero-progress backoff by waking every round.
    if (stopped || !started || holding) return;
    if (running) wakeRequested = true;
    else schedule(ACTIVE_INTERVAL_MS);
  };
  const prioritize = (siteKey: string, fseibans: readonly string[]) => {
    if (stopped) return;
    // Replace the entry so a running round cannot clear a request received during its work.
    priority.set(siteKey, [...new Set([...(priority.get(siteKey) ?? []), ...fseibans])]);
    // Later requests join the entry without extending it, so one stuck seiban cannot hold the sweep.
    if (!priorityExpiresAt.has(siteKey)) priorityExpiresAt.set(siteKey, Date.now() + PRIORITY_TTL_MS);
    backoffMs = 0;
    if (running) priorityWakeRequested = true;
    else schedule(ACTIVE_INTERVAL_MS);
  };
  const run = async () => {
    let hasMore = false;
    let delayed = false;
    let splitCount = 0;
    let restoreVisited = 0;
    const roundStarted = Date.now();
    for (const [siteKey, expiresAt] of priorityExpiresAt) {
      if (expiresAt > roundStarted) continue;
      priority.delete(siteKey);
      priorityExpiresAt.delete(siteKey);
      logger.info({ event: 'sessaku_piece.auto_unit_split_priority_expired', siteKey }, 'Automatic unit split priority expired');
    }
    const priorityRound = priority.size > 0;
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
      const sites: Array<{ siteKey: string; fseibans?: string[] }> = priorityRound
        ? [...priority].map(([siteKey, fseibans]) => ({ siteKey, fseibans }))
        : await prisma.$queryRaw<Array<{ siteKey: string }>>(Prisma.sql`
        SELECT "siteKey" FROM "ProductionScheduleGrindingPlanningBoardState"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        UNION
        SELECT "siteKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        ORDER BY "siteKey"
      `);
      for (const { siteKey, fseibans } of sites) {
        if (stopped) return;
        if (!siteKey.trim()) continue;
        let yieldReason: string | null = null;
        try {
          const result = await autoSplitSessakuUnits({ siteKey, ...(fseibans && { fseibans }), onYield: reason => { yieldReason = reason; } }, BACKGROUND_LIMITS);
          if (fseibans && !result.hasMore && !yieldReason && priority.get(siteKey) === fseibans) {
            priority.delete(siteKey);
            priorityExpiresAt.delete(siteKey);
          }
          hasMore ||= result.hasMore;
          splitCount += result.splitCount;
          const runnerBusy = yieldReason === 'runner_busy';
          delayed ||= yieldReason !== null && !(priorityRound && runnerBusy)
            && !['human_write', 'AUTO_UNIT_SPLIT_BUDGET', 'disabled'].includes(yieldReason);
          logger.info({ event: 'sessaku_piece.auto_unit_split_background', siteKey, ...result, yieldReason },
            'Automatic unit split background round');
          // Another process owns the global runner lock, so do not probe more sites now.
          if (runnerBusy) break;
        } catch (err) {
          delayed = true;
          logger.warn({ event: 'sessaku_piece.auto_unit_split_background_error', siteKey, err },
            'Automatic unit split background round failed');
        }
      }
    } catch (err) {
      delayed = true;
      logger.warn({ event: 'sessaku_piece.auto_unit_split_background_error', err },
        'Automatic unit split site discovery failed');
    } finally {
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
          delayMs = Math.min(Math.max(delayMs, (Date.now() - roundStarted) * PACING_FACTOR), MAX_PACING_DELAY_MS);
          holding = true;
          logger.info({ event: 'sessaku_piece.auto_unit_split_background_pacing', splitCount, restoreVisited, retryAfterMs: delayMs },
            'Automatic unit split pacing the next round');
        }
      }
      wakeRequested = false;
      priorityWakeRequested = false;
      schedule(delayMs);
    }
  };
  return {
    start() {
      if (started || stopped) return;
      started = true;
      splitEnabled = process.env.SESSAKU_PIECES_CREATE_ENABLED === 'true';
      if (splitEnabled) {
        activeWake = wake;
        activePrioritize = prioritize;
      }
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
