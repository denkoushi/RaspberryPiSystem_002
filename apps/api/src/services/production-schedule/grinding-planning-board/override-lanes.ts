import type { Prisma, ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

import { ApiError } from '../../../lib/errors.js';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { normalizeProductionScheduleResourceCd, type getResourceCategoryPolicy } from '../policies/resource-category-policy.service.js';
import { resolvePieceOverrideBase } from './piece-override-base.js';
import { asRowData, type CurrentProjection, type OverrideRequest, type PlanningState, valueAsString } from './shared.js';
import { readOverrides, readWinnerRowsByIds } from './source.js';
import { readPlanningLanes, readPlanningTestBars } from './test-bars.js';

export type CheckedLanes = { category?: GrindingPlanningBoardCategory; current: CurrentProjection; resources: (string | null)[]; testBars: GrindingPlanningBoardTestBar[] };

/** Reads the lanes an override save touches, after the state lock and before row locks. */
export async function readOverrideLanes(params: { strictLanes?: boolean; client: Prisma.TransactionClient; siteKey: string; dueSource?: 'excel' | 'scaw'; laneCategory?: GrindingPlanningBoardCategory;
  testRanks?: readonly OverrideRequest[]; requests: readonly OverrideRequest[]; sourceRowIds: ReadonlyMap<string, string>; policy: Awaited<ReturnType<typeof getResourceCategoryPolicy>> },
state: PlanningState, rowsToLock: string[]): Promise<CheckedLanes | undefined> {
  const edited = params.requests.filter((request) => params.strictLanes || request.alternateRank !== undefined || request.entered !== undefined ||
    request.resourceCd !== undefined || request.due !== undefined || request.specialDue !== undefined);
  const rows = new Map((edited.length ? await readWinnerRowsByIds(params.client, rowsToLock) : []).map((row) => [row.id, row.rowData]));
  const parents = new Map(edited.flatMap(({ itemId }) => {
    const row = rows.get(params.sourceRowIds.get(itemId)!);
    return row ? [[itemId, { id: buildGrindingPlanningBoardRowItemId(row), resource: normalizeProductionScheduleResourceCd(valueAsString(asRowData(row), 'FSIGENCD')) || null }] as const] : [];
  }));
  const overrides = edited.length ? await readOverrides(params.client, params.siteKey, [...parents.keys(), ...[...parents.values()].map(({ id }) => id)]) : new Map<string, ProductionScheduleGrindingPlanningBoardOverride>();
  const resources = new Set<string | null>();
  for (const request of edited) {
    const parent = parents.get(request.itemId);
    if (!parent) continue;
    const from = resolvePieceOverrideBase(overrides, request.itemId, parent.id)?.overrideResourceCd ?? parent.resource;
    resources.add(from == null ? null : normalizeProductionScheduleResourceCd(from));
    if (request.resourceCd !== undefined) resources.add(request.resourceCd == null ? parent.resource : normalizeProductionScheduleResourceCd(request.resourceCd));
  }
  const { testBars } = resources.size || params.testRanks?.length ? await readPlanningTestBars(params.client, params.siteKey,
    params.testRanks?.length ? undefined : [...resources].filter((resource): resource is string => resource != null)) : { testBars: [] };
  for (const request of params.testRanks ?? []) {
    const bar = testBars.find((item) => item.itemId === request.itemId);
    if (!bar) throw new ApiError(409, 'テスト加工が更新されています。再読み込みしてください', undefined, 'STALE_TEST_BAR');
    resources.add(bar.resourceCd);
    if (request.resourceCd) resources.add(normalizeProductionScheduleResourceCd(request.resourceCd));
  }
  if (resources.size) {
    const resourceCds = [...resources];
    const pane = await readPlanningLanes(params.client, params.siteKey, state, params.policy, params.dueSource,
      resourceCds.filter((resource): resource is string => resource != null), [], { extraRowIds: rowsToLock, placementOnly: true, category: params.laneCategory });
    return { current: pane, resources: resourceCds, testBars, category: params.laneCategory };
  }
  return undefined;
}
