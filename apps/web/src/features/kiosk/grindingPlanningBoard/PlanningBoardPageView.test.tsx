import { render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { PlanningBoardPageView } from './PlanningBoardPageView';

import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { ComponentProps } from 'react';

const ganttView = vi.hoisted(() => vi.fn<(props: { pieceDisabled?: boolean; disabled?: boolean; chainItems?: unknown; onChainPartChange?: unknown }) => null>(() => null));
vi.mock('./gantt/PlanningBoardGanttView', () => ({ PlanningBoardGanttView: ganttView }));
const updateMountTiming = vi.hoisted(() => vi.fn());
vi.mock('../../../api/domains/production-schedule/grinding-planning-board', async (original) => ({
  ...await original<object>(), updateKioskGrindingPlanningBoardMountTiming: updateMountTiming }));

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

  it('keeps head moves open while writes save and starts a queued move from the saved time', async () => {
    const writes: PlanningBoardWrite[] = [];
    const props = {
      data: { siteKey: 'site', resources: [], items: [] }, ganttEnabled: true, gantt: { singleResourceLanes: [] }, ganttLayout: { mode: 'forward', groups: [] },
      resourcesQuery: {}, pinMode: false, writeQueue: { pending: true, enqueue: (write: PlanningBoardWrite) => { writes.push(write); return true; } }, allocation: 'alternate',
      interactionLocked: false, writeBlocked: false, specialDueMode: null, bulkReady: true,
      mountActions: { toggle: vi.fn(), setPallet: vi.fn() }
    } as unknown as ComponentProps<typeof PlanningBoardPageView>;
    render(<PlanningBoardPageView {...props} />);
    const mount = ganttView.mock.lastCall?.[0] as unknown as { mount: { disabled: boolean; shiftDisabled: boolean; shiftHead: (item: object, at: string) => void } };
    expect(mount.mount).toEqual(expect.objectContaining({ disabled: false, shiftDisabled: false }));
    const item = { itemId: 'a', sourceRowId: 'r', fseiban: 'S', countingStartedAt: '2026-10-14T00:00:00.000Z' };
    mount.mount.shiftHead(item, '2026-10-13T23:50:00.000Z');
    mount.mount.shiftHead({ ...item, countingStartedAt: '2026-10-13T23:50:00.000Z' }, '2026-10-13T23:45:00.000Z');
    updateMountTiming.mockResolvedValueOnce({ countingStartedAt: '2026-10-13T23:52:00.000Z' }).mockResolvedValueOnce({ countingStartedAt: '2026-10-13T23:47:00.000Z' });
    const save = (write: PlanningBoardWrite) => write.save({ sourceRevision: 'rev', item: (original) => original });
    await save(writes[0]!);
    await expect(save(writes[1]!)).resolves.toEqual({ mountTiming: { itemId: 'a', expectedCountingStartedAt: '2026-10-13T23:52:00.000Z', countingStartedAt: '2026-10-13T23:47:00.000Z' } });
    expect(updateMountTiming).toHaveBeenLastCalledWith({ itemId: 'a', sourceRowId: 'r',
      expectedCountingStartedAt: '2026-10-13T23:52:00.000Z', countingStartedAt: '2026-10-13T23:47:00.000Z' });
  });
});
