import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { useLatestCallback } from './gantt/useLatestCallback';
import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { planningBoardCheckWrite } from './planningBoardCheckWrite';

import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { AlternateMove, AlternateRows, GrindingPlanningBoardCategory } from '@raspi-system/shared-types';

type CheckWrite = Parameters<typeof planningBoardCheckWrite>[0];

/** Makes each check edit from the last accepted one, so a second press does not start from checks drawn before the first. */
export function usePlanningBoardChecks(options: Pick<CheckWrite, 'sourceRevision' | 'saveChecks' | 'onChecked'> & {
  process: GrindingPlanningBoardCategory;
  scope: string;
  registeredFseibans: readonly string[];
  uncheckedFseibans: string[];
  enqueue: (write: PlanningBoardWrite) => boolean;
}) {
  const { scope, registeredFseibans, uncheckedFseibans } = options;
  const { gate, localOperationEnabled } = usePlanningBoardOffline();
  const [, redraw] = useState(0);
  // Keep the last accepted checks until all saves settle, even across partial preview renders.
  const accepted = useRef({ scope, unchecked: uncheckedFseibans, waiting: 0 });
  const resetWaiting = useLatestCallback(() => {
    // The write queue drops its callbacks here, so nothing would end the wait.
    accepted.current = { ...accepted.current, waiting: 0 };
    redraw(value => value + 1);
  });
  useEffect(() => gate.subscribeReadOnly(resetWaiting), [gate, resetWaiting]);
  useLayoutEffect(() => {
    if (accepted.current.scope !== scope) accepted.current = { scope, unchecked: uncheckedFseibans, waiting: 0 };
    else if (!accepted.current.waiting) accepted.current.unchecked = uncheckedFseibans;
  });

  const persist = useLatestCallback((nextUncheckedFseibans: string[], change?: Pick<CheckWrite, 'alternateChange' | 'alternateMove'>) => {
    if (options.process === 'all') return;
    const current = accepted.current;
    const write = planningBoardCheckWrite({ process: options.process, sourceRevision: options.sourceRevision,
      saveChecks: options.saveChecks, onChecked: options.onChecked,
      uncheckedFseibans: current.unchecked, nextUncheckedFseibans, ...change });
    // The queue may report the failure before it returns the refusal, so an edit ends its wait only once.
    let waiting = localOperationEnabled;
    const settle = () => {
      if (!waiting) return;
      waiting = false; current.waiting--; redraw(value => value + 1);
    };
    if (waiting) current.waiting++;
    if (!options.enqueue(localOperationEnabled ? { ...write,
      onSaved: (result, sentLanes) => { settle(); return write.onSaved?.(result, sentLanes); },
      onFailed: settle
    } : write)) { settle(); return; }
    current.unchecked = nextUncheckedFseibans;
  });

  return {
    toggle: (fseiban: string) => {
      const { unchecked } = accepted.current;
      persist(registeredFseibans.includes(fseiban) && !unchecked.includes(fseiban)
        ? [...unchecked, fseiban] : unchecked.filter(value => value !== fseiban));
    },
    clear: (shown: readonly string[]) => {
      const { unchecked } = accepted.current;
      const hidden = new Set(unchecked), visible = new Set(shown);
      persist(registeredFseibans.filter(value => hidden.has(value) || visible.has(value)));
    },
    changeAlternate: (keys: string[], checked: boolean, rows: AlternateRows) =>
      persist(accepted.current.unchecked, { alternateChange: { keys, checked, rows } }),
    moveAlternate: (move: AlternateMove) => persist(accepted.current.unchecked, { alternateMove: move })
  };
}
