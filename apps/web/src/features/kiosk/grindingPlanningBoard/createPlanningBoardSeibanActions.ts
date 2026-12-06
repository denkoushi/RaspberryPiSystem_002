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
  updateOrder: ReturnType<typeof useUpdateKioskGrindingPlanningBoardSeibanOrder>;
  notify: (message: string, kind: FeedbackKind) => void;
  boardQuery: ReturnType<typeof useKioskGrindingPlanningBoardProgressive>;
  acceptRefreshedState: () => void;
  setOpenFseibans: Dispatch<SetStateAction<ReadonlySet<string>>>;
  scheduleSplitRefresh: (fseibans: readonly string[]) => void;
};

export function createPlanningBoardSeibanActions({
  data, scopeReady, writeBlocked, allocation, setOrderRegistrationError, enqueueWrite,
  registeredFseibans, updateOrder, notify, boardQuery,
  acceptRefreshedState, setOpenFseibans, gate, scheduleSplitRefresh
}: Options) {
  const persistOrder = (
    projectOrder: (order: string[]) => string[], additions?: string[],
    onAccepted?: () => void, onRejected?: () => void
  ): Promise<boolean> => {
    if (gate && !gate.attempt()) return Promise.resolve(false);
    if (!data || !scopeReady || writeBlocked || allocation === 'original') return Promise.resolve(false);
    setOrderRegistrationError(null);
    return new Promise((resolve) => {
      const nextOrder = projectOrder(registeredFseibans);
      const accepted = enqueueWrite({ label: '製番順', itemIds: [], seibans: [...new Set([...registeredFseibans, ...nextOrder])], order: true, guardOrder: true,
        apply: (display) => ({ ...display, order: projectOrder(display.order) }),
        save: async (context) => {
          const save = () => updateOrder.mutateAsync({ sourceRevision: context.sourceRevision, ...(context.expectedUncheckedFseibans ? { expectedUncheckedFseibans: context.expectedUncheckedFseibans } : {}), ...(additions ? { fseibans: additions, addByDueDate: true } : { fseibans: projectOrder(context.order) }) });
          const result = await (gate ? gate.run(save) : save());
          return { sourceRevision: result.sourceRevision, order: result.seibanOrder, uncheckedFseibans: result.uncheckedFseibans };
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
    const result = await boardQuery.refetch().catch(() => null);
    if (!result || result.isError || !result.data) { notify('最新状態を取得できませんでした。再試行してください。', 'error'); return; }
    setOrderRegistrationError(null);
    acceptRefreshedState();
    notify('最新状態を取得しました。', 'success');
  };
  const addSeibans = async (fseibans: readonly string[]): Promise<boolean> => {
    const additions = [...new Set(fseibans.map((value) => value.trim()).filter(Boolean))].filter((value) => !registeredFseibans.includes(value));
    if (!additions.length) return true;
    const saved = await persistOrder((order) => [...new Set([...order, ...additions])], additions, () => {
      setOpenFseibans((current) => new Set([...additions, ...current]));
    }, () => {
      setOpenFseibans((current) => new Set([...current].filter((value) => !additions.includes(value))));
    });
    if (saved) scheduleSplitRefresh(additions);
    return saved;
  };
  const addSeiban = async (fseiban: string): Promise<boolean> => {
    if (!fseiban.trim()) return false;
    return addSeibans([fseiban]);
  };
  const moveSeiban = (fseiban: string, direction: 'up' | 'down') => {
    const index = registeredFseibans.indexOf(fseiban); const target = direction === 'up' ? index - 1 : index + 1;
    if (index < 0 || target < 0 || target >= registeredFseibans.length) return;
    // Swap with the neighbour in the order being saved, which may differ from the shown one while a registration is pending.
    void persistOrder((order) => {
      const from = order.indexOf(fseiban); const to = direction === 'up' ? from - 1 : from + 1;
      if (from < 0 || to < 0 || to >= order.length) return order;
      const next = [...order]; [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  };

  return { refreshAfterOrderConflict, addSeibans, addSeiban, moveSeiban };
}
