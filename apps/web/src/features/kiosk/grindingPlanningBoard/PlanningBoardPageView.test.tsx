import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PlanningBoardPageView } from './PlanningBoardPageView';

import type { ComponentProps } from 'react';

const ganttView = vi.hoisted(() => vi.fn<(props: { pieceDisabled?: boolean; disabled?: boolean; chainItems?: unknown; onChainPartChange?: unknown }) => null>(() => null));
vi.mock('./gantt/PlanningBoardGanttView', () => ({ PlanningBoardGanttView: ganttView }));

describe('PlanningBoardPageView', () => {
  it('disables gantt piece operations while writes are blocked', () => {
    const props = {
      onChainPartChange: vi.fn(), chainItems: [{ itemId: 'extra-completed-piece', isCompleted: true }],
      data: { siteKey: 'site', resources: [], items: [{ itemId: 'completed-piece', kind: 'piece', isCompleted: true }] }, ganttEnabled: true, gantt: { singleResourceLanes: [], testBarControls: { disabled: false } }, ganttLayout: { mode: 'forward', groups: [] },
      resourcesQuery: {}, pinMode: false, writeQueue: { pending: false, enqueue: vi.fn() }, allocation: 'alternate',
      interactionLocked: false, writeBlocked: false, specialDueMode: null, bulkReady: true,
      mountActions: { toggle: vi.fn(), setPallet: vi.fn() }
    } as ComponentProps<typeof PlanningBoardPageView>;
    const { rerender } = render(<PlanningBoardPageView {...props} />);
    expect(ganttView.mock.lastCall?.[0]).toEqual(expect.objectContaining({ chainItems: props.chainItems, onChainPartChange: props.onChainPartChange, pieceDisabled: false, testBarControls: expect.objectContaining({ disabled: false }) }));
    rerender(<PlanningBoardPageView {...props} writeBlocked />);
    expect(ganttView.mock.lastCall?.[0]).toEqual(expect.objectContaining({ pieceDisabled: true, disabled: false, testBarControls: expect.objectContaining({ disabled: true }) }));
    rerender(<PlanningBoardPageView {...props} allocation="original" />);
    expect(ganttView.mock.lastCall?.[0]).toEqual(expect.objectContaining({
      mount: expect.objectContaining({ disabled: false, shiftHead: expect.any(Function) })
    }));
  });
});
