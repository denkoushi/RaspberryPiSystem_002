import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import { usePlanningBoardTestBars } from '../usePlanningBoardTestBars';

import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { usePlanningBoardGantt } from './usePlanningBoardGantt';

import type { PlanningBoardTestBarControls } from '../usePlanningBoardTestBars';

vi.mock('../../../../api/hooks/production-schedule/grinding-planning-board-test-bar-parts', () => ({ usePlanningBoardTestBarPartCandidates: () => ({ data: { parts: [] } }) }));
vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));
vi.mock('../../../../api/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../api/hooks')>(),
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), isPending: false, isError: false })
}));
vi.mock('../../../../api/hooks/production-schedule', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../api/hooks/production-schedule')>(),
  useKioskSameModelResourceGroups: () => ({ data: undefined }),
  useReplaceKioskSameModelResourceGroups: () => ({ mutateAsync: vi.fn(), isPending: false })
}));

const KEY = 'kiosk.planning-board.single-resource:entered-test-bars';
const ENTERED_KEY = 'kiosk-planning-board-entered-view';
const testBar = { kind: 'test' as const, itemId: 'test:t', itemRevision: 'r', version: 1, sequence: 1, partName: null, name: 'テスト1',
  resourceCd: '022', minutes: 30, alternateRank: 2, isCompleted: false, completedAt: null, deletedAt: null };
const controls = (extra: Partial<PlanningBoardTestBarControls> = {}): PlanningBoardTestBarControls => ({
  bars: [testBar], nextSequence: 2, selectedId: null, selectedBar: null, disabled: false, select: vi.fn(), create: vi.fn(async () => true),
  remove: vi.fn(), complete: vi.fn(), rename: vi.fn(), accept: vi.fn(), undo: vi.fn(), ...extra });

function Board({ tests }: { tests: PlanningBoardTestBarControls }) {
  const fixture = productionFixture(3, 1);
  const items = fixture.items.map((item, index) => ({ ...item, kind: 'piece' as const, originalResourceCd: index === 1 ? '022' : '021',
    effectiveResourceCd: index === 1 ? '022' : '021', requiredMinutes: 60, specialDue: null, entered: index < 2, alternateRank: 1 }));
  const { insertionLane } = usePlanningBoardTestBars({ data: undefined, items, enqueue: vi.fn(), remember: vi.fn(), disabled: false });
  const gantt = usePlanningBoardGantt({ ...fixture.options, items, testBars: [testBar], resources: ['021', '022'],
    category: 'cutting', enabled: true, preferenceScope: 'entered-test-bars', enteredOrderSupported: true });
  const view = gantt.enteredView && { ...gantt.enteredView, commit: vi.fn().mockReturnValue(true) };
  return <PlanningBoardGanttDisplay layout={gantt.layout} resourceLanes={['021', '022']} singleResourceCd={gantt.singleResourceCd} scale={14}
    capacity={{ dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }} resourceNameMap={{}}
    onToggleItem={vi.fn()} onDueDrop={vi.fn()} disabled={false} dragDisabled={false} selectedItemIds={new Set()} resourceView
    focusedSeiban={null} onFocusedSeibanChange={vi.fn()} category="cutting" colorBySeiban enteredOrder={view} minutes={{ resourceMinutesItems: items }}
    testBarCreationEnabled testBarInsertion={gantt.testBarInsertion} testBarResources={['021', '022']} testBarControls={{ insertionLane, ...tests }} resourceMove={{ canMoveResource: () => false }} />;
}

beforeEach(() => {
  localStorage.setItem(KEY, JSON.stringify({ schemaVersion: 1, resourceCd: '021+022' }));
  localStorage.setItem(ENTERED_KEY, JSON.stringify({ schemaVersion: 1, only: true }));
});
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('entered-only two-machine test bar', () => {
  const bar = (id: string) => screen.getAllByTestId(`planning-gantt-bar-${id}`)[0]!;
  it('disables the shelf insertion button together with the original button', () => {
    render(<Board tests={controls({ disabled: true })} />);
    for (const id of ['planning-single-resource-head', 'planning-seiban-shelf']) {
      expect(within(screen.getByTestId(id)).getByRole('button', { name: '棒を差し込む' })).toBeDisabled();
    }
  });
  it('outlines the selected test bar and drops that selection when a piece is selected', () => {
    const select = vi.fn();
    render(<Board tests={controls({ selectedId: testBar.itemId, selectedBar: testBar, select })} />);
    expect(bar('test:t')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(bar('item-0000'));
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'item-0000' }), false);
    expect(bar('item-0000')).toHaveAttribute('aria-pressed', 'true');
  });
  it('uses the marker predecessor without changing the selected piece in the entered view', async () => {
    const create = vi.fn(async () => true);
    render(<Board tests={controls({ create })} />);
    expect(screen.queryByTestId('planning-gantt-bar-item-0002')).not.toBeInTheDocument();
    fireEvent.click(bar('item-0000'));
    fireEvent.click(within(screen.getByTestId('planning-seiban-shelf')).getByRole('button', { name: '棒を差し込む' }));
    fireEvent.click(bar('item-0001'));
    expect(bar('item-0000')).toHaveAttribute('aria-pressed', 'true');
    const lower = within(screen.getByRole('region', { name: '022' }));
    fireEvent.click(lower.getAllByRole('button', { name: 'ここに差し込む' })[1]!);
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith('022', 30, expect.objectContaining({ itemId: 'item-0001' }), null));
  });
  it.each(['021', '021+022'] as const)('inserts without a selection in cutting view %s', async (selection) => {
    localStorage.setItem(KEY, JSON.stringify({ schemaVersion: 1, resourceCd: selection }));
    localStorage.removeItem(ENTERED_KEY);
    const create = vi.fn(async () => true);
    render(<Board tests={controls({ create })} />);
    const plus = within(screen.getByTestId('planning-single-resource-head')).getByRole('button', { name: '棒を差し込む' });
    const shelfPlus = within(screen.getByTestId('planning-seiban-shelf')).getByRole('button', { name: '棒を差し込む' });
    expect(plus).toHaveAttribute('aria-pressed', 'false');
    expect(plus).toHaveClass('h-11');
    expect(bar('item-0002')).toBeInTheDocument();
    expect(shelfPlus).toHaveClass('h-[30px]', 'w-11', 'rounded-md');
    fireEvent.click(shelfPlus);
    expect(plus).toHaveAttribute('aria-pressed', 'true');
    expect(shelfPlus).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('dialog', { name: 'テスト加工' })).not.toBeInTheDocument();
    const upper = selection.includes('+') ? within(screen.getByRole('region', { name: '021' })) : screen;
    const slots = upper.getAllByRole('button', { name: 'ここに差し込む' });
    expect(slots).toHaveLength(2);
    fireEvent.click(slots[1]!);
    const dialog = screen.getByRole('dialog', { name: 'テスト加工' });
    expect(within(dialog).queryByRole('button', { name: '021', exact: true })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith('021', 30, expect.objectContaining({ itemId: 'item-0000' }), null));
    expect(plus).toHaveAttribute('aria-pressed', 'false');
    expect(shelfPlus).toHaveAttribute('aria-pressed', 'false');
  });
});
