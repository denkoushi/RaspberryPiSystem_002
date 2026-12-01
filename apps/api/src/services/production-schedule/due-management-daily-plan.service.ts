import type { Prisma } from '@prisma/client';

import { toJstDate } from '../../lib/jst-date.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { buildDueManagementDailyPlanSeed } from './due-management-carryover.service.js';
import { dueManagementLearningEventRepository } from './due-management-learning-event.repository.js';
import { mergeDueManagementGlobalRank } from './due-management-global-rank.service.js';
import { resolveRankingScopePolicy } from './due-management-ranking-scope-policy.service.js';
import { normalizeFseibanList } from './fseiban-list.js';

const getTodayPlanDate = (): Date => toJstDate(new Date());

const toDateKey = (date: Date): string => date.toISOString().slice(0, 10);

export type DueManagementDailyPlan = {
  planDate: string;
  status: string;
  confirmedAt: string | null;
  updatedAt: string | null;
  items: Array<{
    fseiban: string;
    isInTodayTriage: boolean;
    isCarryover: boolean;
  }>;
  orderedFseibans: string[];
};

export async function getDueManagementDailyPlan(params: {
  locationKey: string;
  selectedFseibans: string[];
}): Promise<DueManagementDailyPlan> {
  const { locationKey } = params;
  const planDate = getTodayPlanDate();
  const plan = await prisma.productionScheduleDailyPlan.findUnique({
    where: {
      csvDashboardId_location_planDate: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: locationKey,
        planDate
      }
    },
    include: {
      items: {
        orderBy: [{ priorityOrder: 'asc' }, { fseiban: 'asc' }],
        select: { fseiban: true }
      }
    }
  });

  const orderedFseibans = plan?.items.map((item) => item.fseiban) ?? [];
  if (orderedFseibans.length > 0) {
    const selectedSet = new Set(normalizeFseibanList(params.selectedFseibans));
    return {
      planDate: toDateKey(planDate),
      status: plan?.status ?? 'draft',
      confirmedAt: plan?.confirmedAt?.toISOString() ?? null,
      updatedAt: plan?.updatedAt?.toISOString() ?? null,
      items: orderedFseibans.map((fseiban) => ({
        fseiban,
        isInTodayTriage: selectedSet.has(fseiban),
        isCarryover: !selectedSet.has(fseiban)
      })),
      orderedFseibans
    };
  }

  const seeded = await buildDueManagementDailyPlanSeed({
    locationKey,
    selectedFseibans: params.selectedFseibans
  });

  return {
    planDate: toDateKey(planDate),
    status: plan?.status ?? 'draft',
    confirmedAt: plan?.confirmedAt?.toISOString() ?? null,
    updatedAt: plan?.updatedAt?.toISOString() ?? null,
    items: seeded.items,
    orderedFseibans: seeded.orderedFseibans
  };
}

export async function replaceDueManagementDailyPlan(params: {
  locationKey: string;
  orderedFseibans: string[];
}): Promise<DueManagementDailyPlan> {
  const { locationKey } = params;
  const orderedFseibans = normalizeFseibanList(params.orderedFseibans);
  const planDate = getTodayPlanDate();

  const savePlan = async (tx: Prisma.TransactionClient) => {
    const plan = await tx.productionScheduleDailyPlan.upsert({
      where: {
        csvDashboardId_location_planDate: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          location: locationKey,
          planDate
        }
      },
      create: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: locationKey,
        planDate,
        status: 'draft'
      },
      update: {
        status: 'draft',
        confirmedAt: null
      },
      select: {
        id: true,
        status: true,
        confirmedAt: true,
        updatedAt: true
      }
    });

    await tx.productionScheduleDailyPlanItem.deleteMany({
      where: {
        planId: plan.id
      }
    });

    if (orderedFseibans.length > 0) {
      await tx.productionScheduleDailyPlanItem.createMany({
        data: orderedFseibans.map((fseiban, index) => ({
          planId: plan.id,
          fseiban,
          priorityOrder: index + 1
        }))
      });
    }

    return plan;
  };

  const scopePolicy = resolveRankingScopePolicy({
    actorLocation: locationKey,
    targetLocation: locationKey,
    requestedScope: 'globalShared'
  });
  const saved: { plan?: Awaited<ReturnType<typeof savePlan>> } = {};
  const { orderedFseibans: mergedGlobalRank, previousOrderedFseibans } = await mergeDueManagementGlobalRank({
    locationKey: scopePolicy.rankLocationKey,
    targetLocation: locationKey,
    scope: scopePolicy.scope,
    prioritizedFseibans: orderedFseibans,
    saveTogether: async (tx) => {
      saved.plan = await savePlan(tx);
    }
  });
  const result = saved.plan;
  if (!result) throw new Error('daily plan was not saved');
  await dueManagementLearningEventRepository.saveDecisionEvent({
    locationKey: scopePolicy.targetLocation,
    sourceType: 'manual',
    orderedFseibans: mergedGlobalRank,
    previousOrderedFseibans,
    proposalOrderedFseibans: orderedFseibans,
    reorderDeltaRatio: null,
    metadata: {
      from: 'daily_plan_replace',
      actorLocation: locationKey,
      targetLocation: locationKey,
      scope: scopePolicy.scope
    }
  });

  return {
    planDate: toDateKey(planDate),
    status: result.status,
    confirmedAt: result.confirmedAt?.toISOString() ?? null,
    updatedAt: result.updatedAt?.toISOString() ?? null,
    items: orderedFseibans.map((fseiban) => ({
      fseiban,
      isInTodayTriage: true,
      isCarryover: false
    })),
    orderedFseibans
  };
}
