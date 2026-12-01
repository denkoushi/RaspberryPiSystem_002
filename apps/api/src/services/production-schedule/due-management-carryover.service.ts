import { toJstDate } from '../../lib/jst-date.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { listDueManagementGlobalRank } from './due-management-global-rank.service.js';
import { resolveRankingScopePolicy } from './due-management-ranking-scope-policy.service.js';
import { normalizeFseibanList } from './fseiban-list.js';

const DAY_MS = 24 * 60 * 60 * 1000;

const getJstDate = (offsetDays = 0): Date => toJstDate(new Date(Date.now() + offsetDays * DAY_MS));

type CarryoverItem = {
  fseiban: string;
  isInTodayTriage: boolean;
  isCarryover: boolean;
};

export async function buildDueManagementDailyPlanSeed(params: {
  locationKey: string;
  selectedFseibans: string[];
}): Promise<{ orderedFseibans: string[]; items: CarryoverItem[] }> {
  const selected = normalizeFseibanList(params.selectedFseibans);
  const selectedSet = new Set<string>(selected);

  const yesterdayPlanDate = getJstDate(-1);
  const yesterdayPlan = await prisma.productionScheduleDailyPlan.findUnique({
    where: {
      csvDashboardId_location_planDate: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        location: params.locationKey,
        planDate: yesterdayPlanDate
      }
    },
    include: {
      items: {
        orderBy: [{ priorityOrder: 'asc' }, { fseiban: 'asc' }],
        select: { fseiban: true }
      }
    }
  });

  const previousOrdered = yesterdayPlan?.items.map((item) => item.fseiban) ?? [];
  const scopePolicy = resolveRankingScopePolicy({
    actorLocation: params.locationKey,
    targetLocation: params.locationKey,
    requestedScope: 'globalShared'
  });
  const globalOrdered = await listDueManagementGlobalRank({
    locationKey: scopePolicy.rankLocationKey,
    targetLocation: params.locationKey,
    scope: scopePolicy.scope
  });
  const base = normalizeFseibanList([
    ...previousOrdered,
    ...globalOrdered,
    ...selected
  ]);

  const selectedOrdered = base.filter((fseiban) => selectedSet.has(fseiban));
  const carryovers = base.filter((fseiban) => !selectedSet.has(fseiban));
  const orderedFseibans = [...selectedOrdered, ...carryovers];

  const items = orderedFseibans.map((fseiban) => ({
    fseiban,
    isInTodayTriage: selectedSet.has(fseiban),
    isCarryover: !selectedSet.has(fseiban)
  }));

  return { orderedFseibans, items };
}
