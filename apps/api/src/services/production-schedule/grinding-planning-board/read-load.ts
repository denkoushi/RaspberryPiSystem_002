import { createHash } from 'node:crypto';
import { env } from '../../../config/env.js';
import { loadSourceKey, readLoadSourceChanges, readWithLoadSource, type LoadRead } from './load-source-cache.js';
import { readScheduleRowPresence } from '../schedule-row-presence.service.js';
import { readScheduleSourceExcludedFseibans, withScheduleSourceWhere } from './schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes } from '../grinding-planning-board-resource-minutes.service.js';
import { Prisma } from '@prisma/client';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import type { GrindingPlanningBoardScheduleSource, GrindingPlanningBoardCategory, GrindingPlanningBoardLoadResponse } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import { getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { getCachedPlanningWinners, resolveLeaderboardMaterializedWinnersWithGenerationCache } from '../leaderboard/leaderboard-materialized-winner-cache.js';
import { buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { readGrindingPlanningBoardLoadSummary } from '../grinding-planning-board-load-summary.js';
import { planningPlantScope, type PlanningBoardPlant, isCategoryResource } from './shared.js';
import { readResourcePlantCodes } from '../resource-master.service.js';
import { createBuildLimiter, createPayloadBuildQueue } from './payload-build-queue.js';
import { readSourceSnapshot } from './planning-source-delta.js';
import { readPlanningSnapshotGenerationDetails } from './state.js';
import { readAsOf } from './read-as-of.js';

const enqueuePlanningLoad = createPayloadBuildQueue<
  Parameters<typeof getGrindingPlanningBoardLoad>[0], GrindingPlanningBoardLoadResponse
>(createBuildLimiter(2));
let planningLoadOrder = 0;

export async function getGrindingPlanningBoardLoad(params: {
  plant?: PlanningBoardPlant;
  scheduleSource?: GrindingPlanningBoardScheduleSource;
  siteKey: string;
  category: GrindingPlanningBoardCategory;
}): Promise<GrindingPlanningBoardLoadResponse> {
  const run = (context: typeof params, cacheOnly: boolean) => env.GRINDING_PLANNING_BOARD_LOAD_SOURCE_CACHE_ENABLED
    ? readWithLoadSource((client, access) => readPlanningLoad(client, context, cacheOnly, access))
    : readAsOf(client => readPlanningLoad(client, context, cacheOnly));
  const cached = await run(params, true);
  if (cached) return cached;
  const key = JSON.stringify([params.siteKey, params.plant ?? 'mishima', params.scheduleSource ?? 'both', params.category]);
  const enqueue = () => {
    // A unique token allows joining only a waiting build, before its readAsOf starts.
    const order = ++planningLoadOrder;
    return enqueuePlanningLoad(key, { order, token: String(order), context: params },
      async context => (await run(context, false))!);
  };
  const { promise, shared } = enqueue();
  try {
    return await promise;
  } catch (error) {
    if (!shared) throw error;
    return enqueue().promise;
  }
}

async function readPlanningLoad(client: Prisma.TransactionClient, params: Parameters<typeof getGrindingPlanningBoardLoad>[0], cacheOnly: boolean, access?: LoadRead) {
  const snapshot = access ? undefined : await readSourceSnapshot(client);
  const perf = createGrindingPlanningBoardPerformance('grinding-planning-board/load');
  const generationBeforeRead = await perf.measure('generationBefore', () => readPlanningSnapshotGenerationDetails(params.siteKey, undefined, client));
  const generationBefore = generationBeforeRead.loadGenerationToken;
  const cached = getCachedPlanningWinners(generationBeforeRead.leaderboardGenerationToken);
  if (cacheOnly && !cached) return;
  const [winners, policy, { sendai }] = await perf.measure('baseWhereAndPolicy', () => Promise.all([
    cached ?? resolveLeaderboardMaterializedWinnersWithGenerationCache(client, { planningSnapshot: true, generationToken: generationBeforeRead.leaderboardGenerationToken }),
    getResourceCategoryPolicy({ siteKey: params.siteKey }, client), readResourcePlantCodes(client)
  ]));
  const excludedFseibans = await readScheduleSourceExcludedFseibans(params.scheduleSource, undefined, client);
  const resourceMinutes = await getGrindingPlanningBoardResourceMinutes({ siteKey: params.siteKey }, client);
  const loadPresence = await readScheduleRowPresence(client);
  const where = buildProductionScheduleDashboardBaseWhereWithMaterializedMaxProductNoWinners(PRODUCTION_SCHEDULE_DASHBOARD_ID, [...winners.winnerRowIds], { useCCollation: true });
  const plantScope = planningPlantScope(sendai, params.plant);
  const plant = plantScope.where();
  const source = access && {
    access, where, key: loadSourceKey(generationBeforeRead, await readLoadSourceChanges(client)),
    summaryKey: createHash('sha256').update(JSON.stringify([params.siteKey, generationBefore,
      plant.values, policy, excludedFseibans, resourceMinutes])).digest('hex'),
    inPlant: plantScope.includes
  };
  const summary = await perf.measure('loadSummary', () => readGrindingPlanningBoardLoadSummary({
    source, resourceMinutes, rowPresenceCutoff: loadPresence.cutoff,
    client,
    leaderboardMaterializedBaseWhere: Prisma.sql`${withScheduleSourceWhere(where, excludedFseibans)} ${plant}`,
    excludedFseibans,
    siteKey: params.siteKey,
    category: params.category,
    isResourceInPlant: plantScope.includes,
    isResourceInCategory: (resourceCd, category) => plantScope.includes(resourceCd) && isCategoryResource(resourceCd, category, policy),
    cache: {
      plant: params.plant ?? 'mishima',
      scheduleSource: params.scheduleSource ?? 'both',
      snapshot, presenceKey: loadPresence.key,
      generationToken: generationBefore,
      owner: prisma,
      performance: perf
    }
  }, cacheOnly));
  perf.flush();
  return summary;
}
