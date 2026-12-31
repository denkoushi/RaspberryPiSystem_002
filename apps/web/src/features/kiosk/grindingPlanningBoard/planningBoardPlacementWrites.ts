import { getKioskGrindingPlanningBoardSnapshot, updateKioskGrindingPlanningBoardPlacements } from '../../../api/domains/production-schedule/grinding-planning-board';

import { supportsBoardPlacements } from './offline/usePlanningBoardOfflineConfig';
import { planningBoardItemResource } from './planningBoardItemResource';
import { buildDropPlacement, buildPlacement, placementGroups, projectPlacements, reanchor, restoreGroups, type PlacementOperation } from './planningBoardPlacements';
import { USE_PLACEMENTS } from './planningBoardPlacementSwitch';
import { isPendingPlanningTestBar } from './planningBoardReorderBand';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';

import type { laneAlternation } from './gantt/planningBoardAlternateOrder';
import type { ResourceOrderSnapshot } from './planningBoardPageModel';
import type { OrderRefusal } from './planningBoardWriteRecovery';
import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { KioskGrindingPlanningBoardQuery } from '../../../api/domains/production-schedule/grinding-planning-board';
import type { GrindingPlanningBoardItem as Item, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

export function movedLaneRevision(resource: string, saved?: PlanningBoardWriteResult, sentLanes?: ReadonlyMap<string, string>) {
  const sent = sentLanes?.get(resource);
  return sent && sent === saved?.previousLaneRevisions?.[resource] ? saved?.laneRevisions?.[resource] : undefined;
}

export const pinChange = (order: ResourceOrderSnapshot, itemId: string) =>
    order.pin?.itemId === itemId ? { orderPinned: order.pin.pinned } : {};

// The moved-bar preview needs a boolean synchronously, including when it wraps the write.
export function enqueueOrder(enqueue: (write: PlanningBoardWrite) => boolean, write: PlanningBoardWrite): true | OrderRefusal {
  let refusal: OrderRefusal = 'changed';
  return enqueue({ ...write, onRefused: reason => { refusal = reason; } }) || refusal;
}

export function placementWrites(enqueue: (write: PlanningBoardWrite) => boolean, items: { current: Item[] }, order: string[],
  tests: GrindingPlanningBoardTestBar[], local: boolean, supported?: readonly string[], query?: KioskGrindingPlanningBoardQuery,
  board?: Parameters<typeof buildPlacement>[4], accept?: (result: PlanningBoardWriteResult) => void,
  alternate?: ReturnType<typeof laneAlternation>, pending?: (seiban: string) => boolean) {
  const enabled = () => {
    const available = supported?.includes('placements') ?? supportsBoardPlacements();
    return USE_PLACEMENTS && (available ?? !local);
  };

  function submit(write: PlanningBoardWrite, op: PlacementOperation, moving: Map<string, Item>, origin?: ResourceOrderSnapshot) {
    const submittedItems = items.current;
    const payload = op.payload;
    // Undo uses the original rank neighbours, including corrections on the destination lane.
    const groups = origin ? [...new Set([...moving.values()].map(planningBoardItemResource))].flatMap(resource => {
      const cd = resource ?? '未設定';
      const ids = !alternate && cd === origin.resourceCd ? origin.itemIds
        : planningBoardLaneBars(cd, items.current, tests, order, board).map(i => i.itemId);
      return placementGroups(cd, ids, moving, true);
    }) : [];
    const pins = new Set(payload.placements.flatMap(g => g.items.filter(i => i.orderPinned !== undefined).map(i => i.itemId)));
    for (const group of groups) for (const ref of group.items) {
      if (pins.has(ref.itemId)) ref.orderPinned = !!moving.get(ref.itemId)!.orderPinned;
    }
    payload.laneCategory = query?.category;
    payload.dueSource = query?.dueSource;
    let fallback = false;
    return enqueueOrder(enqueue, { ...write, localRequest: op, viewedProcesses: { ...board, testBars: tests }, itemIds: local ? [...moving.keys()] : write.itemIds, skipBoardRefresh: false,
      apply: display => {
        const before = display.testBars ?? tests;
        const projected = projectPlacements(display.items, display.order, payload, op.restoreRuns, board, before);
        const testRanks = new Map(display.testRanks);
        projected.testBars.forEach((bar, i) => {
          if (bar.alternateRank !== before[i]!.alternateRank) testRanks.set(bar.itemId, bar.alternateRank);
        });
        return { ...display, ...projected, testRanks };
      },
      save: async context => {
        const body = structuredClone(payload);
        for (const g of body.placements) for (const ref of g.items) {
          const current = context.item(moving.get(ref.itemId)!);
          ref.itemRevision = current.itemRevision;
          ref.overrideVersion = current.version;
        }
        const read = context.placementBoard;
        if (read) {
          reanchor(body, (cd, latest) => planningBoardLaneBars(cd, latest ? read.items : submittedItems, latest ? read.testBars ?? tests : tests,
            latest ? read.registeredFseibans ?? order : order, latest && read.category ? read : board).filter(i => !isPendingPlanningTestBar(i)).map(i => i.itemId));
          payload.placements = body.placements;
        }
        try { return await updateKioskGrindingPlanningBoardPlacements(body); }
        catch (error) {
          const response = (error as { response?: { status: number; data?: { errorCode?: string } } }).response;
          if (response?.status === 404) {
            fallback = true;
            return write.save(context);
          }
          if (!query || response?.status !== 409 || response.data?.errorCode !== 'STALE_PLANNING_BOARD_ANCHOR') throw error;
          const fresh = await getKioskGrindingPlanningBoardSnapshot(query);
          const rows = new Map(fresh.items.map(i => [i.itemId, i]));
          if (fresh.category !== query.category || body.placements.some(g => g.items.some(i =>
            rows.get(i.itemId)?.itemRevision !== i.itemRevision || rows.get(i.itemId)?.version !== i.overrideVersion))) throw error;
          reanchor(body, (cd, latest) => planningBoardLaneBars(cd, latest ? fresh.items : submittedItems, latest ? fresh.testBars : tests,
            latest ? fresh.registeredFseibans : order, latest ? fresh : board).filter(i => !isPendingPlanningTestBar(i)).map(i => i.itemId));
          const result = await updateKioskGrindingPlanningBoardPlacements(body);
          payload.placements = body.placements;
          return result;
        }
      },
      onSaved: (result, lanes) => {
        if (origin && !fallback) {
          origin.undoPlacement = { operationType: 'placements', restoresMove: op.moveKey, movedIds: op.movedIds,
            restoreRuns: groups.map(({ items, ...anchors }) => ({ ...anchors, itemIds: items.map(i => i.itemId) })),
            payload: { restore: true, placements: restoreGroups(groups, result.restorePositions) } };
        }
        if (!fallback && write.localRequest?.operationType !== 'resource-order/bulk') accept?.(result);
        return write.onSaved?.(result, lanes);
      }
    });
  }

  function place(write: PlanningBoardWrite, origin?: ResourceOrderSnapshot): true | OrderRefusal {
    const legacy = () => !local && !write.targets && write.seibans.some(id => pending?.(id)) ? 'seiban' as const : enqueueOrder(enqueue, write);
    if (!write.localRequest || !enabled() || origin?.resourceCd === '未設定') return legacy();
    const built = buildPlacement(write.localRequest, items.current, order, tests, board);
    if (built === null) return true;
    if (!built) return legacy();
    const moveKey = local && origin ? ('moveKey' in write.localRequest && write.localRequest.moveKey || crypto.randomUUID()) : undefined;
    return submit(write, { operationType: 'placements', moveKey, payload: { placements: built.placements },
      movedIds: built.movedIds }, built.moving, origin);
  }

  function drop(item: Item, target: ResourceOrderSnapshot, origin: ResourceOrderSnapshot, saved: (result: PlanningBoardWriteResult) => void,
    legacy: () => void, moveKey?: string) {
    if (!enabled() || origin.resourceCd === '未設定' || target.resourceCd === '未設定') return;
    const lane = planningBoardLaneBars(target.resourceCd, items.current, tests, order, board);
    const built = buildDropPlacement(item, target, lane);
    if (!built) return;
    const { moving, placements } = built;
    const transfer = origin.resourceCd !== target.resourceCd;
    let fallback = false;
    return submit({ label: transfer ? '資源CD' : '順番', successLabel: transfer ? '資源CDと順番' : undefined,
      order: true, laneResources: transfer ? [origin.resourceCd, target.resourceCd] : [target.resourceCd],
      affectsLoad: transfer, itemIds: [...moving.keys()], seibans: [...moving.values()].map(i => i.fseiban), apply: display => display,
      save: async () => { fallback = true; return {}; }, onSaved: result => { if (fallback) legacy(); else saved(result); }
    }, { operationType: 'placements', moveKey: moveKey ?? (local ? crypto.randomUUID() : undefined), payload: { placements },
      movedIds: [item.itemId] }, moving, origin);
  }

  function undo(origin: ResourceOrderSnapshot | undefined, done: () => void, legacy: () => void, pending: (id: string) => boolean): true | OrderRefusal | undefined {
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
    const laneResources = [...new Set([...op.payload.placements.map(g => g.resourceCd), ...members.map(planningBoardItemResource)])];
    let fallback = false;
    return submit({ label: laneResources.length > 1 ? '資源CDを戻す' : '順番を戻す', laneResources, order: true,
      itemIds: [...moving.keys()], seibans: members.map(i => i.fseiban), affectsLoad: laneResources.length > 1,
      apply: display => display, save: async () => { fallback = true; return {}; },
      onSaved: () => { if (fallback) legacy(); else done(); }
    }, op, moving);
  }
  return { place, drop, undo, enabled };
}
