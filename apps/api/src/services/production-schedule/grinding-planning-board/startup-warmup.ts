import { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';
import { logger } from '../../../lib/logger.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { getGrindingPlanningBoardLoad, warmGrindingPlanningBoardPayload } from './read.js';
import { notifyGrindingPlanningBoardWarmed } from './warm-listener.js';
import { GRINDING_PLANNING_BOARD_PROCESSES, PRODUCTION_SCHEDULE_PLANTS } from '@raspi-system/shared-types';

export function createGrindingPlanningBoardStartupWarmup(options: {
  enabled: boolean;
  delayMs: number;
  snapshotStore: LeaderboardShellSnapshotStore;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let early: Promise<void> | undefined;
  let status: 'disabled' | 'warming' | 'done' = 'disabled';
  let closing = false;
  let leaderStopped = true;
  const pending = new Set<string>();

  const run = async (priority: boolean) => {
    const stopped = () => closing || (!priority && leaderStopped);
    try {
      const sites = await prisma.$queryRaw<Array<{ siteKey: string }>>(Prisma.sql`
        SELECT "siteKey" FROM "ProductionScheduleGrindingPlanningBoardState"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        UNION
        SELECT "siteKey" FROM "ProductionScheduleGrindingPlanningBoardOverride"
        WHERE "csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID}
        ORDER BY "siteKey"
      `);
      const categories = [...GRINDING_PLANNING_BOARD_PROCESSES, 'all'] as const;
      for (const plant of PRODUCTION_SCHEDULE_PLANTS) {
        if (priority && plant !== 'mishima') continue;
        const requests = priority
          ? GRINDING_PLANNING_BOARD_PROCESSES.flatMap(category => sites.map(({ siteKey }) => ({ siteKey, category })))
          : sites.flatMap(({ siteKey }) => categories.filter(category => plant !== 'mishima' || category === 'all')
              .map(category => ({ siteKey, category })));
        for (const { siteKey, category } of requests) {
          if (!siteKey.trim()) continue;
          if (stopped()) return;
          try {
            await warmGrindingPlanningBoardPayload({
              siteKey, plant, category, view: 'resource', completionFilter: 'incomplete',
              includeLoad: false, includePieces: true, snapshotStore: options.snapshotStore
            });
            if (plant === 'mishima' && category === 'grinding') pending.add(siteKey);
          } catch (error) {
            logger.warn({ err: error, siteKey, plant, category }, 'Grinding planning board startup payload warmup failed');
          }
          if (stopped()) return;
          try {
            await getGrindingPlanningBoardLoad({ siteKey, plant, category });
          } catch (error) {
            logger.warn({ err: error, siteKey, plant, category }, 'Grinding planning board startup load warmup failed');
          }
        }
      }
    } catch (error) {
      logger.warn({ err: error }, 'Grinding planning board startup warmup failed');
    }
  };

  const runRemaining = async () => {
    await early;
    for (const siteKey of pending) {
      if (closing || leaderStopped) return;
      pending.delete(siteKey);
      try {
        await notifyGrindingPlanningBoardWarmed(siteKey);
      } catch (error) {
        logger.warn({ err: error, siteKey }, 'Grinding planning board warm notification failed');
      }
    }
    if (!closing && !leaderStopped) await run(false);
  };

  return {
    get status() { return status; },
    start(candidateValidation = false) {
      if (candidateValidation || !options.enabled || early || closing) return;
      status = 'warming';
      early = run(true).then(() => { status = 'done'; });
    },
    async stop() {
      closing = true;
      await Promise.all([early, running]);
    },
    startRemaining() {
      if (!early || !leaderStopped || closing) return;
      leaderStopped = false;
      timer = setTimeout(() => {
        timer = undefined;
        running = runRemaining();
      }, options.delayMs);
      timer.unref();
    },
    async stopRemaining() {
      leaderStopped = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
      await running;
    }
  };
}
