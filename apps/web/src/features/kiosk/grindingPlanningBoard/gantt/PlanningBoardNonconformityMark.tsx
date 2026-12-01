import clsx from 'clsx';

import type { CSSProperties } from 'react';

type Props = {
  itemId: string;
  partNumber: string;
  resourceCd: string;
  dimmed: boolean;
  /** Lets the board's CSS dim the mark before the row re-renders on a seiban focus. */
  unfocusedMark?: boolean;
  style: CSSProperties;
};

/** The warning triangle drawn over a gantt bar that has machine-shop nonconformities. A long press is taken by PlanningBoardNonconformityLongPress. */
export function PlanningBoardNonconformityMark({ itemId, partNumber, resourceCd, dimmed, unfocusedMark, style }: Props) {
  return <span data-testid={`planning-gantt-nonconformity-${itemId}`} data-nonconformity-mark={itemId} data-part-number={partNumber} data-nonconformity-resource={resourceCd}
    data-seiban-unfocused={unfocusedMark ? 'mark' : undefined}
    className={clsx('pointer-events-none absolute z-[9] h-4 w-4 text-amber-300', dimmed && 'opacity-20')} style={style}>
    <svg aria-hidden="true" className="block h-full w-full" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}><path d="M12 3l10 18H2L12 3z" /><path d="M12 10v5M12 18h.01" /></svg></span>;
}
