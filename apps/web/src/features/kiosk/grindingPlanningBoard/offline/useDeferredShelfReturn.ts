import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';

import { forgetShelfReturn, returnItemToOrigin, type ResourceOrderHistory, type ResourceOrderSnapshot } from '../planningBoardPageModel';
import { resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import type { usePlanningBoardOffline } from './planningBoardOfflineContext';
import type { usePlanningBoardPageGantt } from '../usePlanningBoardPageGantt';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

export type ShelfRestore = { order: ResourceOrderSnapshot; action: 'restore' | 'undo'; onSaved: () => void };

type Options = Pick<Parameters<typeof usePlanningBoardPageGantt>[0], 'historyScope' | 'resourceOrderHistory' | 'currentItemsRef' |
  'writeQueue' | 'setResourceOrderHistory' | 'allocation'> & Pick<ReturnType<typeof usePlanningBoardOffline>, 'gate' | 'outbox'> & {
  capacityPending: boolean;
  orderActionsBlocked: boolean;
  disabled: boolean;
  placementsEnabled: () => boolean;
  snapshotResourceOrder: (resource: string) => ResourceOrderSnapshot;
  restoreResourceOrder: (entry: ResourceOrderHistory, shelf: ShelfRestore) => boolean | undefined;
  reportOrder: (reason: 'busy' | 'blocked' | 'changed', action: ShelfRestore['action']) => void;
};

export function useDeferredShelfReturn({ historyScope, resourceOrderHistory, currentItemsRef, writeQueue, setResourceOrderHistory,
  allocation, gate, outbox, capacityPending, orderActionsBlocked, disabled, placementsEnabled, snapshotResourceOrder, restoreResourceOrder, reportOrder }: Options) {
  const waiting = useRef(new Map<string, GrindingPlanningBoardItem>()).current;
  const [, wake] = useReducer((n: number) => n + 1, 0);
  const localSave = useRef<Promise<boolean> | undefined>(undefined);
  const cancelReturn = (id: string) => waiting.delete(id);
  useLayoutEffect(() => {
    const clear = () => { waiting.clear(); localSave.current = undefined; };
    const unsubscribe = gate.subscribeReadOnly(clear);
    return () => { unsubscribe(); clear(); };
  }, [gate, historyScope, waiting]);

  const run = (dragged: GrindingPlanningBoardItem, deferred: boolean) => {
    const { itemId } = dragged;
    const entry = resourceOrderHistory.filter(previous => previous.scope === historyScope && previous.shelfItemId === itemId).at(-1);
    const origin = entry?.orders[0];
    const item = currentItemsRef.current.find(candidate => candidate.itemId === itemId);
    const ids = new Set([itemId, ...(origin?.undoPlacement?.payload.placements.flatMap(group => group.items.map(ref => ref.itemId)) ?? [])]);
    const pending = writeQueue.pendingForShelf(ids);
    if (!capacityPending && (!writeQueue.blocked || writeQueue.pending)) {
      if (outbox?.saving || localSave.current || pending === 'wait' || (!pending && writeQueue.pending)) return 'wait';
      if (pending && (deferred || !origin?.undoPlacement || !placementsEnabled() || orderActionsBlocked)) return 'wait';
      const members = currentItemsRef.current.filter(row => ids.has(row.itemId));
      if (members.some(row => writeQueue.pendingDue.has(row.fseiban) || writeQueue.hasPendingSeiban(row.fseiban, true)) ||
        (pending && (members.length !== ids.size || members.some(row => row.isCompleted)))) return 'wait';
    }
    if (!entry || !origin || !origin.itemIds.includes(itemId)) return false;
    const resourceCd = origin.resourceCd === '未設定' ? null : origin.resourceCd;
    const transfer = resolveGrindingPlanningBoardResource(item ?? dragged, allocation) !== resourceCd;
    const action = transfer ? 'restore' : 'undo';
    if (capacityPending || orderActionsBlocked || !item || item.isCompleted) {
      reportOrder(capacityPending ? 'busy' : orderActionsBlocked ? 'blocked' : 'changed', action);
      return false;
    }
    const saved = entry.restoreResources?.find(move => move.itemId === itemId);
    return restoreResourceOrder({ ...entry, restoreResources: transfer ? [saved ?? { itemId, resourceCd }] : undefined }, {
      action, order: returnItemToOrigin({ ...snapshotResourceOrder(origin.resourceCd), pin: origin.pin }, origin, itemId),
      onSaved: () => setResourceOrderHistory(history => forgetShelfReturn(history, entry, itemId))
    }) === true;
  };

  useEffect(() => {
    if (!waiting.size) return;
    if (!gate.canAcceptLocal() || (disabled && !writeQueue.blocked)) { waiting.clear(); return; }
    if (outbox?.saving || localSave.current || writeQueue.pending) return;
    for (const [id, item] of waiting) {
      if (run(item, true) !== 'wait') waiting.delete(id);
    }
  });
  const returnToShelf = (item: GrindingPlanningBoardItem, reason?: 'arrivalPending') => {
    if (reason) { reportOrder('busy', 'undo'); return false; }
    if (waiting.has(item.itemId)) return true;
    const result = run(item, false);
    if (result !== 'wait') return result;
    waiting.set(item.itemId, item);
    // movesSaved includes follow-up writes. A different last move doesn't invalidate this bar's history.
    const save = outbox?.saving && !localSave.current && outbox.movesSaved?.();
    if (save) {
      localSave.current = save;
      void save.then(() => {
        if (localSave.current === save) { localSave.current = undefined; wake(); }
      });
    }
    return true;
  };
  return { returnToShelf, cancelReturn };
}
