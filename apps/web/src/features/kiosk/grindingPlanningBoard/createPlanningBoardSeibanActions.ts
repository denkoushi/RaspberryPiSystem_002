import { uniqueNonEmpty } from '@raspi-system/shared-types';

import { planningBoardStaleWriteMessage, planningBoardWriteErrorMessage } from './planningBoardWriteConflict';

import type { PlanningBoardWriteGate } from './offline/planningBoardWriteGate';
import type { FeedbackKind } from './planningBoardPageModel';
import type { PlanningBoardAllocation } from './types';
import type { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';
import type { useKioskGrindingPlanningBoardProgressive, useUpdateKioskGrindingPlanningBoardSeibanOrder } from '../../../api/hooks';
import type { GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import type { Dispatch, SetStateAction } from 'react';

type Options = {
  gate?: PlanningBoardWriteGate;
  data: Omit<GrindingPlanningBoardResponse, 'snapshotId' | 'nextCursor'> | undefined;
  scopeReady: boolean;
  writeBlocked: boolean;
  allocation: PlanningBoardAllocation;
  setOrderRegistrationError: Dispatch<SetStateAction<string | null>>;
  enqueueWrite: ReturnType<typeof usePlanningBoardWriteQueue>['enqueue'];
  registeredFseibans: string[];
  drawerFseibans?: string[];
  updateOrder: ReturnType<typeof useUpdateKioskGrindingPlanningBoardSeibanOrder>;
  notify: (message: string, kind: FeedbackKind) => void;
  boardQuery: ReturnType<typeof useKioskGrindingPlanningBoardProgressive>;
  acceptRefreshedState: ReturnType<typeof usePlanningBoardWriteQueue>['acceptRefreshedState'];
  setOpenFseibans: Dispatch<SetStateAction<ReadonlySet<string>>>;
  scheduleSplitRefresh: (fseibans: readonly string[]) => void;
};

/** The drawer shows the full order filtered to the selected plant; older responses without the field show everything.
 * Seibans the server has not returned yet (a pending registration) stay visible until the refreshed board classifies them. */
export function plantDrawerFseibans(order: string[], plantFseibans: readonly string[] | undefined, serverOrder: readonly string[] = []): string[] {
  if (!plantFseibans) return order;
  const visible = new Set(plantFseibans); const known = new Set(serverOrder);
  return order.filter((value) => visible.has(value) || !known.has(value));
}

/** Only refill retained visible slots. A deletion drops its own slot, leaving hidden entries in order. */
export function mergeDrawerSeibanOrder(order: string[], visible: ReadonlySet<string>, nextVisible: string[]): string[] {
  const retained = new Set(nextVisible);
  let index = 0;
  return order.flatMap((value) => {
    if (!visible.has(value)) return [value];
    return retained.has(value) ? [nextVisible[index++]] : [];
  });
}

export function createPlanningBoardSeibanActions({
  data, scopeReady, writeBlocked, allocation, setOrderRegistrationError, enqueueWrite,
  registeredFseibans, drawerFseibans = registeredFseibans, updateOrder, notify, boardQuery,
  acceptRefreshedState, setOpenFseibans, gate, scheduleSplitRefresh
}: Options) {
  const persistOrder = (
    projectOrder: (order: string[]) => string[], { additions, movedIds }: { additions?: string[]; movedIds?: string[] },
    onAccepted?: () => void, onRejected?: () => void
  ): Promise<boolean> => {
    if (gate && !gate.attemptLocal()) return Promise.resolve(false);
    const process = data?.category;
    if (!process || process === 'all' || !scopeReady || writeBlocked || allocation === 'original') return Promise.resolve(false);
    setOrderRegistrationError(null);
    return new Promise((resolve) => {
      const nextOrder = projectOrder(registeredFseibans);
      const accepted = enqueueWrite({ localRequest: { operationType: 'seiban-order', payload: { process, movedIds, sourceRevision: data.sourceRevision,
        expectedUncheckedFseibans: data.uncheckedFseibans ?? data.excelNonMachineFseibans ?? [],
        fseibans: additions ?? nextOrder, addByDueDate: Boolean(additions) } }, label: '製番順', itemIds: [], seibans: [...new Set([...registeredFseibans, ...nextOrder])], order: true, guardOrder: true,
        apply: (display) => ({ ...display, order: projectOrder(display.order) }),
        save: async (context) => {
          const save = () => updateOrder.mutateAsync({ process, sourceRevision: context.sourceRevision, ...(context.expectedUncheckedFseibans ? { expectedUncheckedFseibans: context.expectedUncheckedFseibans } : {}), ...(additions ? { fseibans: additions, addByDueDate: true } : { movedIds, fseibans: projectOrder(context.order) }) });
          const result = await (gate ? gate.run(save) : save());
          return { sourceRevision: result.sourceRevision, order: result.seibanOrder, uncheckedFseibans: result.uncheckedFseibans, alternatePartKeys: result.alternatePartKeys, alternateRows: result.alternateRows };
        },
        onSaved: () => resolve(true), onDiscarded: () => resolve(false),
        onFailed: (error) => {
          onRejected?.();
          resolve(false);
          const message = planningBoardWriteErrorMessage(error, '製番登録を保存できませんでした。通信状態と入力値を確認してください。');
          setOrderRegistrationError(message === planningBoardStaleWriteMessage ? null : message);
        }
      });
      if (accepted) onAccepted?.(); else resolve(false);
    });
  };

  const refreshAfterOrderConflict = async () => {
    notify('最新状態を取得しています…', 'processing');
    if (!await acceptRefreshedState(() => boardQuery.refetch())) { notify('最新状態を取得できませんでした。再試行してください。', 'error'); return; }
    setOrderRegistrationError(null);
    notify('最新状態を取得しました。', 'success');
  };
  const addSeibans = async (fseibans: readonly string[]): Promise<boolean> => {
    const additions = uniqueNonEmpty(fseibans).filter((value) => !registeredFseibans.includes(value));
    if (!additions.length) return true;
    const saved = await persistOrder((order) => [...new Set([...order, ...additions])], { additions }, () => {
      setOpenFseibans((current) => new Set([...additions, ...current]));
    }, () => {
      setOpenFseibans((current) => new Set([...current].filter((value) => !additions.includes(value))));
    });
    if (saved && data?.category === 'cutting') scheduleSplitRefresh(additions);
    return saved;
  };
  const addSeiban = async (fseiban: string): Promise<boolean> => {
    if (!fseiban.trim()) return false;
    return addSeibans([fseiban]);
  };
  const moveSeiban = (fseiban: string, direction: 'up' | 'down' | 'top', shown: readonly string[] = drawerFseibans) => {
    if (direction === 'top') {
      if (registeredFseibans.indexOf(fseiban) <= 0) return;
      void persistOrder((order) => order.indexOf(fseiban) <= 0
        ? order
        : [fseiban, ...order.filter(value => value !== fseiban)], { movedIds: [fseiban] });
      return;
    }
    const visible = new Set(shown);
    const step = direction === 'up' ? -1 : 1;
    const index = shown.indexOf(fseiban);
    if (index < 0 || !shown[index + step]) return;
    // Recompute the neighbour against the saved order after any pending date-based insertion.
    void persistOrder((order) => {
      const next = order.filter((value) => visible.has(value));
      const from = next.indexOf(fseiban);
      const to = from + step;
      if (from < 0 || !next[to]) return order;
      [next[from], next[to]] = [next[to], next[from]];
      return mergeDrawerSeibanOrder(order, visible, next);
    }, { movedIds: [fseiban] });
  };

  /** A drag puts this seiban right after `previous` in the shown list, or first without one, in one save. */
  const placeSeiban = (fseiban: string, previous: string | undefined, shown: readonly string[] = drawerFseibans) => {
    if (!shown.includes(fseiban)) return;
    const visible = new Set(shown);
    void persistOrder((order) => {
      const next = order.filter((value) => visible.has(value) && value !== fseiban);
      if (!order.includes(fseiban) || (previous !== undefined && !next.includes(previous))) return order;
      next.splice(previous === undefined ? 0 : next.indexOf(previous) + 1, 0, fseiban);
      return mergeDrawerSeibanOrder(order, visible, next);
    }, { movedIds: [fseiban] });
  };

  return { refreshAfterOrderConflict, addSeibans, addSeiban, moveSeiban, placeSeiban };
}
