import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';

import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { usePlanningBoardGantt } from './usePlanningBoardGantt';

import type { PlanningBoardTestBarControls } from '../usePlanningBoardTestBars';
import type { GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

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
const testBar: GrindingPlanningBoardTestBar = { kind: 'test', itemId: 'test:t', itemRevision: 'r', version: 1, sequence: 1, partName: null, name: 'テスト1',
  resourceCd: '022', minutes: 30, alternateRank: 1, isCompleted: false, completedAt: null, deletedAt: null };
const controls = (extra: Partial<PlanningBoardTestBarControls> = {}): PlanningBoardTestBarControls => ({
  bars: [testBar], nextSequence: 2, selectedId: null, selectedBar: null, disabled: false, select: vi.fn(), create: vi.fn(async () => true),
  remove: vi.fn(), complete: vi.fn(), rename: vi.fn(), accept: vi.fn(), undo: vi.fn(), ...extra });

function Board({ tests, only = true, category = 'cutting' }: { tests: PlanningBoardTestBarControls; only?: boolean; category?: 'grinding' | 'cutting' }) {
  const fixture = productionFixture(3, 1);
  const items = fixture.items.map((item, index) => ({ ...item, kind: 'piece' as const, originalResourceCd: index === 1 ? '022' : '021',
    effectiveResourceCd: index === 1 ? '022' : '021', requiredMinutes: 60, specialDue: null, entered: index < 2, alternateRank: 1 }));
  const gantt = usePlanningBoardGantt({ ...fixture.options, items, testBars: [testBar], resources: ['021', '022'],
    category: 'cutting', enabled: true, preferenceScope: 'entered-test-bars', enteredOrderSupported: true });
  const view = gantt.enteredView && { ...gantt.enteredView, only, commit: vi.fn().mockReturnValue(true) };
  return <PlanningBoardGanttDisplay layout={gantt.layout} resourceLanes={['021', '022']} singleResourceCd={gantt.singleResourceCd} scale={14}
    capacity={{ dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }} resourceNameMap={{}}
    onToggleItem={vi.fn()} onDueDrop={vi.fn()} disabled={false} dragDisabled={false} selectedItemIds={new Set()} resourceView
    focusedSeiban={null} onFocusedSeibanChange={vi.fn()} category={category} enteredOrder={view} minutes={{ resourceMinutesItems: items }}
    testBarCreationEnabled testBarInsertion={gantt.testBarInsertion} testBarResources={['021', '022']} testBarControls={tests} resourceMove={{ canMoveResource: () => false }} />;
}

beforeEach(() => localStorage.setItem(KEY, JSON.stringify({ schemaVersion: 1, resourceCd: '021+022' })));
afterEach(() => { localStorage.clear(); vi.restoreAllMocks(); });

describe('entered-only two-machine test bar', () => {
  const bar = (id: string) => screen.getAllByTestId(`planning-gantt-bar-${id}`)[0]!;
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
    render(<Board category="grinding" tests={controls({ create })} />);
    fireEvent.click(bar('item-0000'));
    fireEvent.click(screen.getByRole('button', { name: '棒を差し込む' }));
    fireEvent.click(bar('item-0001'));
    expect(bar('item-0000')).toHaveAttribute('aria-pressed', 'true');
    const lower = within(screen.getByRole('region', { name: '022' }));
    fireEvent.click(lower.getAllByRole('button', { name: 'ここに差し込む' })[1]!);
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith('022', 30, expect.objectContaining({ itemId: 'item-0001' }), null));
  });
  it('preserves the last selected piece and the selected test bar as cutting anchors', () => {
    const { unmount } = render(<Board tests={controls()} />);
    fireEvent.click(bar('item-0001'));
    fireEvent.click(screen.getByRole('button', { name: '棒を差し込む' }));
    expect(screen.getByRole('button', { name: '022', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: 'ここに差し込む' })).not.toBeInTheDocument();
    unmount();
    render(<Board tests={controls({ selectedId: testBar.itemId, selectedBar: { ...testBar, resourceCd: '021' } })} />);
    fireEvent.click(bar('item-0000'));
    fireEvent.click(screen.getByRole('button', { name: '棒を差し込む' }));
    expect(screen.getByRole('button', { name: '021', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('button', { name: '名前を書き換える' })).not.toBeInTheDocument();
  });
});
