import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { productionScheduleQueryKeys } from '../../../api/queryKeys/productionSchedule';

import { productionFixture } from './__perf__/fixture';
import { planningBoardAutoOrder, planningBoardLaneOrder } from './gantt/planningBoardAutoOrder';
import { findForwardDrop } from './gantt/planningBoardForwardDrop';
import { canReorderForwardBars } from './gantt/planningBoardForwardQueue';
import { PlanningBoardGanttDisplay } from './gantt/PlanningBoardGanttDisplay';
import { buildPlanningBoardGanttLayout, planningBoardVisibleBars, type GanttBar } from './gantt/planningBoardGanttLayout';
import { PlanningBoardSingleResourceHead } from './gantt/PlanningBoardSingleResourceHead';
import { usePlanningBoardEnteredGantt } from './gantt/usePlanningBoardEnteredGantt';
import { mergeVisibleResourceOrder } from './mergeVisibleResourceOrder';
import * as offline from './offline/planningBoardOfflineContext';
import { planningBoardEnteredOrderActions } from './planningBoardEnteredOrderActions';
import { PlanningBoardPageView } from './PlanningBoardPageView';
import { PlanningBoardTestBarDialog, PlanningBoardTestBarRenameDialog } from './PlanningBoardTestBarDialog';
import { PlanningBoardTestBarStrip } from './PlanningBoardTestBarStrip';
import { PlanningBoardToolbar } from './PlanningBoardToolbar';
import { usePlanningBoardTestBars } from './usePlanningBoardTestBars';
import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { PlanningBoardTestBarControls } from './usePlanningBoardTestBars';
import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardResponse, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

const api = vi.hoisted(() => ({ create: vi.fn(), mutate: vi.fn(), shift: vi.fn(), candidatesLoading: false, recent: [] as string[] }));
vi.mock('../../../api/domains/production-schedule/grinding-planning-board', () => ({
  createKioskGrindingPlanningBoardTestBar: api.create, mutateKioskGrindingPlanningBoardTestBar: api.mutate,
  updateKioskGrindingPlanningBoardMountTiming: api.shift
}));
vi.mock('../../../api/hooks/production-schedule/grinding-planning-board-test-bar-parts', () => ({
  usePlanningBoardTestBarPartCandidates: (resource?: string) => ({ isLoading: api.candidatesLoading, data: { recent: api.recent, parts: resource === '300'
    ? [{ partName: 'モータブラケット', machineStock: true }, { partName: 'ﾌﾟﾚｰﾄＡ-１', machineStock: false }, { partName: 'シャフト', machineStock: false }, { partName: 'ﾌﾟﾚｰﾄA-1', machineStock: true }]
    : [{ partName: '軸受', machineStock: resource !== undefined }] } })
}));
vi.mock('../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));
vi.mock('../../../api/hooks', () => ({ useKioskGrindingPlanningBoardProcessChips: () => ({ data: undefined }) }));
const testBar = (overrides: Partial<GrindingPlanningBoardTestBar> = {}): GrindingPlanningBoardTestBar => ({
  kind: 'test', itemId: 'test:22a2ef84-772f-4822-b4e3-bc1c930a9c83', itemRevision: 'test:r1', version: 1,
  sequence: 4, partName: null, name: 'テスト4', resourceCd: '300', minutes: 30, alternateRank: 2, isCompleted: false, completedAt: null, deletedAt: null, ...overrides
});
const fixture = () => {
  const f = productionFixture(2, 1);
  const items = f.items.map((item, i) => ({ ...item, fseiban: `S${i}`, fhincd: `H${i}`, specialDue: null,
    alternateRank: i ? 3 : 1, requiredMinutes: 60, originalRequiredMinutes: 60, ownRequiredMinutes: 60, isFirstProcess: false }));
  return { ...f, items, options: { ...f.options, items, testBars: [testBar()] } };
};
const controls = (overrides: Partial<PlanningBoardTestBarControls> = {}): PlanningBoardTestBarControls => ({
  bars: [testBar()], nextSequence: 5, selectedId: null, selectedBar: null, disabled: false,
  select: vi.fn(), create: vi.fn(async () => true), remove: vi.fn(), complete: vi.fn(), changeMinutes: vi.fn(), rename: vi.fn(), accept: vi.fn(), undo: vi.fn(), ...overrides
});
function ganttProps(mode: 'forward' | 'backward' = 'forward', singleResourceCd: string | null = '300') {
  const f = fixture();
  return { category: 'grinding' as const, testBarResources: ['300', '301'], layout: buildPlanningBoardGanttLayout({ ...f.options, mode }), minutes: { resourceMinutesItems: f.items }, resourceLanes: ['300', '301'], singleResourceCd,
    scale: 1, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    selectedItemIds: new Set<string>(), resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(), testBarCreationEnabled: true, testBarControls: controls() };
}
const plus = () => screen.getByRole('button', { name: '棒を差し込む' });
const slots = () => screen.getAllByRole('button', { name: 'ここに差し込む' });

function TestGantt({ toolbar = false, ...props }: ComponentProps<typeof PlanningBoardGanttDisplay> & { toolbar?: boolean }) {
  const [active, setActive] = useState(false);
  return <>
    {toolbar && <PlanningBoardToolbar category={props.category ?? 'grinding'} view="resource" status="incomplete" allocation="alternate" selectedCount={0} registeredCount={0}
      onOpenDrawer={vi.fn()} onCategoryChange={vi.fn()} onViewChange={vi.fn()} onStatusChange={vi.fn()} onAllocationChange={vi.fn()} onOpenDueEditor={vi.fn()}
      ganttEnabled onToggleGantt={vi.fn()} onSingleResourceChange={vi.fn()}
      onTestBarAdd={Object.assign(() => setActive(!active), { pressed: active })} />}
    <PlanningBoardGanttDisplay {...props} testBarInsertion={{ active, setActive }} />
  </>;
}

afterEach(() => { api.candidatesLoading = false; api.recent = []; vi.clearAllMocks(); vi.unstubAllGlobals(); Reflect.deleteProperty(document, 'elementsFromPoint'); });

describe('テスト加工の画面', () => {
  it.each([0, 1, 2, 3])('inserts from all-machine slot %s with its exact predecessor', async (position) => {
    const create = vi.fn(async () => true);
    const f = fixture();
    const predecessors = [undefined, f.items[0], testBar(), f.items[1]];
    render(<TestGantt {...ganttProps('forward', null)} toolbar testBarResources={['300']}
      testBarControls={controls({ create })} />);
    expect(plus()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(plus());
    expect(plus()).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(slots()).toHaveLength(4);
    fireEvent.click(slots()[position]!);
    expect(screen.queryByRole('group', { name: '機械' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    const after = predecessors[position];
    await waitFor(() => expect(create).toHaveBeenCalledWith('300', 30, after ? expect.objectContaining({ itemId: after.itemId }) : undefined, null));
    expect(plus()).toHaveAttribute('aria-pressed', 'false');
  });

  it('toggles off without opening a dialog and ignores bar taps while picking', () => {
    const props = ganttProps('forward', null);
    render(<TestGantt {...props} toolbar />);
    fireEvent.click(plus());
    const first = screen.getByTestId(`planning-gantt-bar-${fixture().items[0]!.itemId}`);
    expect(first).toBeDisabled();
    fireEvent.click(first);
    expect(props.onToggleItem).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: '工程のつながり' })).not.toBeInTheDocument();
    fireEvent.click(plus());
    expect(plus()).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: 'ここに差し込む' })).not.toBeInTheDocument();
  });
  it('shows the cutting toolbar ＋ and uses it to toggle markers', () => {
    render(<TestGantt {...ganttProps('forward', null)} category="cutting" toolbar />);
    const button = plus();
    expect(button).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(slots().length).toBeGreaterThan(0);
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: 'ここに差し込む' })).not.toBeInTheDocument();
  });
  it('places the purple ＋ at the right end of the single-resource heading with its aria name', () => {
    render(<TestGantt {...ganttProps()} />);
    const head = screen.getByTestId('planning-single-resource-head'); const plus = within(head).getByRole('button', { name: '棒を差し込む' });
    expect(head.lastElementChild).toBe(plus); expect(plus).toHaveStyle({ borderColor: '#a78bfa', background: 'rgba(167,139,250,.15)', color: '#c4b5fd' });
    expect(plus).toHaveClass('h-11', 'w-11');
    fireEvent.click(plus); expect(plus).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(slots()[0]!); expect(screen.getByRole('dialog', { name: 'テスト加工' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'やめる' })); expect(plus).toHaveAttribute('aria-pressed', 'false');
  });
  it.each([['backward', '300'], ['forward', null]] as const)('hides ＋ in %s with selection %s', (mode, resource) => {
    render(<TestGantt {...ganttProps(mode, resource)} />); expect(screen.queryByRole('button', { name: '棒を差し込む' })).not.toBeInTheDocument();
  });
  it('hides ＋ for original allocation', () => {
    render(<TestGantt {...ganttProps()} testBarCreationEnabled={false} />); expect(screen.queryByRole('button', { name: '棒を差し込む' })).not.toBeInTheDocument();
  });
  it.each(['300', '300+301'])('disables test insertion and strip writes while blocked for %s', (resource) => {
    const complete = vi.fn(), remove = vi.fn();
    render(<TestGantt {...ganttProps('forward', resource)} pieceDisabled
      testBarControls={controls({ disabled: true, selectedBar: testBar(), selectedId: testBar().itemId, complete, remove })} />);
    const plus = screen.getByRole('button', { name: '棒を差し込む' });
    const completion = screen.getByRole('button', { name: '完了にする' });
    const deletion = screen.getByRole('button', { name: '消す' });
    expect(plus).toBeDisabled(); expect(completion).toBeDisabled(); expect(deletion).toBeDisabled();
    fireEvent.click(plus); fireEvent.click(completion); fireEvent.click(deletion);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(complete).not.toHaveBeenCalled(); expect(remove).not.toHaveBeenCalled();
  });
  it('starts at 30 minutes, steps by five, and stops at 5 and 1440', () => {
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" onInsert={vi.fn(async () => true)} onClose={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'テスト5' })).toBeInTheDocument();
    const input = screen.getByRole('spinbutton', { name: '時間(分)' }); expect(input).toHaveValue(30); expect(input).toHaveAttribute('step', '5'); expect(input).toHaveAttribute('min', '5'); expect(input).toHaveAttribute('max', '1440');
    fireEvent.click(screen.getByRole('button', { name: '時間を5分増やす' })); expect(input).toHaveValue(35);
    fireEvent.click(screen.getByRole('button', { name: '時間を5分減らす' })); expect(input).toHaveValue(30);
    fireEvent.change(input, { target: { value: '5' } }); expect(screen.getByRole('button', { name: '時間を5分減らす' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '1440' } }); expect(screen.getByRole('button', { name: '時間を5分増やす' })).toBeDisabled();
    fireEvent.change(input, { target: { value: '5.5' } }); expect(screen.getByRole('button', { name: '差し込む' })).toBeDisabled();
    expect(screen.queryByRole('group', { name: '機械' })).not.toBeInTheDocument();
  });
  it('offers the default name and filters part candidates by a typed substring', async () => {
    const insert = vi.fn(async () => true);
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" onInsert={insert} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '機種名' })).toHaveAttribute('aria-pressed', 'true');
    const list = screen.getByRole('group', { name: '部品候補' });
    expect(within(list).getAllByRole('button')[0]).toHaveTextContent('テスト5');
    fireEvent.change(screen.getByRole('textbox', { name: '部品検索' }), { target: { value: 'らけ' } });
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    const candidate = within(list).getByRole('button', { name: 'モータブラケット' });
    expect(within(candidate).queryByText('★')).not.toBeInTheDocument();
    fireEvent.click(candidate);
    expect(screen.getByRole('heading', { name: 'モータブラケット' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(insert).toHaveBeenCalledWith('300', 30, 'モータブラケット'));
  });
  it('shows at most 30 recent names after merging full- and half-width duplicates', () => {
    api.recent = ['ＡＢＣ', '　', 'ABC', ...Array.from({ length: 40 }, (_, i) => `N${i}`)];
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" onInsert={vi.fn()} onClose={vi.fn()} />);
    const names = within(screen.getByRole('group', { name: '部品候補' })).getAllByRole('button').map(button => button.textContent);
    expect(names).toEqual(['テスト5', 'ABC', ...Array.from({ length: 29 }, (_, i) => `N${i}`)]);
    expect(screen.getByText('30件')).toBeInTheDocument();
  });

  it('defaults to recent in API order and switches candidate counts and search keys with each tab', () => {
    api.recent = ['ZETA', 'ALPHA'];
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" onInsert={vi.fn()} onClose={vi.fn()} />);
    const tab = (name: string) => screen.getByRole('button', { name });
    const input = screen.getByRole('textbox', { name: '部品検索' });
    const names = () => within(screen.getByRole('group', { name: '部品候補' })).getAllByRole('button').map(button => button.textContent);
    expect(tab('前に使った')).toHaveAttribute('aria-pressed', 'true');
    expect(names()).toEqual(['テスト5', 'ZETA', 'ALPHA']);
    expect(screen.getByText('2件')).toBeInTheDocument();
    fireEvent.click(tab('英数'));
    expect(tab('Z')).toBeEnabled();
    expect(tab('M')).toBeDisabled();
    fireEvent.click(tab('Z'));
    expect(input).toHaveValue('Z');
    expect(tab('E')).toBeEnabled();
    expect(names()).toEqual(['テスト5', 'ZETA']);
    expect(screen.getByText('1件')).toBeInTheDocument();

    fireEvent.click(tab('機種名'));
    expect(tab('機種名')).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveValue('');
    expect(screen.getByText('2件')).toBeInTheDocument();
    expect(tab('Z')).toBeDisabled();
    fireEvent.click(tab('かな'));
    expect(tab('も')).toBeEnabled();
    expect(tab('し')).toBeDisabled();
    fireEvent.change(input, { target: { value: 'シャフト' } });
    expect(names()).toEqual(['テスト5']);
    expect(screen.getByText('0件')).toBeInTheDocument();

    fireEvent.click(tab('部品名'));
    expect(tab('部品名')).toHaveAttribute('aria-pressed', 'true');
    expect(input).toHaveValue('');
    expect(tab('も')).toBeDisabled();
    expect(tab('し')).toBeEnabled();
    expect(names()).toEqual(['テスト5', 'ﾌﾟﾚｰﾄA-1', 'シャフト']);
  });

  it('shows the chosen machine names in the all-category picker and folds recent names to half width', () => {
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" legacyResources={['300', '301']} onInsert={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '機種名' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'モータブラケット' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '301' }));
    expect(screen.getByRole('button', { name: '軸受' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '前に使った' }));
    expect(screen.getByText('0件')).toBeInTheDocument();
  });

  it('folds full-width recent names into one half-width choice', () => {
    api.recent = ['ﾌﾟﾚｰﾄＡ-１', 'ﾌﾟﾚｰﾄA-1'];
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" onInsert={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '前に使った' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1件')).toBeInTheDocument();
  });

  it('starts rename with the current name in the recent search and clears it when switching tabs', () => {
    api.recent = ['ZETA', 'ALPHA'];
    render(<PlanningBoardTestBarRenameDialog name="ALPHA" resource="300" onRename={vi.fn()} onClose={vi.fn()} />);
    const input = screen.getByRole('textbox', { name: '名前' });
    expect(input).toHaveValue('ALPHA');
    expect(screen.getByRole('button', { name: '前に使った' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('1件')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'ZETA' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '機種名' }));
    expect(input).toHaveValue('');
    expect(screen.getByText('2件')).toBeInTheDocument();
  });

  it('passes a trimmed free-text name through the gantt insertion control', async () => {
    const create = vi.fn(async () => true);
    api.candidatesLoading = true;
    render(<TestGantt {...ganttProps()} testBarControls={controls({ create })} />);
    fireEvent.click(plus());
    fireEvent.click(slots()[0]!);
    const input = screen.getByRole('textbox', { name: '部品検索' });
    const insert = screen.getByRole('button', { name: '差し込む' });
    fireEvent.change(input, { target: { value: '名'.repeat(201) } });
    expect(insert).toBeDisabled();
    fireEvent.change(input, { target: { value: '  試作プレート ABC  ' } });
    fireEvent.click(insert);
    await waitFor(() => expect(create).toHaveBeenCalledWith('300', 30, undefined, '試作プレート ABC'));
  });
  it('shows a part name on the purple gantt bar, aria label and strip', () => {
    const named = testBar({ partName: 'モータブラケット', name: 'モータブラケット' });
    const f = fixture();
    const layout = buildPlanningBoardGanttLayout({ ...f.options, testBars: [named], mode: 'forward' });
    render(<TestGantt {...ganttProps()} category="cutting" mount={{ toggle: vi.fn(), setPallet: vi.fn(), disabled: false }} layout={layout} testBarControls={controls({ bars: [named], selectedBar: named, selectedId: named.itemId })} />);
    const bar = screen.getAllByTestId(`planning-gantt-bar-${named.itemId}`)[0]!;
    expect(bar).toHaveStyle({ backgroundColor: '#c4b5fd' });
    expect(bar).toHaveAttribute('aria-label', expect.stringContaining('モータブラケット'));
    expect(within(bar).getByText('モータブラケット')).toBeInTheDocument();
    expect(screen.getAllByText('モータブラケット').length).toBeGreaterThan(1);
    expect(screen.queryByRole('button', { name: '取り付け' })).not.toBeInTheDocument();
  });
  it.each([['cutting', '300'], ['all', '300'], ['cutting', '300+301']] as const)('toggles a test bar mount in %s on %s and saves its pallet', async (category, machines) => {
    const initial = testBar({ alternateRank: 1 });
    const { f, data } = optimisticBoard([initial]);
    const mounted = { ...initial, version: 2, mountedResourceCd: '300', countingStartedAt: f.options.now?.toISOString() };
    const numbered = { ...mounted, version: 3, mountedPalletNo: 9 };
    const unmounted = { ...initial, version: 4 };
    for (const saved of [mounted, numbered, unmounted]) {
      api.mutate.mockResolvedValueOnce({ sourceRevision: `r${saved.version}`, testBar: saved, testBars: [saved], items: [] });
    }
    const toggle = vi.fn();
    function Harness() {
      const { controls, queue } = useTestBoard(data);
      const layout = buildPlanningBoardGanttLayout({ ...f.options, items: [], testBars: controls.bars, mode: 'forward' });
      return <TestGantt {...ganttProps('forward', machines)} category={category} resourceCategories={{ '300': 'cutting' }} layout={layout}
        testBarControls={controls} mount={{ toggle, setPallet: vi.fn(), disabled: queue.pending }} />;
    }
    render(<Harness />);
    const bar = () => screen.getAllByTestId(`planning-gantt-bar-${initial.itemId}`)[0]!;
    const mark = `planning-gantt-mount-${initial.itemId}`;
    const doubleTap = () => {
      fireEvent.click(bar(), { detail: 1 });
      fireEvent.click(bar(), { detail: 1 });
    };
    doubleTap();
    expect(screen.getByTestId(mark)).toBeInTheDocument();
    const dialog = screen.getByRole('dialog', { name: 'パレット番号' });
    const pane = bar().closest('[data-testid="planning-board-gantt"]');
    if (machines === '300+301') {
      expect(pane).not.toContainElement(dialog);
      expect(dialog.parentElement?.parentElement).toBe(screen.getByRole('region', { name: 'テスト加工' }).parentElement);
    } else expect(pane).toContainElement(dialog);
    const keypad = within(dialog);
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(initial.itemId, 'mount', expect.objectContaining({ expectedVersion: 1 })));
    fireEvent.click(keypad.getByRole('button', { name: '9' }));
    await waitFor(() => expect(keypad.getByRole('button', { name: '決定' })).toBeEnabled());
    fireEvent.click(keypad.getByRole('button', { name: '決定' }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(initial.itemId, 'mount', expect.objectContaining({ expectedVersion: 2, mountedPalletNo: 9 })));
    expect(screen.getByTestId(mark)).toHaveTextContent('9');
    doubleTap();
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(initial.itemId, 'unmount', expect.objectContaining({ expectedVersion: 3 })));
    expect(screen.queryByTestId(mark)).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'パレット番号' })).not.toBeInTheDocument();
    expect(toggle).not.toHaveBeenCalled();
  });
  it('right-drags a mounted test head without opening the menu and rolls back a failed queued shift', async () => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    const start = '2026-11-04T23:00:00.000Z';
    const first = '2026-11-04T23:05:00.000Z';
    const second = '2026-11-04T23:10:00.000Z';
    const head = testBar({ alternateRank: 1, mountedResourceCd: '300', countingStartedAt: start });
    const { f, data } = optimisticBoard([head]);
    const board = { ...data, resources: ['300'], resourceCategories: { '300': 'cutting' as const } };
    const onError = vi.fn();
    let saveFirst!: (result: { countingStartedAt: string }) => void;
    let failSecond!: (error: Error) => void;
    api.shift.mockImplementationOnce(() => new Promise((resolve) => { saveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failSecond = reject; }));

    function Harness({ current = head }: { current?: GrindingPlanningBoardTestBar }) {
      const { controls, queue } = useTestBoard({ ...board, testBars: [current] }, onError);
      const ganttLayout = buildPlanningBoardGanttLayout({ ...f.options, category: 'cutting', resources: board.resources,
        items: [], testBars: controls.bars, scale: 2 });
      return <PlanningBoardPageView {...{
        data: board, ganttEnabled: true, ganttLayout, gantt: {
          mode: 'forward', scale: 2, testBarControls: controls, singleResourceLanes: board.resources, dailyHoursByResource: {}
        },
        category: 'cutting', view: 'resource', allocation: 'alternate', resourcesQuery: {}, selectedItemIds: new Set<string>(),
        focusedSeiban: null, setFocusedSeiban: vi.fn(), registeredFseibans: [],
        bulkReady: true, rankMutationReady: true, writeQueue: queue, mountActions: { toggle: vi.fn(), setPallet: vi.fn() }
      } as unknown as ComponentProps<typeof PlanningBoardPageView>} />;
    }

    const { rerender } = render(<Harness />);
    const bar = () => screen.getByTestId(`planning-gantt-bar-${head.itemId}`);
    const left = () => parseFloat(bar().style.left);
    const initialLeft = left();
    const step = parseFloat(bar().style.width) / 6;
    const down = () => fireEvent.pointerDown(bar(), { clientX: 100, button: 2, buttons: 2 });
    const up = () => fireEvent.pointerUp(bar(), { clientX: 100 + step, button: 2 });
    down();
    expect(fireEvent.contextMenu(bar(), { button: 2 })).toBe(false);
    fireEvent.pointerMove(bar(), { clientX: 100 + step, buttons: 2 });
    expect(left()).toBeGreaterThan(initialLeft);
    expect(api.shift).not.toHaveBeenCalled();
    up();
    expect(api.shift).toHaveBeenCalledExactlyOnceWith({ itemId: head.itemId, expectedCountingStartedAt: start, countingStartedAt: first });
    const firstLeft = left();
    down();
    up();
    expect(api.shift).toHaveBeenCalledTimes(1);
    expect(left()).toBeGreaterThan(firstLeft);
    await act(async () => saveFirst({ countingStartedAt: first }));
    expect(api.shift).toHaveBeenLastCalledWith({ itemId: head.itemId, expectedCountingStartedAt: first, countingStartedAt: second });
    const failure = new Error('save failed');
    await act(async () => failSecond(failure));
    expect(onError).toHaveBeenCalledWith(failure);
    expect(left()).toBeCloseTo(firstLeft);
    rerender(<Harness current={{ ...head, countingStartedAt: first }} />);
    rerender(<Harness current={head} />);
    expect(left()).toBeCloseTo(initialLeft);
  });
  it('shows a full-width machine name in half-width on the bar, strip and candidates', () => {
    const named = testBar({ partName: 'ＤＡＤ３２４０', name: 'ＤＡＤ３２４０' });
    const f = fixture();
    const layout = buildPlanningBoardGanttLayout({ ...f.options, testBars: [named], mode: 'forward' });
    render(<TestGantt {...ganttProps()} layout={layout} testBarControls={controls({ bars: [named], selectedBar: named, selectedId: named.itemId })} />);
    const bar = screen.getAllByTestId(`planning-gantt-bar-${named.itemId}`)[0]!;
    expect(bar).toHaveAttribute('aria-label', expect.stringContaining('DAD3240'));
    expect(within(bar).getByText('DAD3240')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'テスト加工' })).getByText('DAD3240')).toBeInTheDocument();
    expect(screen.queryByText('ＤＡＤ３２４０')).not.toBeInTheDocument();
    cleanup();
    render(<PlanningBoardTestBarDialog sequence={5} resource="300" onInsert={vi.fn(async () => true)} onClose={vi.fn()} />);
    expect(within(screen.getByRole('group', { name: '部品候補' })).getByRole('button', { name: /ﾌﾟﾚｰﾄA-1/ })).toHaveTextContent('ﾌﾟﾚｰﾄA-1');
    expect(screen.getByText('2件')).toBeInTheDocument();
  });
  it('uses the marker machine in the two-machine view, including an empty lane', async () => {
    const create = vi.fn(async () => true);
    render(<TestGantt {...ganttProps('forward', '300+301')} testBarControls={controls({ create })} />);
    fireEvent.click(plus());
    fireEvent.click(within(screen.getByRole('region', { name: '301' })).getByRole('button', { name: 'ここに差し込む' }));
    fireEvent.click(screen.getByRole('button', { name: '軸受' }));
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith('301', 30, undefined, '軸受'));
  });
  it('shows the test name and minutes with the approved bar colors', () => {
    render(<TestGantt {...ganttProps()} />);
    const bar = screen.getAllByTestId(`planning-gantt-bar-${testBar().itemId}`)[0]!;
    expect(bar).toHaveStyle({ backgroundColor: '#c4b5fd', color: '#1e1b4b' });
    expect(within(bar).getByText('テスト4')).toBeInTheDocument(); expect(within(bar).getByText('30分')).toBeInTheDocument();
  });
  it('shows only the test rank band and skips missing standard hours', async () => {
    const f = fixture();
    const items = [
      { ...f.items[0]!, specialDue: { kind: 'today' as const, expiresAt: '2099-01-01' } },
      { ...f.items[1]!, standardHoursMissing: true },
    ];
    const create = vi.fn(async () => true);
    const layout = buildPlanningBoardGanttLayout({ ...f.options, items, mode: 'forward' });
    render(<TestGantt {...ganttProps('forward', null)} toolbar layout={layout} testBarResources={['300']} testBarControls={controls({ create })} />);
    fireEvent.click(plus());
    expect(slots()).toHaveLength(2);
    fireEvent.click(slots().at(-1)!);
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(create).toHaveBeenCalledWith('300', 30, expect.objectContaining({ itemId: testBar().itemId }), null));
  });
  it('opens the strip for an inserted selection in the two-machine view', () => {
    render(<TestGantt {...ganttProps('forward', '300+301')} testBarControls={controls({ selectedBar: testBar(), selectedId: testBar().itemId })} />);
    expect(screen.getByRole('button', { name: '消す' })).toBeInTheDocument();
  });
  it('shows manual completion, delete and close in the selected test strip', () => {
    const complete = vi.fn(), remove = vi.fn(), close = vi.fn();
    const { rerender } = render(<PlanningBoardTestBarStrip item={testBar()} bottom={0} onComplete={complete} onChangeMinutes={vi.fn()} onRemove={remove} onClose={close} />);
    expect(screen.getByText('300')).toBeInTheDocument(); expect(screen.getByText('30分')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完了にする' })); expect(complete).toHaveBeenCalledWith(testBar(), 'complete');
    rerender(<PlanningBoardTestBarStrip item={testBar({ isCompleted: true })} bottom={0} onComplete={complete} onChangeMinutes={vi.fn()} onRemove={remove} onClose={close} />);
    fireEvent.click(screen.getByRole('button', { name: '未完了に戻す' })); expect(complete).toHaveBeenLastCalledWith(testBar({ isCompleted: true }), 'incomplete');
    fireEvent.click(screen.getByRole('button', { name: '消す' })); expect(remove).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '× 閉じる' })); expect(close).toHaveBeenCalled();
  });
  it('changes the minutes in steps of five and disables − at 5', async () => {
    const made = testBar(); api.mutate.mockResolvedValue({ sourceRevision: 'r2', testBar: { ...made, minutes: 35, version: 2 }, testBars: [{ ...made, minutes: 35, version: 2 }], items: [] });
    const enqueue = (write: PlanningBoardWrite) => { void write.save({ sourceRevision: 'r1', item: (item) => item, laneGuard: () => ({}) }).then(write.onSaved); return true; };
    const data = { siteKey: 'site', sourceRevision: 'r1', testBars: [made], nextTestBarSequence: 5 } as unknown as GrindingPlanningBoardResponse;
    const Harness = () => {
      const testControls = usePlanningBoardTestBars({ data, enqueue, remember: vi.fn(), disabled: false });
      return testControls.selectedBar
        ? <PlanningBoardTestBarStrip item={testControls.selectedBar} bottom={0} onComplete={vi.fn()} onChangeMinutes={testControls.changeMinutes} onRemove={vi.fn()} onClose={vi.fn()} />
        : <button type="button" onClick={() => testControls.select(made, true)}>選ぶ</button>;
    };
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: '選ぶ' }));
    fireEvent.click(screen.getByRole('button', { name: '5分長く' }));
    expect(await screen.findByText('35分')).toBeInTheDocument();
    expect(api.mutate).toHaveBeenCalledWith(made.itemId, 'minutes', expect.objectContaining({ minutes: 35, expectedVersion: 1 }));
    cleanup();
    render(<PlanningBoardTestBarStrip item={testBar({ minutes: 5 })} bottom={0} onComplete={vi.fn()} onChangeMinutes={vi.fn()} onRemove={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: '5分短く' })).toBeDisabled();
  });
  it.each(['grinding', 'cutting'] as const)('renames from the %s strip using the existing versioned mutation', async (category) => {
    const made = testBar();
    const renamed = { ...made, partName: 'モータブラケット', name: 'モータブラケット', version: 2 };
    api.mutate.mockResolvedValue({ sourceRevision: 'r2', testBar: renamed, testBars: [renamed], items: [] });
    const enqueue = (write: PlanningBoardWrite) => { void write.save({ sourceRevision: 'r1', item: (item) => item, laneGuard: () => ({}) }).then(write.onSaved); return true; };
    const data = { siteKey: 'site', sourceRevision: 'r1', testBars: [made] } as unknown as GrindingPlanningBoardResponse;
    function Harness() {
      const controls = usePlanningBoardTestBars({ data, enqueue, remember: vi.fn(), disabled: false });
      return <TestGantt {...ganttProps()} category={category} testBarControls={{ ...controls, selectedBar: controls.bars[0] ?? null }} />;
    }
    const client = new QueryClient();
    const candidatesKey = productionScheduleQueryKeys.grindingPlanningBoardTestBarPartCandidates();
    client.setQueryData(candidatesKey, { parts: [], recent: [] });
    render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
    fireEvent.click(screen.getByRole('button', { name: '名前を書き換える' }));
    const input = screen.getByRole<HTMLInputElement>('textbox', { name: '名前' });
    expect(input).toHaveFocus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, made.name.length]);
    fireEvent.click(screen.getByRole('button', { name: '全部消す' }));
    expect(screen.getByRole('button', { name: '決める' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'ラケ' } });
    const candidate = screen.getByRole('button', { name: 'モータブラケット' });
    expect(within(candidate).queryByText('★')).not.toBeInTheDocument();
    fireEvent.click(candidate);
    fireEvent.click(screen.getByRole('button', { name: '決める' }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith(made.itemId, 'rename', expect.objectContaining({ partName: renamed.partName, expectedVersion: 1 })));
    expect(within(screen.getByRole('region', { name: 'テスト加工' })).getByText(renamed.name)).toBeInTheDocument();
    expect(client.getQueryState(candidatesKey)?.isInvalidated).toBe(true);
    client.clear();
  });
  it('keeps a completed selection available for the second ✓ press after its bar disappears', () => {
    render(<TestGantt {...ganttProps()} testBarControls={controls({ bars: [testBar({ isCompleted: true })], selectedBar: testBar({ isCompleted: true }), selectedId: testBar().itemId })} />);
    expect(screen.getByRole('button', { name: '未完了に戻す' })).toBeInTheDocument();
  });
  it('adds unfinished test minutes to both time sources', () => {
    const item = fixture().items[0]!;
    render(<PlanningBoardSingleResourceHead resourceCd="300" names={[]} hours={8} pausesForBreaks averageSeconds={undefined} disabled={false} pickerOpen={false}
      items={[{ ...item, originalRequiredMinutes: 15, ownRequiredMinutes: 45 }]} testMinutes={30} onCapacityChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: /元の値/ })).toHaveTextContent('0.8h'); expect(screen.getByRole('button', { name: /独自の値/ })).toHaveTextContent('1.3h');
  });
});

describe('テスト加工の順番と選択', () => {
  it('preserves ordinary original-allocation order and inserts tests in their saved slots', () => {
    const f = fixture(); const items = f.items.map((item, index) => ({ ...item, alternateRank: index ? 1 : 3 }));
    const bars = planningBoardVisibleBars(buildPlanningBoardGanttLayout({ ...f.options, items, allocation: 'original' })).sort((a, b) => a.start! - b.start!);
    expect(bars.map((bar) => bar.item.itemId)).toEqual([items[0]!.itemId, testBar().itemId, items[1]!.itemId]);
  });
  it('pushes following bars by the test duration and ignores seiban/arrival membership', () => {
    const f = fixture(); const layout = buildPlanningBoardGanttLayout({ ...f.options, arrivalFilterEnabled: true });
    const bars = planningBoardVisibleBars(layout).sort((a, b) => a.start! - b.start!);
    expect(bars.map((bar) => bar.item.itemId)).toEqual([f.items[0]!.itemId, testBar().itemId, f.items[1]!.itemId]);
    expect((bars[1]!.end! - bars[1]!.start!) * 1440).toBeCloseTo(30);
    expect(bars[2]!.start).toBeCloseTo(bars[1]!.end!);
    const testsOnly = buildPlanningBoardGanttLayout({ ...f.options, items: [] });
    expect(planningBoardVisibleBars(testsOnly).map((bar) => bar.item.itemId)).toEqual([testBar().itemId]);
  });
  it('breaks same-part setup continuity across a test', () => {
    const f = fixture(); const items = f.items.map((item, i) => ({ ...item, kind: 'piece' as const, itemId: `piece:${i}`, parentItemId: 'parent', piecePosition: i + 1,
      fhincd: 'H', fseiban: 'S', unitRequiredMinutes: 10, setupMinutes: 5, ops: [{ opNo: 1, minutes: 10 }] }));
    const options = { ...f.options, items, resourceMinutes: { ownSourceResourceCds: ['300'], values: [{ resourceCd: '300', fhincd: 'H', perUnitMinutes: 10, setupMinutes: 5 }] } };
    const bars = planningBoardVisibleBars(buildPlanningBoardGanttLayout(options));
    expect(bars.filter((bar) => bar.item.kind === 'piece').every((bar) => (bar.setupSegments?.length ?? 0) > 0)).toBe(true);
    expect(bars.find((bar) => bar.item.kind === 'test')?.setupSegments).toBeUndefined();
  });
  it('keeps test slots in automatic and due ordering while ordinary bars move', () => {
    const f = fixture(); const items = f.items.map((item, i) => ({ ...item, originalDueDate: i ? '2026-11-05' : '2026-11-20' }));
    const options = { ...f.options, items };
    expect(planningBoardLaneOrder(options)['300']).toEqual([items[0]!.itemId, testBar().itemId, items[1]!.itemId]);
    const proposal = planningBoardAutoOrder(options, new Set());
    expect(proposal['300']).toEqual([items[1]!.itemId, testBar().itemId, items[0]!.itemId]);
    expect(mergeVisibleResourceOrder(planningBoardLaneOrder(options)['300']!, [items[1]!.itemId, items[0]!.itemId])).toEqual([items[1]!.itemId, testBar().itemId, items[0]!.itemId]);
  });
  it('permits test reordering only within the unbanded lane and rejects another machine', () => {
    const f = fixture(); const bars = planningBoardVisibleBars(buildPlanningBoardGanttLayout(f.options)); const test = bars.find((bar) => bar.item.kind === 'test')!;
    const normal = bars.find((bar) => bar.item.kind !== 'test')!;
    const special = { ...normal, item: { ...f.items[0]!, specialDue: { kind: 'today' as const, expiresAt: '2099-01-01' } } };
    expect(canReorderForwardBars(test, special)).toBe(false);
    expect(canReorderForwardBars(special, test)).toBe(false);
    expect(canReorderForwardBars(test, normal)).toBe(true);
    expect(canReorderForwardBars(normal, test)).toBe(true);
    expect(canReorderForwardBars(test, { ...test, item: testBar({ itemId: 'test:33a2ef84-772f-4822-b4e3-bc1c930a9c83' }) })).toBe(true);
    expect(canReorderForwardBars(test, { ...normal, resource: '301' })).toBe(false);
    const board = document.createElement('div'), lane = document.createElement('div'); lane.dataset.ganttLane = ''; lane.dataset.resourceCode = '301'; board.append(lane);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [lane] });
    expect(findForwardDrop(0, 0, test, new Set(['300', '301']), board, [], f.options.today.length, 100)).toBeNull();
  });
  it('selects the server-assigned test after insertion and keeps create/delete undo actions', async () => {
    const made = testBar(); const response = { sourceRevision: 'r2', testBar: made, testBars: [made], nextTestBarSequence: 5, items: [] };
    api.create.mockResolvedValue(response); api.mutate.mockResolvedValue({ ...response, sourceRevision: 'r3', testBar: { ...made, version: 2, deletedAt: '2026-11-05' }, testBars: [] });
    const remember = vi.fn(); const writes: PlanningBoardWrite[] = [];
    const enqueue = (write: PlanningBoardWrite) => { writes.push(write); void write.save({ sourceRevision: 'r1', item: (item) => item, laneGuard: () => ({}) }).then(write.onSaved); return true; };
    const data = { siteKey: 'site', sourceRevision: 'r1', testBars: [], nextTestBarSequence: 4 } as unknown as GrindingPlanningBoardResponse;
    const { result } = renderHook(() => usePlanningBoardTestBars({ data, enqueue, remember, disabled: false }));
    await act(async () => { expect(await result.current.create('300', 30)).toBe(true); });
    expect(result.current.selectedId).toBe(made.itemId); expect(remember).toHaveBeenLastCalledWith(made, 'delete');
    await act(async () => result.current.remove(made)); await waitFor(() => expect(remember).toHaveBeenLastCalledWith(expect.objectContaining({ version: 2 }), 'restore', null));
    expect(result.current.selectedId).toBeNull(); expect(writes.every((write) => write.order)).toBe(true);
    const done = vi.fn(); api.mutate.mockResolvedValue({ ...response, sourceRevision: 'r4', testBar: { ...made, version: 3 } });
    await act(async () => result.current.undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item: { ...made, version: 2 }, action: 'restore' } }, done));
    await waitFor(() => expect(done).toHaveBeenCalled()); expect(api.mutate).toHaveBeenLastCalledWith(made.itemId, 'restore', expect.objectContaining({ expectedVersion: 2 }));
  });
  it('drops a completion undo without sending it when another terminal already put the bar back', () => {
    const mounted = testBar({ mountedResourceCd: '300' });
    const { data } = optimisticBoard([mounted]);
    const enqueue = vi.fn(), done = vi.fn();
    const { result } = renderHook(() => usePlanningBoardTestBars({ data, enqueue, remember: vi.fn(), disabled: false }));
    act(() => { result.current.undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item: { ...mounted, isCompleted: true }, action: 'incomplete' } }, done); });
    expect(done).toHaveBeenCalledOnce();
    expect(enqueue).not.toHaveBeenCalled();
  });
  const renderUndo = (testBars: GrindingPlanningBoardTestBar[] | undefined, disabled = false) => {
    const data = testBars && optimisticBoard(testBars).data;
    const writes: PlanningBoardWrite[] = [];
    const enqueue = vi.fn((write: PlanningBoardWrite) => { writes.push(write); return true; });
    const done = vi.fn();
    const { result } = renderHook(() => usePlanningBoardTestBars({ data, enqueue, remember: vi.fn(), disabled }));
    const undo = (action: 'delete' | 'complete' | 'incomplete') => act(() => {
      result.current.undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item: testBar(), action } }, done);
    });
    return { undo, writes, enqueue, done };
  };
  it.each(['complete', 'incomplete'] as const)('sends a %s undo for a bar that has gone and drops it', action => {
    const h = renderUndo([]);
    h.undo(action);
    expect(h.enqueue).toHaveBeenCalledOnce();
    expect(h.done).toHaveBeenCalledOnce();
  });
  it('keeps the deletion undo while its own delete is still saving and then fails', () => {
    const h = renderUndo([testBar()]);
    h.undo('delete');
    h.undo('delete');
    expect(h.enqueue).toHaveBeenCalledTimes(2);
    act(() => h.writes[0]!.onFailed?.(new Error('failed')));
    expect(h.done).not.toHaveBeenCalled();
  });
  it.each(['delete', 'complete', 'incomplete'] as const)('keeps the %s undo when the bar is still there and saving fails', action => {
    const h = renderUndo([testBar({ isCompleted: action === 'incomplete' })]);
    h.undo(action);
    expect(h.enqueue).toHaveBeenCalledOnce();
    act(() => h.writes[0]!.onFailed?.(new Error('failed')));
    expect(h.done).not.toHaveBeenCalled();
  });
  it.each(['disabled', 'without data'] as const)('neither sends nor drops an undo while %s on a locally stored board', state => {
    const useOffline = offline.usePlanningBoardOffline;
    const spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({ ...useOffline(), localOperationEnabled: true }));
    try {
      const h = renderUndo(state === 'disabled' ? [] : undefined, state === 'disabled');
      h.undo('delete');
      expect(h.enqueue).not.toHaveBeenCalled();
      expect(h.done).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  it.each([
    ['restore', testBar({ deletedAt: '2026-11-05' }), testBar()],
    ['delete', testBar(), testBar({ itemId: 'test:local-1' })]
  ] as const)('still queues the %s undo when a locally stored board holds the bar deleted or under its server id', (action, row, item) => {
    const useOffline = offline.usePlanningBoardOffline;
    const outbox = { testBarIds: { 'local-1': { serverItemId: testBar().itemId } } } as unknown as ReturnType<typeof useOffline>['outbox'];
    const spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({ ...useOffline(), localOperationEnabled: true, outbox }));
    try {
      const enqueue = vi.fn((_write: PlanningBoardWrite) => true), done = vi.fn();
      const { data } = optimisticBoard([row]);
      const { result } = renderHook(() => usePlanningBoardTestBars({ data, enqueue, remember: vi.fn(), disabled: false }));
      act(() => { result.current.undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item, action } }, done); });
      expect(enqueue.mock.calls[0]![0].localRequest?.operationType).toBe(`test-bar/${action}`);
      expect(done).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
  });
  it('undoes completion and then insertion on a locally stored board', async () => {
    const useOffline = offline.usePlanningBoardOffline;
    const spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({ ...useOffline(), localOperationEnabled: true }));
    try {
      const { data } = optimisticBoard([]);
      const history: NonNullable<Parameters<PlanningBoardTestBarControls['undo']>[0]['testBarUndo']>[] = [];
      const enqueue = vi.fn((write: PlanningBoardWrite) => { write.onSaved?.({}, new Map()); return true; });
      const { result, rerender } = renderHook(({ board }) => usePlanningBoardTestBars({ data: board, enqueue, disabled: false,
        remember: (item, action) => { history.push({ item, action }); } }), { initialProps: { board: data } });
      await act(async () => { await result.current.create('300', 30); });
      const made = history[0]!.item;
      const show = (isCompleted: boolean) => rerender({ board: { ...data, testBars: [{ ...made, isCompleted }] } });
      show(false);
      act(() => result.current.complete(result.current.bars[0]!, 'complete'));
      show(true);
      const undo = () => act(() => {
        result.current.undo({ id: 1, scope: 'site', orders: [], testBarUndo: history.at(-1)! }, () => { history.pop(); });
      });
      undo();
      show(false);
      undo();
      expect(enqueue.mock.calls.at(-1)![0].localRequest?.operationType).toBe('test-bar/delete');
      expect(history).toEqual([]);
    } finally { spy.mockRestore(); }
  });
  it.each(['normal', 'head', 'test', 'band'] as const)('keeps the %s predecessor through queued delete and undo', async (scenario) => {
    const made = testBar({ alternateRank: scenario === 'head' || scenario === 'band' ? 1 : 2 });
    const { data } = optimisticBoard([made]);
    data.items = data.items.map((item, index) => ({ ...item, alternateRank: index ? 3 : 1,
      ...(scenario === 'band' && !index ? { specialDue: { kind: 'today' as const, expiresAt: '2099-01-01' } } : {}) }));
    const predecessor = testBar({ itemId: 'test:predecessor', alternateRank: 1 });
    if (scenario === 'test') { data.testBars = [predecessor, made]; data.items = []; }
    if (scenario === 'head') data.items = data.items.map((item) => ({ ...item, alternateRank: 3 }));
    const expected = scenario === 'normal' ? data.items[0]!.itemId : scenario === 'test' ? predecessor.itemId : null;
    const remember = vi.fn(); const writes: PlanningBoardWrite[] = [];
    const enqueue = (write: PlanningBoardWrite) => { writes.push(write); return true; };
    const { result } = renderHook(() => usePlanningBoardTestBars({ data, enqueue, remember, disabled: false }));
    act(() => result.current.remove(made));
    const deleted = { ...made, version: 2, deletedAt: '2026-11-05' };
    api.mutate.mockResolvedValueOnce({ sourceRevision: 'r2', testBar: deleted, testBars: [] });
    await act(async () => { const saved = await writes[0]!.save({ sourceRevision: 'r1', item: (item) => item, laneGuard: () => ({}) }); writes[0]!.onSaved?.(saved); });
    expect(remember).toHaveBeenCalledWith(deleted, 'restore', expected);
    const [item, action, restoreAfterItemId] = remember.mock.calls[0]!;
    act(() => { result.current.undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item, action, restoreAfterItemId } }, vi.fn()); });
    // The queue retains the captured anchor until save is run later with a fresh revision.
    api.mutate.mockResolvedValueOnce({});
    await writes[1]!.save({ sourceRevision: 'r3', item: (item) => item, laneGuard: () => ({}) });
    expect(api.mutate).toHaveBeenLastCalledWith(made.itemId, 'restore', expect.objectContaining({ sourceRevision: 'r3', restoreAfterItemId: expected }));
  });
  it('keeps the shared write response on the current plant and drops it on a switch', () => {
    const mishima = testBar();
    const sendai = testBar({ itemId: 'test:sendai', resourceCd: 'BKPL' });
    const { data } = optimisticBoard([]);
    const { result, rerender } = renderHook(({ scope }) => usePlanningBoardTestBars({
      scope, data: { ...data, resources: scope === 'sendai' ? ['BKPL'] : ['300'] },
      enqueue: vi.fn(), remember: vi.fn(), disabled: false
    }), { initialProps: { scope: 'sendai' } });
    act(() => result.current.accept({ sourceRevision: 'r2', testBars: [mishima, sendai] }));
    expect(result.current.bars).toEqual([sendai]);
    rerender({ scope: 'mishima' });
    expect(result.current.bars).toEqual([]);
  });

  it.each(['complete', 'delete', 'create'] as const)('uses the refreshed version for %s after an overlay is superseded', async (action) => {
    const original = testBar();
    const saved = testBar({ version: 2, itemRevision: 'test:r2' });
    const fresh = testBar({ version: 3, itemRevision: 'test:r3' });
    const { data } = optimisticBoard([original]);
    const writes: PlanningBoardWrite[] = [];
    const enqueue = (write: PlanningBoardWrite) => { writes.push(write); return true; };
    const { result, rerender } = renderHook(({ board }) => usePlanningBoardTestBars({ data: board, enqueue, remember: vi.fn(), disabled: false }), { initialProps: { board: data } });
    act(() => result.current.accept({ sourceRevision: 'r2', testBars: [saved], nextTestBarSequence: 5 }));
    expect(result.current.bars).toEqual([saved]);
    rerender({ board: { ...data, sourceRevision: 'r3', testBars: [fresh] } });
    expect(result.current.bars).toEqual([fresh]);
    act(() => {
      if (action === 'create') void result.current.create('300', 30, fresh);
      else if (action === 'delete') result.current.remove(fresh);
      else result.current.complete(fresh, 'complete');
    });
    api.create.mockResolvedValue({}); api.mutate.mockResolvedValue({});
    await writes[0]!.save({ sourceRevision: 'r3', item: (item) => item, laneGuard: () => ({}) });
    if (action === 'create') expect(api.create).toHaveBeenCalledWith(expect.objectContaining({
      afterItem: { itemId: fresh.itemId, itemRevision: fresh.itemRevision, overrideVersion: 3 }
    }));
    else expect(api.mutate).toHaveBeenCalledWith(fresh.itemId, action, expect.objectContaining({ expectedVersion: 3 }));
  });
  it('keeps cached test data isolated by site and blocks writes while offline', async () => {
    const data = { siteKey: 'A', sourceRevision: 'r1', testBars: [testBar()], nextTestBarSequence: 5 } as unknown as GrindingPlanningBoardResponse;
    const enqueue = vi.fn(); const remember = vi.fn();
    const { result, rerender } = renderHook(({ board, disabled }) => usePlanningBoardTestBars({ data: board, enqueue, remember, disabled }), { initialProps: { board: data, disabled: true } });
    await act(async () => { expect(await result.current.create('300', 30)).toBe(false); }); expect(enqueue).not.toHaveBeenCalled();
    rerender({ board: { ...data, siteKey: 'B', testBars: [] }, disabled: false }); expect(result.current.bars).toEqual([]);
  });
});

function optimisticBoard(initialBars = [testBar()]) {
  const f = fixture();
  const data = { siteKey: 'site', sourceRevision: 'r1', items: f.items, seibanOrder: f.seibans,
    testBars: initialBars, nextTestBarSequence: 5 } as unknown as GrindingPlanningBoardResponse;
  return { f, data };
}
function useTestBoard(data: GrindingPlanningBoardResponse, onError = vi.fn(), refresh: () => Promise<unknown> = async () => undefined) {
  const queue = usePlanningBoardWriteQueue({ scope: data.siteKey, items: data.items, order: data.seibanOrder, sourceRevision: data.sourceRevision, laneRevisions: data.laneRevisions,
    refresh, onStart: vi.fn(), onSuccess: vi.fn(), onError });
  const controls = usePlanningBoardTestBars({ data, items: queue.items, enqueue: queue.enqueue,
    testBarTiming: queue.testBarTiming, remember: vi.fn(), disabled: queue.blocked });
  return { controls, queue };
}

describe.each([false, true])('保存中の操作と完了後の選び (localOperationEnabled=%s)', local => {
  let spy: { mockRestore: () => void } | undefined;
  afterEach(() => spy?.mockRestore());
  const target = testBar();
  const other = testBar({ itemId: 'test:33a2ef84-772f-4822-b4e3-bc1c930a9c83', sequence: 6, name: 'テスト6', alternateRank: 4 });
  const tap = (itemId: string) => fireEvent.click(screen.getAllByTestId(`planning-gantt-bar-${itemId}`)[0]!);
  function setup(initial: GrindingPlanningBoardTestBar[], resource = '300') {
    if (local) {
      const useOffline = offline.usePlanningBoardOffline;
      spy = vi.spyOn(offline, 'usePlanningBoardOffline').mockImplementation(() => ({ ...useOffline(), localOperationEnabled: true }));
    }
    const { f, data } = optimisticBoard(initial);
    const props = ganttProps('forward', resource), writes: PlanningBoardWrite[] = [];
    const enqueue = (write: PlanningBoardWrite) => { writes.push(write); return true; };
    let controls!: PlanningBoardTestBarControls, show!: (testBars: GrindingPlanningBoardTestBar[]) => void;
    function Board() {
      const [board, setBoard] = useState(data);
      show = testBars => setBoard(previous => ({ ...previous, testBars }));
      controls = usePlanningBoardTestBars({ data: board, enqueue, remember: vi.fn(), disabled: false });
      return <TestGantt {...props} layout={buildPlanningBoardGanttLayout({ ...f.options, testBars: controls.bars })} testBarControls={controls} />;
    }
    render(<Board />);
    const finish = async (bar: GrindingPlanningBoardTestBar, testBars: GrindingPlanningBoardTestBar[]) => {
      const response = { sourceRevision: 'r2', testBar: bar, testBars, items: [], nextTestBarSequence: 7 };
      api.create.mockResolvedValue(response); api.mutate.mockResolvedValue(response);
      await act(async () => {
        const saved = await writes[0]!.save({ sourceRevision: 'r1', item: (item) => item, laneGuard: () => ({}) });
        writes[0]!.onSaved?.(saved, new Map());
        if (local) show(testBars);
      });
    };
    return { items: f.items, writes, finish, controls: () => controls };
  }
  it.each(['create', 'restore'].flatMap(action => [
    [action, 'strip', '300'], [action, 'strip', '300+301'], [action, 'other', '300'],
    [action, 'none', '300'], [action, 'closed', '300'], [action, 'before', '300']
  ]))('%s: %s while saving (%s)', async (action, during, resource) => {
    const h = setup(action === 'restore' && local ? [{ ...target, deletedAt: '2026-11-05' }, other] : [other], resource);
    const open = () => tap(h.items[0]!.itemId);
    if (during === 'before') open();
    await act(async () => {
      if (action === 'create') await h.controls().create('300', 30);
      else h.controls().undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item: { ...target, version: 2 }, action: 'restore' } }, vi.fn());
    });
    if (during === 'strip' || during === 'closed') open();
    if (during === 'closed') fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
    if (during === 'other') tap(other.itemId);
    const tempId = (h.writes[0]!.localRequest?.payload as { tempId?: string } | undefined)?.tempId;
    const made = action === 'restore' ? { ...target, version: 3 }
      : testBar({ itemId: local ? `test:${tempId}` : 'test:44a2ef84-772f-4822-b4e3-bc1c930a9c83', sequence: 5, name: 'テスト5' });
    await h.finish(made, [made, other]);
    if (during === 'strip') expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    expect(h.controls().selectedId).toBe(during === 'strip' ? null : during === 'other' ? other.itemId : made.itemId);
    if (during !== 'strip') expect(h.controls().selectedBar).not.toBeNull();
  });
  it('uses the latest record of a bar drawn one change behind', async () => {
    const h = setup([{ ...target, version: 7, isCompleted: true }, { ...other, version: 8 }]);
    act(() => h.controls().complete(target, 'complete'));
    act(() => { h.controls().setMount!(target, true); });
    act(() => h.controls().remove({ ...target, itemId: 'test:gone' }));
    expect(h.writes).toHaveLength(0);
    await act(async () => { await h.controls().create('300', 30, { ...other, version: 1 }); });
    act(() => h.controls().remove({ ...other, version: 1 }));
    expect(h.writes).toHaveLength(2);
    if (local) expect(h.writes.map(write => write.localRequest?.payload)).toEqual([
      expect.objectContaining({ afterItem: expect.objectContaining({ itemId: other.itemId, overrideVersion: 8 }) }), expect.objectContaining({ expectedVersion: 8 })]);
    else expect(h.writes.map(write => write.targets)).toEqual([[expect.objectContaining({ version: 8 })], [expect.objectContaining({ version: 8 })]]);
  });
  it.each(['remove', 'undo'].flatMap(action => [[action, 'other'], [action, 'none']]))('delete by %s: %s while saving', async (action, during) => {
    const h = setup([target, other]);
    act(() => h.controls().select(target, true));
    act(() => {
      if (action === 'remove') h.controls().remove(target);
      else h.controls().undo({ id: 1, scope: 'site', orders: [], testBarUndo: { item: target, action: 'delete' } }, vi.fn());
    });
    if (during === 'other') tap(other.itemId);
    await h.finish({ ...target, version: 2, deletedAt: '2026-11-05' }, [other]);
    expect(h.controls().selectedId).toBe(during === 'other' ? other.itemId : null);
  });
});

describe('切削の入れた分', () => {
  it('counts selected test bars, clears their strip, and copies them after the added normal bar', async () => {
    const resourceCd = '021';
    const original = testBar({ resourceCd, partName: '試作プレート', name: '試作プレート', minutes: 45 });
    const second = testBar({ resourceCd, itemId: 'test:second', itemRevision: 'test:s1', alternateRank: 3 });
    const { f, data } = optimisticBoard([original, second]);
    const [entered, available] = f.items.map((item, index) => ({ ...item, kind: 'piece' as const, fhincd: 'PLATE',
      fseiban: 'LOT', processOrder: '10', entered: index === 0, originalResourceCd: resourceCd, effectiveResourceCd: resourceCd }));
    data.items = [entered!, available!];
    const added = { ...available!, entered: true, alternateRank: 4, itemRevision: 'saved-normal', version: 2 };
    const firstCopy = { ...original, itemId: 'test:copy-1', itemRevision: 'test:c1', version: 1, alternateRank: 5 };
    const secondCopy = { ...second, itemId: 'test:copy-2', itemRevision: 'test:c2', alternateRank: 6 };
    api.create.mockResolvedValueOnce({ sourceRevision: 'r3', testBar: firstCopy, testBars: [original, second, firstCopy] })
      .mockResolvedValueOnce({ sourceRevision: 'r4', testBar: secondCopy, testBars: [original, second, firstCopy, secondCopy] });
    const save = vi.fn(async (_request) => ({ sourceRevision: 'r2', items: [added] }));
    const resources = ['021', '022'];
    function Board() {
      const { controls, queue } = useTestBoard(data);
      const layout = buildPlanningBoardGanttLayout({ ...f.options, items: queue.items.filter(item => item.entered),
        testBars: controls.bars, resources, mode: 'forward' });
      const actions = planningBoardEnteredOrderActions({ only: true, disabled: false, writing: queue.pending,
        tests: controls, savedTests: new Map(), currentItems: () => queue.items, enqueue: queue.enqueue, save,
        seibanOrder: data.seibanOrder, canMoveResource: () => true, hasPendingSeiban: () => false, remember: vi.fn(), notify: vi.fn() });
      return <TestGantt {...ganttProps()} layout={layout} category="cutting" singleResourceCd="021+022" resourceLanes={resources}
        enteredOrder={{ only: true, change: vi.fn(), commit: actions.commit }} testBarControls={controls} />;
    }
    render(<Board />);
    const bar = (id: string) => screen.getAllByTestId(`planning-gantt-bar-${id}`)[0]!;
    fireEvent.click(bar(original.itemId));
    expect(bar(original.itemId)).toHaveAttribute('aria-pressed', 'true');
    expect(bar(original.itemId)).toHaveClass('outline-yellow-300');
    expect(screen.getByText('1件')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'テスト加工' })).toHaveTextContent('試作プレート');
    fireEvent.click(screen.getByRole('button', { name: '選択を外す' }));
    expect(bar(original.itemId)).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('region', { name: 'テスト加工' })).not.toBeInTheDocument();

    fireEvent.click(bar(entered!.itemId));
    fireEvent.click(bar(original.itemId));
    fireEvent.click(bar(second.itemId));
    expect(screen.getByText('3件')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'もう1回' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ items: [expect.objectContaining({ itemId: added.itemId, entered: true, alternateRank: 4 })] }));
    expect(api.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ sourceRevision: 'r2', resourceCd,
      partName: original.partName, minutes: 45, afterItem: { itemId: added.itemId, itemRevision: added.itemRevision, overrideVersion: 2 } }));
    expect(api.create).toHaveBeenNthCalledWith(2, expect.objectContaining({ sourceRevision: 'r3', resourceCd,
      partName: null, minutes: 30, afterItem: { itemId: firstCopy.itemId, itemRevision: firstCopy.itemRevision, overrideVersion: 1 } }));
  });

  it('keeps test bars out of a mixed selection drag while allowing a test bar to move on its own', () => {
    const f = fixture();
    const test = testBar();
    const normal = f.items[0]!;
    const panes = [[{ item: normal, start: 1 }, { item: test, start: 2 }]] as GanttBar[][];
    const { result } = renderHook(() => usePlanningBoardEnteredGantt({
      enteredOrder: { only: true, change: vi.fn(), commit: vi.fn() }, testBarControls: controls()
    }, panes, null, vi.fn()));
    act(() => { result.current.toggle(normal.itemId); result.current.toggle(test.itemId); });
    expect(result.current.selectedIds).toEqual(new Set([normal.itemId, test.itemId]));
    expect(result.current.drag!.idsFor(normal.itemId)).toEqual(new Set([normal.itemId]));
    expect(result.current.drag!.idsFor(test.itemId)).toBeUndefined();
  });

  it('counts a test bar selected after inserting it in the entered selection', () => {
    const f = fixture();
    const test = testBar();
    const panes = [[{ item: f.items[0]!, start: 1 }, { item: test, start: 2 }]] as GanttBar[][];
    const enteredOrder = { only: true, change: vi.fn(), commit: vi.fn() };
    const { result, rerender } = renderHook(({ selectedId }) => usePlanningBoardEnteredGantt({
      enteredOrder, testBarControls: controls({ selectedId, selectedBar: selectedId ? test : null })
    }, panes, null, vi.fn()), { initialProps: { selectedId: null as string | null } });
    rerender({ selectedId: test.itemId });
    expect(result.current.selectedIds).toEqual(new Set([test.itemId]));
    expect(result.current.testSelected).toBe(true);
  });

  it('counts an already selected test bar when switching to the entered-only view', () => {
    const f = fixture();
    const test = testBar();
    const panes = [[{ item: f.items[0]!, start: 1 }, { item: test, start: 2 }]] as GanttBar[][];
    const testBarControls = controls({ selectedId: test.itemId, selectedBar: test });
    const { result, rerender } = renderHook(({ only }) => usePlanningBoardEnteredGantt({
      enteredOrder: { only, change: vi.fn(), commit: vi.fn() }, testBarControls
    }, panes, null, vi.fn()), { initialProps: { only: false } });
    expect(result.current.selectedIds).toEqual(new Set());
    rerender({ only: true });
    expect(result.current.selectedIds).toEqual(new Set([test.itemId]));
  });

  it('counts a selected test bar when the entered-only view mounts', () => {
    const f = fixture();
    const test = testBar();
    const panes = [[{ item: f.items[0]!, start: 1 }, { item: test, start: 2 }]] as GanttBar[][];
    const { result } = renderHook(() => usePlanningBoardEnteredGantt({
      enteredOrder: { only: true, change: vi.fn(), commit: vi.fn() },
      testBarControls: controls({ selectedId: test.itemId, selectedBar: test })
    }, panes, null, vi.fn()));
    expect(result.current.selectedIds).toEqual(new Set([test.itemId]));
  });
});

describe('テスト加工の楽観表示', () => {
  it.each(['create', 'delete', 'complete', 'incomplete'] as const)('shows %s before saving and rolls back on failure', async (action) => {
    let reject!: (error: Error) => void;
    const saving = new Promise<never>((_resolve, fail) => { reject = fail; });
    api.create.mockReturnValue(saving); api.mutate.mockReturnValue(saving);
    const original = testBar({ isCompleted: action === 'incomplete', completedAt: action === 'incomplete' ? '2026-11-05' : null });
    const { data } = optimisticBoard([original]); const onError = vi.fn();
    const { result } = renderHook(() => useTestBoard(data, onError));
    await act(async () => {
      if (action === 'create') expect(await result.current.controls.create('300', 30)).toBe(true);
      else if (action === 'delete') result.current.controls.remove(original);
      else result.current.controls.complete(original, action);
    });
    if (action === 'create') {
      const temporary = result.current.controls.bars.find((bar) => bar.itemId !== original.itemId)!;
      expect(temporary).toMatchObject({ name: 'テスト5', itemId: expect.stringMatching(/^test:pending:/) });
      act(() => { result.current.controls.select(temporary, true); result.current.controls.remove(temporary); result.current.controls.complete(temporary, 'complete'); });
      expect(result.current.controls.selectedId).toBeNull(); expect(api.mutate).not.toHaveBeenCalled();
    } else if (action === 'delete') expect(result.current.controls.bars).toEqual([]);
    else expect(result.current.controls.bars[0]!.isCompleted).toBe(action === 'complete');
    await act(async () => reject(new Error('save failed')));
    expect(result.current.controls.bars).toEqual([original]);
    expect(result.current.controls.nextSequence).toBe(5); expect(onError).toHaveBeenCalledOnce();
  });

  it.each(['unchanged', 'external', 'failed'])('checks a test deletion during the scissors reread (%s)', async mode => {
    const original = testBar(), { data } = optimisticBoard([original]), onError = vi.fn();
    data.laneRevisions = { '300': 'old' };
    const target = { ...data.items[0]!, effectiveResourceCd: '300' };
    let finish!: (value: unknown) => void;
    const refresh = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({});
    const { result } = renderHook(() => useTestBoard(data, onError, refresh));
    const set = { quantityWarning: null, parentItemId: target.itemId, parentIsCompleted: false, sourceRowId: target.sourceRowId,
      pieces: [], previousItemRevisions: { [target.itemId]: target.itemRevision }, pieceSetVersion: 2 };
    await act(async () => { await result.current.queue.runItemWrite(target, async () => set, { refreshLanes: true, pieceSet: value => value }); });
    api.mutate.mockResolvedValue({ testBar: { ...original, deletedAt: '2026-12-29' }, testBars: [], items: [],
      sourceRevision: 'r3', nextTestBarSequence: 5, laneRevisions: { '300': 'saved' } });
    act(() => result.current.controls.remove(original));
    expect(result.current.controls.bars).toEqual([]);
    expect(api.mutate).not.toHaveBeenCalled();
    const row = mode === 'external' ? testBar({ version: 2, itemRevision: 'remote' }) : original;
    await act(async () => finish(mode === 'failed' ? { isError: true } : { isError: false,
      data: { ...data, sourceRevision: 'r2', testBars: [row], laneRevisions: { '300': 'new' } } }));
    if (mode === 'unchanged') {
      expect(api.mutate).toHaveBeenCalledExactlyOnceWith(original.itemId, 'delete',
        expect.objectContaining({ expectedVersion: 1, laneRevisions: { '300': 'new' } }));
      expect(onError).not.toHaveBeenCalled();
    } else {
      expect(api.mutate).not.toHaveBeenCalled();
      expect(result.current.controls.bars).toEqual([row]);
      expect(onError).toHaveBeenCalledOnce();
      expect(refresh).toHaveBeenCalledOnce();
    }
  });

  it.each([false, true])('follows a bar renumbered by an insertion before it (changed elsewhere=%s)', async changed => {
    const { data } = optimisticBoard(), onError = vi.fn(), inserted = testBar({ itemId: 'test:new' });
    data.laneRevisions = { '300': 'old' };
    const target = { ...data.items[0]!, effectiveResourceCd: '300' };
    let finish!: (value: unknown) => void;
    const refresh = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue({});
    const { result } = renderHook(() => useTestBoard(data, onError, refresh));
    const set = { quantityWarning: null, parentItemId: target.itemId, parentIsCompleted: false, sourceRowId: target.sourceRowId,
      pieces: [], previousItemRevisions: { [target.itemId]: target.itemRevision }, pieceSetVersion: 2 };
    await act(async () => { await result.current.queue.runItemWrite(target, async () => set, { refreshLanes: true, pieceSet: value => value }); });
    const moved = testBar({ version: 2, itemRevision: 'renumbered', alternateRank: 2, ...(changed ? { minutes: 90 } : {}) });
    api.create.mockResolvedValue({ testBar: inserted, testBars: [inserted, moved], items: [], sourceRevision: 'r3',
      nextTestBarSequence: 6, laneRevisions: { '300': 'inserted' } });
    api.mutate.mockResolvedValue({ testBar: moved, testBars: [inserted, moved], items: [], sourceRevision: 'r4', nextTestBarSequence: 6 });
    act(() => { void result.current.controls.create('300', 30); });
    act(() => result.current.controls.changeMinutes(testBar(), 45));
    await act(async () => finish({ isError: false, data: { ...data, sourceRevision: 'r2', laneRevisions: { '300': 'new' } } }));
    expect(api.mutate).toHaveBeenCalledExactlyOnceWith(testBar().itemId, 'minutes',
      expect.objectContaining({ expectedVersion: changed ? 1 : 2, laneRevisions: { '300': 'inserted' } }));
    expect(onError).not.toHaveBeenCalled();
  });

  it('inserts after a process bar renumbered by the insertion before it', async () => {
    const { data } = optimisticBoard([]), onError = vi.fn(), inserted = testBar({ itemId: 'test:new' });
    data.laneRevisions = { '300': 'old' };
    const target = data.items[0]!;
    const { result } = renderHook(() => useTestBoard(data, onError));
    api.create.mockResolvedValue({ testBar: inserted, testBars: [inserted], items: [{ ...target, version: target.version + 1, itemRevision: 'renumbered',
      alternateRank: 2 }], sourceRevision: 'r3', nextTestBarSequence: 6, laneRevisions: { '300': 'inserted' } });
    await act(async () => {
      const first = result.current.controls.create('300', 30);
      const second = result.current.controls.create('300', 30, target);
      await Promise.all([first, second]);
    });
    expect(api.create).toHaveBeenCalledTimes(2);
    expect(api.create).toHaveBeenLastCalledWith(expect.objectContaining({ laneRevisions: { '300': 'inserted' },
      afterItem: { itemId: target.itemId, itemRevision: 'renumbered', overrideVersion: target.version + 1 } }));
    expect(onError).not.toHaveBeenCalled();
  });

  it.each([false, true])('sends test minutes once with the lane read by the due scope save (changed elsewhere=%s)', async changed => {
    const { data } = optimisticBoard(), onError = vi.fn();
    data.laneRevisions = { '300': 'old' };
    const { result } = renderHook(() => useTestBoard(data, onError));
    const board = { ...data, sourceRevision: 'r2', laneRevisions: { '300': changed ? 'old' : 'new' },
      ...(changed ? { testBars: [testBar({ version: 2, itemRevision: 'remote', minutes: 60 })] } : {}) };
    let finish!: () => void;
    api.mutate.mockResolvedValue({ testBar: testBar({ minutes: 45 }), testBars: [testBar({ minutes: 45 })],
      items: [], sourceRevision: 'r3', nextTestBarSequence: 5, laneRevisions: { '300': 'saved' } });
    act(() => {
      result.current.queue.enqueue({ label: '納期', itemIds: [], seibans: ['S0'], wholeSeiban: true, apply: d => d,
        save: () => new Promise(resolve => { finish = () => resolve({ items: board.items, laneRevisions: board.laneRevisions, dueBoard: board }); }) });
      result.current.controls.changeMinutes(testBar(), 45);
    });
    expect(api.mutate).not.toHaveBeenCalled();
    await act(async () => finish());
    if (changed) {
      expect(api.mutate).not.toHaveBeenCalled();
      expect(result.current.controls.bars[0]?.minutes).toBe(60);
      expect(onError).toHaveBeenCalledOnce();
      return;
    }
    expect(api.mutate).toHaveBeenCalledExactlyOnceWith(testBar().itemId, 'minutes',
      expect.objectContaining({ minutes: 45, expectedVersion: 1, laneRevisions: { '300': 'new' } }));
    expect(onError).not.toHaveBeenCalled();
  });

  it('差し込みを3回続け、変更前の版が応答になくても直前の保存後の版を送る', async () => {
    const { data } = optimisticBoard([]);
    data.laneRevisions = { '300': 'lane-0' };
    const pending: Array<() => void> = [];
    const saved: GrindingPlanningBoardTestBar[] = [];
    api.create.mockImplementation(({ laneRevisions, partName }) => new Promise((resolve, reject) => {
      if (laneRevisions?.['300'] !== `lane-${saved.length}`) {
        reject({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } });
        return;
      }
      pending.push(() => {
        const test = testBar({ partName, name: partName, itemId: `test:${saved.length + 1}` });
        saved.push(test);
        resolve({ sourceRevision: `board-${saved.length}`, laneRevisions: { '300': `lane-${saved.length}` }, testBar: test, testBars: [...saved] });
      });
    }));
    const onError = vi.fn();
    const refresh = vi.fn(async () => ({ isError: false, data: {
      ...data, sourceRevision: `board-${saved.length}`, laneRevisions: { '300': `lane-${saved.length}` }, testBars: [...saved]
    } }));
    const { result } = renderHook(() => useTestBoard(data, onError, refresh));
    await act(async () => {
      const create = result.current.controls.create;
      expect(await Promise.all(['加工A', '加工B', '加工C'].map(name => create('300', 30, undefined, name)))).toEqual([true, true, true]);
    });
    for (let index = 0; index < 3; index++) await act(async () => pending[index]!());
    expect(api.create.mock.calls.map(([request]) => request.laneRevisions)).toEqual([{ '300': 'lane-0' }, { '300': 'lane-1' }, { '300': 'lane-2' }]);
    expect(refresh).toHaveBeenCalledOnce();
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.controls.bars.map(bar => bar.partName)).toEqual(['加工A', '加工B', '加工C']);
  });

  it('shows the part name optimistically and sends it in the create request', async () => {
    api.create.mockReturnValue(new Promise(() => {}));
    const { data } = optimisticBoard();
    const { result } = renderHook(() => useTestBoard(data));
    await act(async () => { expect(await result.current.controls.create('300', 30, undefined, 'モータブラケット')).toBe(true); });
    expect(result.current.controls.bars.find((bar) => bar.itemId.startsWith('test:pending:')))
      .toMatchObject({ partName: 'モータブラケット', name: 'モータブラケット' });
    await waitFor(() => expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ resourceCd: '300', partName: 'モータブラケット' })));
  });

  it.each(['head', 'normal', 'test', 'band', 'unranked'] as const)('inserts at the server position for %s while saving', async (anchor) => {
    api.create.mockReturnValue(new Promise(() => {}));
    const { data, f } = optimisticBoard();
    if (anchor === 'band') data.items[0] = { ...data.items[0]!, specialDue: { kind: 'today', expiresAt: '2099-01-01' } };
    if (anchor === 'unranked') data.items = data.items.map((item) => ({ ...item, alternateRank: null }));
    const { result } = renderHook(() => useTestBoard(data));
    const after = anchor === 'test' ? data.testBars![0] : anchor === 'head' ? undefined : data.items[0];
    await act(async () => { expect(await result.current.controls.create('300', 30, after)).toBe(true); });
    const temporary = result.current.controls.bars.find((bar) => bar.name === 'テスト5')!;
    const order = planningBoardLaneOrder({ items: result.current.queue.items, testBars: [...result.current.controls.bars], seibanOrder: f.seibans, allocation: 'alternate' })['300'];
    expect(order).toEqual(anchor === 'test' ? [data.items[0]!.itemId, testBar().itemId, temporary.itemId, data.items[1]!.itemId]
      : anchor === 'band' || anchor === 'normal' ? [data.items[0]!.itemId, temporary.itemId, testBar().itemId, data.items[1]!.itemId]
      : anchor === 'unranked' ? [testBar().itemId, data.items[0]!.itemId, temporary.itemId, data.items[1]!.itemId]
      : [temporary.itemId, data.items[0]!.itemId, testBar().itemId, data.items[1]!.itemId]);
  });

  it('closes the insertion dialog before saving and replaces the temporary id when confirmed', async () => {
    let resolve!: (result: unknown) => void;
    api.create.mockReturnValue(new Promise((done) => { resolve = done; }));
    const { data, f } = optimisticBoard([]);
    function Board() {
      const { controls, queue } = useTestBoard(data);
      return <TestGantt {...ganttProps()} layout={buildPlanningBoardGanttLayout({ ...f.options, items: queue.items, testBars: [...controls.bars] })} testBarControls={controls} />;
    }
    render(<Board />);
    fireEvent.click(plus());
    fireEvent.click(slots()[0]!);
    fireEvent.click(screen.getByRole('button', { name: '差し込む' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'テスト加工' })).not.toBeInTheDocument());
    expect(document.querySelector('[data-testid^="planning-gantt-bar-test:pending:"]')).toBeInTheDocument();
    const made = testBar({ sequence: 5, name: 'テスト5' });
    await act(async () => resolve({ sourceRevision: 'r2', testBar: made, testBars: [made], nextTestBarSequence: 6, items: data.items }));
    expect(document.querySelector('[data-testid^="planning-gantt-bar-test:pending:"]')).not.toBeInTheDocument();
    expect(screen.getByTestId(`planning-gantt-bar-${made.itemId}`)).toBeInTheDocument();
  });

  it.each(['onDiscarded', 'rejected'] as const)('removes the temporary display when the offline queue is %s', async (mode) => {
    const { data } = optimisticBoard([]); let write!: PlanningBoardWrite;
    const enqueue = vi.fn((pending: PlanningBoardWrite) => { write = pending; return mode !== 'rejected'; });
    const { result } = renderHook(() => usePlanningBoardTestBars({ data, enqueue, remember: vi.fn(), disabled: false }));
    await act(async () => { expect(await result.current.create('300', 30)).toBe(mode !== 'rejected'); });
    if (mode === 'onDiscarded') { expect(result.current.bars).toHaveLength(1); act(() => write.onDiscarded?.()); }
    expect(result.current.bars).toEqual([]); expect(result.current.nextSequence).toBe(5);
  });
});
