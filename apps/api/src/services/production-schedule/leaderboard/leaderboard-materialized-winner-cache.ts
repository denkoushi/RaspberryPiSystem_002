import { Prisma } from '@prisma/client';

import type { LeaderboardMaterializedWinners, PrismaClientLike } from '../row-resolver/max-product-no-winner-materialization.js';
import { buildProductionScheduleLeaderboardMaterializedWinners } from '../row-resolver/max-product-no-winner-materialization.js';
import { readLeaderboardShellSnapshotGenerationToken } from './leaderboard-shell-snapshot-generation.js';

type MaterializedWinnerCacheEntry = LeaderboardMaterializedWinners & {
  generationToken: string;
};

type InflightMaterializedWinnerBuild = {
  generationToken: string;
  promise: Promise<LeaderboardMaterializedWinners>;
};

type WinnerCache = { cachedEntry?: MaterializedWinnerCacheEntry; inflightBuild?: InflightMaterializedWinnerBuild };
let planning: WinnerCache = {};
let other: WinnerCache = {};

export function getCachedPlanningWinners(token: string) {
  return planning.cachedEntry?.generationToken === token ? planning.cachedEntry : undefined;
}

/**
 * decorations / planning board / shell / continue の同一世代の winner baseWhere を再利用する。
 * generationToken は readLeaderboardShellSnapshotGenerationToken /
 * readGrindingPlanningBoardSnapshotGenerationToken が返す leaderboard shell snapshot 世代文字列を渡す。
 * 非空の token を指定した場合は世代を再読込しない。
 */
export async function resolveLeaderboardMaterializedBaseWhereWithGenerationCache(
  prisma: PrismaClientLike,
  options?: { generationToken?: string }
): Promise<Prisma.Sql> {
  return (await resolveLeaderboardMaterializedWinnersWithGenerationCache(prisma, options)).baseWhere;
}

/** Planning can intersect bounded SQL candidates without transmitting the full winner array. */
export async function resolveLeaderboardMaterializedWinnersWithGenerationCache(
  prisma: PrismaClientLike,
  options?: { generationToken?: string; planningSnapshot?: boolean }
): Promise<LeaderboardMaterializedWinners> {
  // A non-transactional shell read can see winners newer than its token.
  const generationToken = options?.generationToken || await readLeaderboardShellSnapshotGenerationToken();
  const cache = options?.planningSnapshot ? planning : other;
  if (cache.cachedEntry?.generationToken === generationToken) return cache.cachedEntry;
  if (cache.inflightBuild?.generationToken === generationToken) {
    return cache.inflightBuild.promise.catch(() => buildProductionScheduleLeaderboardMaterializedWinners(prisma));
  }

  const promise = buildProductionScheduleLeaderboardMaterializedWinners(prisma)
    .then(winners => {
      const entry = { generationToken, ...winners };
      if (cache.inflightBuild?.promise === promise) cache.cachedEntry = entry;
      return entry;
    })
    .finally(() => {
      if (cache.inflightBuild?.promise === promise) cache.inflightBuild = undefined;
    });
  cache.inflightBuild = { generationToken, promise };
  return promise;
}

/** テスト用 */
export function clearLeaderboardMaterializedWinnerCacheForTests(): void {
  planning = {};
  other = {};
}
