import { Prisma } from '@prisma/client';
import { lockByTextKey } from '../../lib/advisory-lock.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { normalizeFseibanList } from './fseiban-list.js';
import { regenerateProductionScheduleGlobalRowRank } from './row-global-rank-generator.service.js';
import {
  GLOBAL_SHARED_LOCATION_KEY,
  LOCAL_TEMPORARY_OVERRIDE_TTL_MINUTES,
  type RankingScope
} from './due-management-ranking-scope-policy.service.js';

const fallbackTemporaryOverrides = new Map<
  string,
  { orderedFseibans: string[]; expiresAt: Date }
>();

const isMissingTemporaryOverrideTableError = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2021';

/** 自動生成の途中で、同じ保存先の順位が別の保存で変わったときのエラー。 */
export class GlobalRankChangedDuringGenerationError extends Error {
  constructor(readonly currentOrderedFseibans: string[]) {
    super('global_rank_changed_during_generation');
  }
}

async function readGlobalRankRows(client: Prisma.TransactionClient, locationKey: string): Promise<string[]> {
  // 以前の共有の行は、どの拠点の順位でもないので返さない。
  if (locationKey.trim() === GLOBAL_SHARED_LOCATION_KEY) {
    return [];
  }
  const rows = await client.productionScheduleGlobalRank.findMany({
    where: {
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      location: locationKey
    },
    orderBy: [{ priorityOrder: 'asc' }, { fseiban: 'asc' }],
    select: { fseiban: true }
  });
  return rows.map((row) => row.fseiban);
}

/** 保存先をロックし、ロック内で読んだ順位から新しい順位を決めて、製番順位と行順位を1つの取引で置き換える。 */
async function replaceGlobalRankInternal(params: {
  locationKey: string;
  resolveOrderedFseibans: (current: string[]) => string[];
  sourceType?: 'auto' | 'manual';
  saveTogether?: (tx: Prisma.TransactionClient) => Promise<void>;
}): Promise<{ orderedFseibans: string[]; previousOrderedFseibans: string[] }> {
  const sourceType = params.sourceType ?? 'manual';
  return prisma.$transaction(
    async (tx) => {
      // 待ちが DB 接続を持ち続けないよう、順番待ちに上限を置く。
      await tx.$queryRaw`SELECT set_config('lock_timeout', '10s', true)`;
      await lockByTextKey(tx, `due-management-global-rank:${params.locationKey}`);
      const previousOrderedFseibans = await readGlobalRankRows(tx, params.locationKey);
      const orderedFseibans = normalizeFseibanList(params.resolveOrderedFseibans(previousOrderedFseibans));
      await params.saveTogether?.(tx);
      await tx.productionScheduleGlobalRank.deleteMany({
        where: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          location: params.locationKey
        }
      });
      if (orderedFseibans.length > 0) {
        await tx.productionScheduleGlobalRank.createMany({
          data: orderedFseibans.map((fseiban, index) => ({
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            location: params.locationKey,
            fseiban,
            priorityOrder: index + 1,
            sourceType
          }))
        });
      }
      await regenerateProductionScheduleGlobalRowRank({ locationKey: params.locationKey, sourceType }, tx);
      return { orderedFseibans, previousOrderedFseibans };
    },
    { timeout: 60_000, maxWait: 10_000 }
  );
}

export async function listDueManagementGlobalRank(params: {
  locationKey: string;
  targetLocation?: string;
  scope?: RankingScope;
}): Promise<string[]> {
  const scope = params.scope ?? 'globalShared';
  if (scope === 'localTemporary') {
    const key = `${PRODUCTION_SCHEDULE_DASHBOARD_ID}::${params.targetLocation ?? params.locationKey}`;
    const now = new Date();
    const fallback = fallbackTemporaryOverrides.get(key);
    if (fallback && fallback.expiresAt > now) {
      return normalizeFseibanList(fallback.orderedFseibans);
    }
    fallbackTemporaryOverrides.delete(key);
    try {
      await prisma.productionScheduleGlobalRankTemporaryOverride.deleteMany({
        where: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          expiresAt: { lte: now }
        }
      });
      const override = await prisma.productionScheduleGlobalRankTemporaryOverride.findUnique({
        where: {
          csvDashboardId_targetLocation: {
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            targetLocation: params.targetLocation ?? params.locationKey
          }
        },
        select: { orderedFseibans: true }
      });
      if (override) {
        return normalizeFseibanList(override.orderedFseibans);
      }
    } catch (error) {
      if (!isMissingTemporaryOverrideTableError(error)) {
        throw error;
      }
    }
  }

  return readGlobalRankRows(prisma, params.locationKey);
}

export async function replaceDueManagementGlobalRank(params: {
  locationKey: string;
  targetLocation?: string;
  actorClientDeviceId?: string | null;
  scope?: RankingScope;
  temporaryTtlMinutes?: number;
  orderedFseibans: string[];
  sourceType?: 'auto' | 'manual';
  /** 指定すると、ロック内の現在の順位が順番まで同じときだけ書く。 */
  expectedPreviousOrderedFseibans?: string[];
}): Promise<string[]> {
  const scope = params.scope ?? 'globalShared';
  if (scope === 'localTemporary') {
    const orderedFseibans = normalizeFseibanList(params.orderedFseibans);
    const ttlMinutes = params.temporaryTtlMinutes ?? LOCAL_TEMPORARY_OVERRIDE_TTL_MINUTES;
    const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
    const targetLocation = params.targetLocation ?? params.locationKey;
    try {
      await prisma.productionScheduleGlobalRankTemporaryOverride.upsert({
        where: {
          csvDashboardId_targetLocation: {
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            targetLocation
          }
        },
        create: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          targetLocation,
          orderedFseibans,
          actorClientKey: params.actorClientDeviceId ?? null,
          expiresAt
        },
        update: {
          orderedFseibans,
          actorClientKey: params.actorClientDeviceId ?? null,
          expiresAt
        }
      });
    } catch (error) {
      if (!isMissingTemporaryOverrideTableError(error)) {
        throw error;
      }
      fallbackTemporaryOverrides.set(`${PRODUCTION_SCHEDULE_DASHBOARD_ID}::${targetLocation}`, {
        orderedFseibans,
        expiresAt
      });
    }
    return orderedFseibans;
  }
  const writeLocation =
    scope === 'locationScoped'
      ? params.locationKey
      : params.locationKey;
  const expected = params.expectedPreviousOrderedFseibans;
  const result = await replaceGlobalRankInternal({
    locationKey: writeLocation,
    resolveOrderedFseibans: (current) => {
      if (expected && (expected.length !== current.length || expected.some((value, index) => value !== current[index]))) {
        throw new GlobalRankChangedDuringGenerationError(current);
      }
      return params.orderedFseibans;
    },
    sourceType: params.sourceType
  });
  return result.orderedFseibans;
}

export async function mergeDueManagementGlobalRank(params: {
  locationKey: string;
  targetLocation?: string;
  scope?: RankingScope;
  prioritizedFseibans: string[];
  /** 順位と同じロック・同じ取引で書く処理。順位の保存が失敗したら一緒に取り消される。 */
  saveTogether?: (tx: Prisma.TransactionClient) => Promise<void>;
}): Promise<{ orderedFseibans: string[]; previousOrderedFseibans: string[] }> {
  const prioritized = normalizeFseibanList(params.prioritizedFseibans);
  return replaceGlobalRankInternal({
    locationKey:
      (params.scope ?? 'globalShared') === 'locationScoped'
        ? params.locationKey
        : params.locationKey,
    resolveOrderedFseibans: (existing) => [
      ...prioritized,
      ...existing.filter((fseiban) => !prioritized.includes(fseiban))
    ],
    sourceType: 'manual',
    saveTogether: params.saveTogether
  });
}
