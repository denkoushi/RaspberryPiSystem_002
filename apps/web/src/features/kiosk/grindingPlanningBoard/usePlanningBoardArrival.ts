import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { useUpdateKioskGrindingPlanningBoardArrival, useUpdateKioskGrindingPlanningBoardFirstProcessArrival } from '../../../api/hooks';
import { usePersistedArrivalFilter } from '../usePersistedArrivalFilter';

import { useLatestCallback } from './gantt/useLatestCallback';
import { useFrozenValue, usePlanningBoardOffline, useRestoredOverride } from './offline/planningBoardOfflineContext';
import { isPlanningBoardWriteConflict, planningBoardStaleWriteMessage } from './planningBoardWriteConflict';

import type { GrindingPlanningBoardFirstProcessState, GrindingPlanningBoardItem, GrindingPlanningBoardResponse } from '@raspi-system/shared-types';

type LocalBase = import('./offline/planningBoardOutbox').Confirmed;
type CancelEntry = { siteKey: string; arrived: boolean; savedWith?: symbol; newerResponse?: boolean };

function useArrivalOverlays(siteKey: string | undefined) {
  const [firstProcessOverlay, setFirstProcessOverlay] = useState<ReadonlyMap<string, { siteKey: string; state: GrindingPlanningBoardFirstProcessState }>>(new Map());
  const [overlay, setOverlay] = useState<ReadonlyMap<string, { siteKey: string; date: string }>>(new Map());
  // A cancelled manual arrival is shown from the click. Once saved, it lasts until a board response agrees,
  // or until a second new response (another kiosk may have recorded it again).
  const [cancelOverlay, setCancelOverlay] = useState<ReadonlyMap<string, CancelEntry>>(new Map());
  const applyArrival = useCallback((item: GrindingPlanningBoardItem): GrindingPlanningBoardItem => {
    if (item.isFirstProcess) {
      const firstProcess = firstProcessOverlay.get(item.itemId);
      return firstProcess && firstProcess.siteKey === siteKey
        ? { ...item, firstProcessState: firstProcess.state,
          ...(firstProcess.state ? { arrived: firstProcess.state === 'arrived' } : {}) } : item;
    }
    const cancel = cancelOverlay.get(item.itemId);
    if (cancel && cancel.siteKey === siteKey) return { ...item, arrived: cancel.arrived, manualArrivalDate: null };
    const arrival = overlay.get(item.itemId);
    return arrival && arrival.siteKey === siteKey
      ? { ...item, arrived: true, manualArrivalDate: arrival.date } : item;
  }, [overlay, firstProcessOverlay, cancelOverlay, siteKey]);
  const overlayIds = useMemo<ReadonlySet<string>>(() => new Set([...overlay.keys(), ...firstProcessOverlay.keys(), ...cancelOverlay.keys()]),
    [overlay, firstProcessOverlay, cancelOverlay]);
  return { setFirstProcessOverlay, setOverlay, setCancelOverlay, applyArrival, overlayIds };
}

/** Arrival writes are sent one at a time. Another bar's write waits its turn; a second one for the same bar would send an old revision. */
function useArrivalTurns() {
  const turns = useRef(new Map<string, Promise<void>>()).current;
  return (itemId: string) => {
    if (turns.has(itemId)) return;
    const wait = [...turns.values()].at(-1);
    let finish!: () => void;
    turns.set(itemId, new Promise(resolve => { finish = resolve; }));
    return { wait, done: () => { turns.delete(itemId); finish(); } };
  };
}

export function usePlanningBoardArrival(data: GrindingPlanningBoardResponse | undefined, _nowMs: number, dueSource?: 'excel' | 'scaw', onConflict?: (message: string) => Promise<void>, base?: LocalBase) {
  const { gate, localOperationEnabled, outbox, snapshot, enabled, refreshRead, restored } = usePlanningBoardOffline();
  const takeTurn = useArrivalTurns();
  const response = useMemo(() => data && Symbol(), [data]);
  const latestResponse = useRef(response); latestResponse.current = response;
  const siteKey = data?.siteKey;
  const { setFirstProcessOverlay, setOverlay, setCancelOverlay, applyArrival, overlayIds } = useArrivalOverlays(siteKey);
  useLayoutEffect(() => { if (enabled && snapshot.phase === 'online') { setOverlay(new Map()); setFirstProcessOverlay(new Map()); setCancelOverlay(new Map()); } }, [enabled, snapshot.phase, setOverlay, setFirstProcessOverlay, setCancelOverlay]);
  const { arrivalFilterEnabled: localFilter, toggleArrivalFilter: toggleLocal } = usePersistedArrivalFilter('kiosk-planning-board-arrival-filter');
  const [arrivalFilterEnabled, changeFilter] = useRestoredOverride(restored?.display.arrivalFilterEnabled, localFilter,
    next => { if (next !== localFilter) toggleLocal(); });
  const toggleArrivalFilter = () => changeFilter(!arrivalFilterEnabled);
  const mutation = useUpdateKioskGrindingPlanningBoardArrival(dueSource);
  const firstProcessMutation = useUpdateKioskGrindingPlanningBoardFirstProcessArrival(dueSource);
  useEffect(() => {
    setCancelOverlay((previous) => {
      let changed = false;
      const next = new Map<string, CancelEntry>();
      for (const [id, entry] of previous) {
        const agreed = entry.savedWith && data?.items.some((item) => item.itemId === id && item.manualArrivalDate == null);
        const fresh = entry.savedWith && entry.savedWith !== response;
        if (entry.siteKey !== data?.siteKey || agreed || (fresh && entry.newerResponse)) { changed = true; continue; }
        if (fresh) { changed = true; next.set(id, { ...entry, savedWith: response, newerResponse: true }); } else next.set(id, entry);
      }
      return changed ? next : previous;
    });
  }, [data, response, setCancelOverlay]);
  const updateCancel = (itemId: string, entry: CancelEntry | undefined) => setCancelOverlay((previous) => {
    if (!entry && !previous.has(itemId)) return previous;
    const next = new Map(previous);
    if (entry) next.set(itemId, entry); else next.delete(itemId);
    return next;
  });
  useEffect(() => {
    setOverlay((previous) => {
      const next = new Map([...previous].filter(([id, entry]) => entry.siteKey === data?.siteKey &&
        !data?.items.some((item) => item.itemId === id && item.manualArrivalDate != null)));
      return next.size === previous.size ? previous : next;
    });
  }, [data, setOverlay]);
  useEffect(() => {
    setFirstProcessOverlay((previous) => {
      // The mutation invalidates the board, so the next response for the item is authoritative.
      const next = new Map([...previous].filter(([id, entry]) => entry.siteKey === data?.siteKey &&
        !data?.items.some((item) => item.itemId === id)));
      return next.size === previous.size ? previous : next;
    });
  }, [data, setFirstProcessOverlay]);
  const handleFailure = async (error: unknown, generation: number) => {
    if (generation === gate.generation() && isPlanningBoardWriteConflict(error)) await onConflict?.(planningBoardStaleWriteMessage);
    return false;
  };
  const changeFirstProcessArrival = useLatestCallback(async (item: GrindingPlanningBoardItem, state: GrindingPlanningBoardFirstProcessState) => {
    if (!gate.attemptLocal()) return false;
    const generation = gate.generation();
    if (item.standardHoursMissing || !siteKey) return false;
    const turn = takeTurn(item.itemId);
    if (!turn) return false;
    try {
      if (turn.wait) { await turn.wait; if (generation !== gate.generation()) return false; }
      if (localOperationEnabled) {
        if (!base || !outbox) return false;
        await outbox.enqueue({ ...base, operationType: 'first-process-arrival', targetIds: [item.itemId],
          payload: { dueSource, itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, expectedFirstProcessState: item.firstProcessState ?? null, state } });
        return true;
      }
      const result = await gate.run(() => firstProcessMutation.mutateAsync({ itemId: item.itemId, itemRevision: item.itemRevision,
        overrideVersion: item.version, state }));
      if (generation !== gate.generation()) return false;
      setFirstProcessOverlay((previous) => {
        const next = new Map(previous);
        next.set(item.itemId, { siteKey, state: result.firstProcessState });
        return next;
      });
      if (enabled) void Promise.all([refreshRead('board'), refreshRead('load')]).catch(() => undefined);
      return true;
    } catch (error) {
      return await handleFailure(error, generation);
    } finally { turn.done(); }
  });
  const changeArrival = useLatestCallback(async (item: GrindingPlanningBoardItem, recorded: boolean) => {
    if (!gate.attemptLocal()) return false;
    const generation = gate.generation();
    if (item.standardHoursMissing || !siteKey) return false;
    const turn = takeTurn(item.itemId);
    if (!turn) return false;
    const cancel = !localOperationEnabled && !recorded && item.arrivedWithoutManual !== undefined ? { siteKey, arrived: item.arrivedWithoutManual } : undefined;
    if (cancel) updateCancel(item.itemId, cancel);
    let saved = false;
    try {
      if (turn.wait) { await turn.wait; if (generation !== gate.generation()) return false; }
      if (localOperationEnabled) {
        if (!base || !outbox) return false;
        await outbox.enqueue({ ...base, operationType: 'arrival', targetIds: [item.itemId],
          payload: { dueSource, itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, expectedManualArrivalDate: item.manualArrivalDate ?? null, recorded } });
        return true;
      }
      const result = await gate.run(() => mutation.mutateAsync({ itemId: item.itemId, itemRevision: item.itemRevision,
        overrideVersion: item.version, recorded }));
      if (generation !== gate.generation()) return false;
      setOverlay((previous) => {
        const next = new Map(previous);
        if (result.manualArrivalDate) next.set(item.itemId, { siteKey, date: result.manualArrivalDate });
        else next.delete(item.itemId);
        return next;
      });
      updateCancel(item.itemId, cancel && !result.manualArrivalDate ? { ...cancel, savedWith: latestResponse.current } : undefined);
      saved = true;
      if (enabled) void Promise.all([refreshRead('board'), refreshRead('load')]).catch(() => undefined);
      return true;
    } catch (error) {
      return await handleFailure(error, generation);
    } finally {
      turn.done();
      if (cancel && !saved) updateCancel(item.itemId, undefined);
    }
  });
  return { arrivalFilterEnabled, toggleArrivalFilter, applyArrival, arrivalOverlayIds: overlayIds, changeArrival, changeFirstProcessArrival,
    arrivalPending: useFrozenValue(mutation.isPending || firstProcessMutation.isPending), arrivalError: useFrozenValue((mutation.isError && !isPlanningBoardWriteConflict(mutation.error)) ||
      (firstProcessMutation.isError && !isPlanningBoardWriteConflict(firstProcessMutation.error))) };
}
