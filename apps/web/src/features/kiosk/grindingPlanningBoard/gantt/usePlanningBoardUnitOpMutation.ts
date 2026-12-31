import { useMemo, useRef } from 'react';

import { PieceOperationBlockedError } from '../planningBoardPieceOps';
import { planningBoardReadFailedMessage } from '../planningBoardWriteConflict';

import type { PlanningBoardUnitOpMutation } from './PlanningBoardUnitOpEditor';
import type { FeedbackKind } from '../planningBoardPageModel';
import type { usePlanningBoardWriteQueue } from '../usePlanningBoardWriteQueue';

export { PlanningBoardUnitOpMutationContext } from './PlanningBoardUnitOpEditor';

type Options = {
  notify: (message: string, kind: FeedbackKind) => void;
  runItemWrite: ReturnType<typeof usePlanningBoardWriteQueue>['runItemWrite'];
  blocked: boolean;
  refreshRequired: boolean;
};

export function usePlanningBoardUnitOpMutation(options: Options): PlanningBoardUnitOpMutation {
  const latest = useRef(options); latest.current = options;
  return useMemo(() => ({
    onConflict: (message) => latest.current.notify(message, 'error'),
    run: (item, save, configuresPart) => {
      const { blocked, refreshRequired, runItemWrite } = latest.current;
      if (blocked) throw new PieceOperationBlockedError(refreshRequired
        ? planningBoardReadFailedMessage : '保存中…', refreshRequired);
      return runItemWrite(item, ({ item: current }) => save(current(item)), {
        pieceSet: (result) => ({ ...result, parentItemId: item.parentItemId ?? item.itemId }),
        refreshLanes: true, refreshPart: configuresPart
      });
    }
  }), []);
}
