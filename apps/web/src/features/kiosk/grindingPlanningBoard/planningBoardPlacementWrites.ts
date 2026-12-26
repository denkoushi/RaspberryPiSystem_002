import { getKioskGrindingPlanningBoardSnapshot, updateKioskGrindingPlanningBoardPlacements } from '../../../api/domains/production-schedule/grinding-planning-board';

import { supportsBoardPlacements } from './offline/usePlanningBoardOfflineConfig';
import { planningBoardItemResource } from './planningBoardItemResource';
import { buildPlacement, placementGroups, projectPlacements, reanchor, restoreGroups, type PlacementOperation } from './planningBoardPlacements';
import { USE_PLACEMENTS } from './planningBoardPlacementSwitch';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';

import type { ResourceOrderSnapshot } from './planningBoardPageModel';
import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { KioskGrindingPlanningBoardQuery } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

/** A write that goes through placements; `legacy` builds the previous kind of write for the cases placements cannot take (undefined: nothing to save). */
type Write = PlanningBoardWrite & { legacy?: () => PlanningBoardWrite | undefined };

export function movedLaneRevision(resource: string, saved?: PlanningBoardWriteResult, sentLanes?: ReadonlyMap<string, string>) {
  const sent = sentLanes?.get(resource);
  return sent && sent === saved?.previousLaneRevisions?.[resource] ? saved?.laneRevisions?.[resource] : undefined;
}

export const pinChange = (order: ResourceOrderSnapshot, itemId: string) =>
    order.pin?.itemId === itemId ? { orderPinned: order.pin.pinned } : {};

export function placementWrites(enqueue: (write: PlanningBoardWrite) => boolean, items: { current: Item[] }, order: string[],
  tests: readonly GrindingPlanningBoardTestBar[], local: boolean, supported?: readonly string[], query?: KioskGrindingPlanningBoardQuery,
  board?: Parameters<typeof buildPlacement>[4]) {
  const enabled = () => {
    const available = supported?.includes('placements') ?? supportsBoardPlacements();
    return USE_PLACEMENTS && (available ?? !local);
  };
  const mixed = (resources: readonly (string | null)[]) => tests.some(t => !t.deletedAt && !t.isCompleted && resources.includes(t.resourceCd));

  function submit(write: Write, op: PlacementOperation, moving: Map<string, Item>, origin?: ResourceOrderSnapshot) {
    const payload = op.payload;
    payload.laneCategory = query?.category;
    payload.dueSource = query?.dueSource;
    let fallback = false;
    return enqueue({ ...write, localRequest: op, itemIds: local ? [...moving.keys()] : write.itemIds, skipBoardRefresh: false,
      apply: display => ({ ...display, items: projectPlacements(display.items, display.order, payload, op.restoreRuns) }),
      save: async context => {
        const body = structuredClone(payload);
        for (const g of body.placements) for (const ref of g.items) {
          const current = context.item(moving.get(ref.itemId)!);
          ref.itemRevision = current.itemRevision;
          ref.overrideVersion = current.version;
        }
        try { return await updateKioskGrindingPlanningBoardPlacements(body); }
        catch (error) {
          const response = (error as { response?: { status: number; data?: { errorCode?: string } } }).response;
          if (response?.status === 404) {
            fallback = true;
            const old = write.legacy ? write.legacy() : write;
            if (!old) throw error;
            return old.save(context);
          }
          if (!query || response?.status !== 409 || response.data?.errorCode !== 'STALE_PLANNING_BOARD_ANCHOR') throw error;
          const board = await getKioskGrindingPlanningBoardSnapshot(query);
          const rows = new Map(board.items.map(i => [i.itemId, i]));
          if (board.category !== query.category || body.placements.some(g => g.items.some(i =>
            rows.get(i.itemId)?.itemRevision !== i.itemRevision || rows.get(i.itemId)?.version !== i.overrideVersion))) throw error;
          reanchor(body, (cd, latest) => planningBoardLaneBars(cd, latest ? board.items : items.current, undefined,
            latest ? board.registeredFseibans : order).map(i => i.itemId));
          return updateKioskGrindingPlanningBoardPlacements(body);
        }
      },
      onSaved: (result, lanes) => {
        if (origin && !fallback) {
          const groups = placementGroups(origin.resourceCd, origin.itemIds, moving, true);
          origin.undoPlacement = { operationType: 'placements', restoresMove: op.moveKey,
            restoreRuns: groups.map(({ items, ...anchors }) => ({ ...anchors, itemIds: items.map(i => i.itemId) })),
            payload: { restore: true, placements: restoreGroups(groups, result.restorePositions) } };
        }
        return write.onSaved?.(result, lanes);
      }
    });
  }

  function place(write: Write, origin?: ResourceOrderSnapshot) {
    const previous = () => { const old = write.legacy ? write.legacy() : write; return !old || enqueue(old); };
    if (!write.localRequest || !enabled() || mixed(write.laneResources ?? []) || origin?.pin || origin?.resourceCd === '未設定') return previous();
    const built = buildPlacement(write.localRequest, items.current, order, tests, board);
    if (built === null) return true;
    if (!built || (origin && [...built.moving.keys()].some(id => !origin.itemIds.includes(id)))) return previous();
    const moveKey = local && origin ? ('moveKey' in write.localRequest && write.localRequest.moveKey || crypto.randomUUID()) : undefined;
    return submit(write, { operationType: 'placements', moveKey, payload: { placements: built.placements } }, built.moving, origin);
  }

  function undo(origin: ResourceOrderSnapshot | undefined, done: () => void, legacy: () => void, pending: (id: string) => boolean) {
    if (!origin?.undoPlacement || !enabled()) return;
    const op = structuredClone(origin.undoPlacement);
    const refs = op.payload.placements.flatMap(g => g.items);
    const byId = new Map(items.current.map(i => [i.itemId, i]));
    const moving = new Map<string, Item>();
    for (const ref of refs) {
      const item = byId.get(ref.itemId);
      if (!item || item.isCompleted || pending(item.fseiban)) return;
      Object.assign(ref, { itemRevision: item.itemRevision, overrideVersion: item.version, expectedMountedResourceCd: item.mountedResourceCd ?? null });
      moving.set(item.itemId, item);
    }
    const members = [...moving.values()];
    const laneResources = [...new Set([origin.resourceCd, ...members.map(planningBoardItemResource)])];
    if (mixed(laneResources)) return;
    let fallback = false;
    return submit({ label: laneResources.length > 1 ? '資源CDを戻す' : '順番を戻す', laneResources, order: true,
      itemIds: [...moving.keys()], seibans: members.map(i => i.fseiban), affectsLoad: laneResources.length > 1,
      apply: display => display, save: async () => { fallback = true; return {}; },
      onSaved: () => { if (fallback) legacy(); else done(); }
    }, op, moving);
  }
  return { place, undo };
}
