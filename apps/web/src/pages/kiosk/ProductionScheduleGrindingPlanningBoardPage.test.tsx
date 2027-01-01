import v8 from 'node:v8';
import vm from 'node:vm';

import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query';
import { act, fireEvent, render as renderComponent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { api, getResolvedClientKey } from '../../api/client';
import * as machineSignalApi from '../../api/domains/machine-signal';
import * as apiHooks from '../../api/hooks';
import { productionScheduleQueryKeys } from '../../api/queryKeys/productionSchedule';
import * as dialog from '../../components/ui/Dialog';
import * as errorTelemetry from '../../features/kiosk/errorTelemetry';
import * as chipStrips from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardChipStrips';
import * as ganttLayout from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardGanttLayout';
import * as indexedLayout from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardIndexedLayout';
import { changesFixture } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardChangesFixture';
import { setPlanningBoardRefreshPhaseForTest } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardRefreshPhase';
import * as pageView from '../../features/kiosk/grindingPlanningBoard/PlanningBoardPageView';
import * as piecePopover from '../../features/kiosk/grindingPlanningBoard/PlanningBoardPiecePopover';
import * as chipData from '../../features/kiosk/grindingPlanningBoard/planningBoardProcessChipData';
import * as planningBoardSorting from '../../features/kiosk/grindingPlanningBoard/sortGrindingPlanningBoardItems';
import { CATEGORY_STORAGE_KEY } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardCategory';
import * as completionHook from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardCompletion';
import { LARGE_SCREEN_STORAGE_KEY } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardLargeScreen';
import * as pageGanttHook from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageGantt';
import { SCHEDULE_SOURCE_STORAGE_KEY } from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardScheduleSource';
import * as writeQueueHook from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardWriteQueue';

import { ProductionScheduleGrindingPlanningBoardPage } from './ProductionScheduleGrindingPlanningBoardPage';

import type { GrindingPlanningBoardChangesRequest, GrindingPlanningBoardItem, GrindingPlanningBoardRankResponse } from '@raspi-system/shared-types';
import type { ComponentProps, ReactNode } from 'react';

function selectToolbarOption(label: '工程' | '区分', option: string) {
  fireEvent.click(screen.getByRole('button', { name: label, exact: true }));
  fireEvent.click(within(screen.getByRole('group', { name: label })).getByRole('button', { name: option, exact: true }));
}

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;

  constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? 'mouse';
  }
}

vi.mock('../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', async original => ({ ...await original<object>(), supportsBoardPlacements: () => mocks.placements() ?? false }));
vi.mock('../../features/kiosk/errorTelemetry', async (importOriginal) => ({ ...await importOriginal<typeof errorTelemetry>(), reportSessakuPieceError: vi.fn() }));

const mocks = vi.hoisted(() => ({
  placements: vi.fn(),
  completion: vi.fn(),
  pieceCompletion: vi.fn(), pieceSplit: vi.fn(), pieceMerge: vi.fn(), opSplit: vi.fn(), opMerge: vi.fn(), opClear: vi.fn(), opConfigure: vi.fn(),
  arrival: vi.fn(),
  capacity: vi.fn(),
  createTestBar: vi.fn(),
  snapshot: vi.fn(),
  load: vi.fn(),
  processChips: vi.fn(),
  minutes: vi.fn(),
  refetch: vi.fn(),
  overrides: vi.fn(),
  pins: vi.fn(),
  candidates: vi.fn(),
  dueDetail: vi.fn(),
  dueScope: vi.fn(),
  rank: vi.fn(),
  resourceOrder: vi.fn(),
  resourceOrderBulk: vi.fn(),
  resourceMove: vi.fn(),
  checks: vi.fn(),
  order: vi.fn()
}));

const ganttRowRenders = vi.hoisted(() => ({ forward: [] as string[], backward: [] as string[] }));
vi.mock('../../features/kiosk/grindingPlanningBoard/gantt/PlanningBoardForwardGanttRow', async importOriginal => {
  const actual = await importOriginal<typeof import('../../features/kiosk/grindingPlanningBoard/gantt/PlanningBoardForwardGanttRow')>();
  const { memo } = await import('react');
  type Props = ComponentProps<typeof actual.PlanningBoardForwardGanttRow>;
  // 行の本体の中で数える(Context による描き直しも入る)。memo の比較は本物を使う。
  const row = actual.PlanningBoardForwardGanttRow as unknown as { type: (props: Props) => ReactNode; compare: ((a: Props, b: Props) => boolean) | null };
  return { ...actual, PlanningBoardForwardGanttRow: memo(function CountedForwardRow(props: Props) {
    ganttRowRenders.forward.push(props.row.key);
    return row.type(props);
  }, row.compare ?? undefined) };
});
vi.mock('../../features/kiosk/grindingPlanningBoard/gantt/PlanningBoardGanttRow', async importOriginal => {
  const actual = await importOriginal<typeof import('../../features/kiosk/grindingPlanningBoard/gantt/PlanningBoardGanttRow')>();
  const { memo } = await import('react');
  type Props = ComponentProps<typeof actual.PlanningBoardGanttRow>;
  // 行の本体の中で数える(Context による描き直しも入る)。memo の比較は本物を使う。
  const row = actual.PlanningBoardGanttRow as unknown as { type: (props: Props) => ReactNode; compare: ((a: Props, b: Props) => boolean) | null };
  return { ...actual, PlanningBoardGanttRow: memo(function CountedBackwardRow(props: Props) {
    ganttRowRenders.backward.push(props.row.key);
    return row.type(props);
  }, row.compare ?? undefined) };
});

// Keep the counter on the mounted component, including its own context/store renders.
vi.mock('../../features/kiosk/grindingPlanningBoard/PlanningBoardPiecePopover', async (importOriginal) => {
  const actual = await importOriginal<typeof piecePopover>();
  return { ...actual, PlanningBoardPiecePopover: vi.fn((props: Parameters<typeof actual.PlanningBoardPiecePopover>[0]) => actual.PlanningBoardPiecePopover(props)) };
});

vi.mock('../../api/domains/production-schedule/grinding-planning-board', async (importOriginal) => ({
  ...await importOriginal<object>(), getKioskGrindingPlanningBoardSnapshot: vi.fn().mockResolvedValue({ items: [] }), createKioskGrindingPlanningBoardTestBar: (args: unknown) => mocks.createTestBar(args), configureKioskSessakuPieceOps: (args: unknown) => mocks.opConfigure(args), clearKioskSessakuPieceOps: (args: unknown) => mocks.opClear(args)
}));

vi.mock('../../api/hooks/production-schedule/d-schedule-minutes', () => ({ useKioskDScheduleMinutes: () => mocks.minutes() }));

vi.mock('../../api/hooks/self-inspection-nonconformities', () => ({ useMachineShopNonconformities: () => ({ data: undefined }) }));

vi.mock('../../api/hooks', () => ({
  useKioskSessakuPieceMutations: vi.fn(() => ({
    opSplit: useMutation({ mutationFn: (args: unknown) => mocks.opSplit(args) }),
    opMerge: useMutation({ mutationFn: (args: unknown) => mocks.opMerge(args) }),
    completion: useMutation({ mutationFn: (args: unknown) => mocks.pieceCompletion(args) }),
    split: useMutation({ mutationFn: (args: unknown) => mocks.pieceSplit(args) }),
    merge: useMutation({ mutationFn: (args: unknown) => mocks.pieceMerge(args) })
  })),
  useUpdateKioskGrindingPlanningBoardFirstProcessArrival: () => useMutation({ mutationFn: async (args: { itemId: string; state: string | null }) => ({ itemId: args.itemId, firstProcessState: args.state }) }),
  useUpdateKioskGrindingPlanningBoardArrival: () => useMutation({ mutationFn: (args: unknown) => mocks.arrival(args) }),
  useKioskGrindingPlanningBoardProcessChips: (...args: unknown[]) => mocks.processChips(...args),
  useSetKioskProductionScheduleRowCompletion: () => useMutation({ mutationFn: (args: { rowId: string; intent: 'complete' | 'incomplete' }) => mocks.completion(args) }),
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: { ownSourceResourceCds: ['305'], values: [] } }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: (enabled: boolean) => mocks.capacity(enabled),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskProductionScheduleResources: () => ({
    data: {
      resourceNameMap: {
        '305': ['研削機Ａ']
      }
    }
  }),
  useKioskGrindingPlanningBoardProgressive: (...args: unknown[]) => {
    const result = mocks.snapshot(...args);
    const params = args[0] as { category?: string; view?: string } | undefined;
    return {
      ...result,
      data: result.data && (params?.category == null || params.category === result.data.category) && (params?.view == null || params.view === result.data.view)
        ? result.data
        : result.data ? { ...result.data, category: result.isPlaceholderData ? result.data.category : params?.category ?? result.data.category, view: params?.view ?? result.data.view } : result.data,
      hasStableData: result.hasStableData ?? true,
      scopeReady: result.scopeReady ?? true,
      isComplete: result.isComplete ?? true,
      isAppending: result.isAppending ?? false,
      appendError: result.appendError ?? null
    };
  },
  useKioskGrindingPlanningBoardDueDetail: (...args: unknown[]) => mocks.dueDetail(...args),
  useKioskGrindingPlanningBoardLoad: (...args: unknown[]) => mocks.load(...args),
  useKioskGrindingPlanningBoardSeibanCandidates: (...args: unknown[]) => {
    const result = mocks.candidates(...args);
    return result ?? {
      data: {
        today: '2026-09-11',
        rangeStart: '2026-08-11',
        rangeEnd: '2026-10-11',
        completionFilter: 'incomplete',
        candidates: []
      },
      isLoading: false,
      isFetching: false,
      isError: false
    };
  },
  useUpdateKioskGrindingPlanningBoardPins: () => ({ mutateAsync: mocks.pins, isPending: false }),
  useUpdateKioskGrindingPlanningBoardOverrides: vi.fn(() => ({ mutateAsync: mocks.overrides, isPending: false })),
  useUpdateKioskGrindingPlanningBoardDueScope: () => ({ mutateAsync: mocks.dueScope, isPending: false }),
  useUpdateKioskGrindingPlanningBoardRank: () => ({ mutateAsync: mocks.rank, isPending: false }),
  useUpdateKioskGrindingPlanningBoardResourceMove: vi.fn(() => ({ mutateAsync: mocks.resourceMove, isPending: false })),
  useUpdateKioskGrindingPlanningBoardResourceOrderBulk: () => ({ mutateAsync: mocks.resourceOrderBulk, isPending: false }),
  useUpdateKioskGrindingPlanningBoardResourceOrder: () => ({ mutateAsync: mocks.resourceOrder, isPending: false }),
  useUpdateKioskGrindingPlanningBoardSeibanChecks: () => ({ mutateAsync: mocks.checks, isPending: false }),
  useUpdateKioskGrindingPlanningBoardSeibanOrder: () => ({ mutateAsync: mocks.order, isPending: false })
}));

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return renderComponent(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
}

function fixture() {
  const item = (id: string, fseiban: string, processOrder: string, completed = false) => ({
    itemId: id,
    kind: 'row' as const,
    itemRevision: `revision-${id}`,
    version: 2,
    sourceRowId: `source-${id}`,
    fseiban,
    fhincd: `PART-${id}`,
    fhinmei: `部品${id}`,
    machineName: fseiban === '26-1041' ? '自動組立機 ＡＸ－２００' : '搬送装置 ＣＶ－８０',
    productNo: `PRODUCT-${id}`,
    processOrder,
    originalResourceCd: '305',
    effectiveResourceCd: null,
    originalDueDate: '2026-09-12',
    effectiveDueDate: null,
    originalRank: null,
    alternateRank: null as number | null,
    orderPinned: false,
    specialDue: null as null | { kind: 'today'; expiresAt: string },
    plannedQuantity: 5,
    requiredMinutes: 20,
    lslhSurface: false, requiredMinutesKnown: true,
    isCompleted: completed,
    arrived: true,
    progress: { completed: completed ? 1 : 0, total: 1, quantityKnown: false }
  });
  return {
    siteKey: 'site-1',
    category: 'grinding' as const,
    view: 'seiban' as const,
    sourceRevision: 'board-1',
    boardVersion: 4,
    registeredFseibans: ['26-1041', '26-1042'],
    seibanOrder: ['26-1041', '26-1042'],
    resources: ['305', '584'],
    resourceCategories: { '305': 'grinding', '584': 'grinding' } as Record<string, 'grinding' | 'cutting'>,
    items: [item('a', '26-1041', '10'), item('b', '26-1041', '20'), item('c', '26-1042', '10'), item('d', '26-1042', '20')],
    load: [
      { resourceCd: '305', originalItemCount: 4, alternateItemCount: 4, originalRequiredMinutes: 80, alternateRequiredMinutes: 80, unfinishedItemCount: 4, requiredMinutes: 80, unknownItemCount: 0, originalUnknownItemCount: 0, alternateUnknownItemCount: 0 }
    ],
    unknownRequiredMinutesCount: 0,
    seibanProgress: { '26-1041': { completed: 3, total: 20 }, '26-1042': { completed: 1, total: 20 } },
    snapshotId: 'snapshot-1',
    nextCursor: null
  };
}

function openListView() {
  fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
}

// The board opens in Gantt on 資源CD; most cases here exercise the 製番 list view.
function renderSeibanBoard() {
  const result = render(<ProductionScheduleGrindingPlanningBoardPage />);
  openListView();
  const seiban = screen.queryByRole('button', { name: '製番', exact: true });
  if (seiban) fireEvent.click(seiban);
  return result;
}

function selectAllBoardItems() {
  fireEvent.click(screen.getByLabelText('製番26-1041を全選択'));
  fireEvent.click(screen.getByLabelText('製番26-1042を全選択'));
}

function chooseResourceRank(fseiban: string, rank: number | null) {
  const rankButton = screen.getByRole('button', { name: `${fseiban}の個別指定` });
  fireEvent.click(rankButton);
  const picker = screen.getByRole('dialog', { name: '順位を選択' });
  fireEvent.click(within(picker).getByRole('button', { name: rank == null ? '-' : String(rank), exact: true }));
  return screen.getByRole('button', { name: `${fseiban}の個別指定` });
}

/** Starts a due-date save of one seiban and leaves it waiting for the returned finish(). */
async function startDueSave(fseiban: string, rowIds: string[] = []) {
  const parts = rowIds.map(rowId => ({ fhincd: rowId, fhinmei: rowId, processingType: null, processes: [{ rowId, resourceCd: '305', isCompleted: false }] }));
  const detail = { fseiban, machineName: null, dueDate: '2026-09-15', processingTypeDueDates: [], parts };
  mocks.dueDetail.mockReturnValue({ data: { original: detail, alternate: detail,
    sourceGenerationToken: 'source-due-1', scopeRevision: 'scope-due-1' }, refetch: vi.fn() });
  let finish!: (value: unknown) => void;
  mocks.dueScope.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
  const drawer = screen.getByRole('dialog', { name: '製番登録' });
  fireEvent.click(within(drawer).getByRole('button', { name: `製番${fseiban}の納期詳細を開く` }));
  fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
  fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));
  await waitFor(() => expect(mocks.dueScope).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
  fireEvent.click(within(drawer).getByRole('button', { name: '製番登録ペインを閉じる' }));
  return (value: unknown) => act(async () => finish(value));
}

/** The board before and after the due save of one seiban. */
function dueBoards(data: ReturnType<typeof fixture> & { laneRevisions: Record<string, string> }, fseiban: string, external?: string) {
  const saved = data.items.filter(row => row.fseiban === fseiban).map(row => ({ ...row, previousItemRevision: row.itemRevision,
    previousOverrideVersion: row.version, itemRevision: `due-${row.itemId}`, version: 3, overrideVersion: 3, effectiveDueDate: '2026-09-11', alternateRank: null }));
  const lanes = new Set(saved.map(row => row.originalResourceCd));
  const fresh = { ...data, sourceRevision: 'board-2',
    laneRevisions: Object.fromEntries(Object.entries(data.laneRevisions).map(([lane, hash]) => [lane, lanes.has(lane) ? `${hash}-new` : hash])),
    items: data.items.map(row => row.itemId === external ? { ...row, itemRevision: 'external', version: 4 } : saved.find(next => next.itemId === row.itemId) ?? row) };
  mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
  mocks.refetch.mockResolvedValue({ data: fresh, isError: false });
  return { fresh, reply: { scopeRevision: 'scope-due-2', items: saved } };
}

function scanOrder(raw: string) {
  act(() => {
    for (const key of raw) fireEvent.keyDown(document.activeElement ?? document.body, { key });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Enter' });
  });
}

describe('ProductionScheduleGrindingPlanningBoardPage', () => {
  const splitBoard = () => {
    const data = fixture();
    data.resourceCategories['305'] = 'cutting';
    const parent = data.items[0]!;
    const pieces: GrindingPlanningBoardItem[] = [2, 3].map((quantity, index) => ({ ...parent,
      itemId: `piece:${index}`, kind: 'piece', parentItemId: parent.itemId, pieceId: `id-${index}`,
      pieceSetVersion: 4, plannedQuantity: quantity, quantity, parentPlannedQuantity: 5, requiredMinutes: quantity * 20 }));
    return { ...data, pieceCapabilities: { createEnabled: true, includePieces: true }, items: pieces };
  };
  describe('piece interactions', () => {
    beforeEach(() => {
      vi.spyOn(machineSignalApi, 'getMachineSignalResourceUptime').mockResolvedValue({ endDate: null, days: 30, resources: [] });
    });
    it('does not request chips again when parts only leave, then tracks new and replaced parts', async () => {
      const { useKioskGrindingPlanningBoardProcessChips } = await import('../../api/hooks/production-schedule/grinding-planning-board');
      mocks.processChips.mockImplementation(useKioskGrindingPlanningBoardProcessChips);
      const post = vi.spyOn(api, 'post').mockResolvedValue({ status: 200, data: { chipsByPartKey: {} } });
      const requests = () => post.mock.calls.filter(([url]) => url.endsWith('/process-chips'));
      const parts = () => mocks.processChips.mock.calls.at(-1)![0];
      const split = splitBoard();
      const first = split.items[0]!, second = split.items[1]!, other = fixture().items[1]!;
      const a = { fseiban: '26-1041', productNo: 'PRODUCT-a', fhincd: 'PART-a' };
      const b = { fseiban: '26-1041', productNo: 'PRODUCT-b', fhincd: 'PART-b' };
      let board = { ...split, items: [other, first, second] };
      mocks.snapshot.mockImplementation(() => ({ data: board, isLoading: false, isError: false, refetch: mocks.refetch }));
      const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
      const update = async (items: GrindingPlanningBoardItem[]) => {
        board = { ...board, items };
        await act(async () => { page.rerender(<ProductionScheduleGrindingPlanningBoardPage />); });
      };
      await waitFor(() => expect(requests()).toHaveLength(1));
      const initial = parts();
      expect(initial).toEqual([a, b]);
      await update([second, first, other]);
      expect(parts()).toBe(initial);
      await update([{ ...second, fseiban: ' 26-1041', productNo: ' PRODUCT-a', fhincd: ' PART-a' }, other]);
      expect(parts()).toBe(initial);
      expect(requests()).toHaveLength(1);
      await update([other]);
      expect(parts()).toBe(initial);
      expect(requests()).toHaveLength(1);
      await update([other, first]);
      expect(parts()).toBe(initial);
      await update([{ ...other, fhincd: 'PART-new' }, first]);
      expect(parts()).toEqual([a, { ...b, fhincd: 'PART-new' }]);
    });

    it.each(['success', 'failure', 'conflict'] as const)('keeps configure target scoped and closes on save with the existing conflict notice (%s)', async (outcome) => {
      let data = splitBoard();
      const head = { ...data.items[0]!, itemId: 'piece:id-0', plannedQuantity: 1, quantity: 1,
        effectiveResourceCd: '305', unitRequiredMinutes: 30, setupMinutes: 0 };
      data = { ...data, items: [head] };
      mocks.capacity.mockReturnValue({ data: { dailyHoursByResource: {}, runsThroughBreaksResources: [], unitSplitEnabledByResource: { '305': true } }, isLoading: false });
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      let save!: (value: unknown) => void; let fail!: (error: unknown) => void; let refresh!: (value: unknown) => void;
      mocks.opConfigure.mockReturnValue(new Promise((resolve, reject) => { save = resolve; fail = reject; }));
      mocks.refetch.mockImplementation(() => new Promise(resolve => { refresh = resolve; }));
      const actions = vi.spyOn(piecePopover, 'usePlanningBoardPieceActions');
      const gantt = vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt');
      render(<ProductionScheduleGrindingPlanningBoardPage />);
      fireEvent.click(screen.getByRole('button', { name: '1台', exact: true }));
      fireEvent.click(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '305 研削機Ａ' }));
      const bar = screen.getAllByTestId('planning-gantt-bar-piece:id-0')[0]!;
      fireEvent.pointerDown(bar, { clientX: 100, clientY: 20, button: 0 });
      fireEvent.pointerUp(bar, { clientX: 107, clientY: 20 });
      fireEvent.click(bar);
      fireEvent.click(screen.getAllByRole('button', { name: /の数量/ })[0]!);
      const submit = await screen.findByRole('button', { name: '2工程にする' });
      await waitFor(() => expect(submit).toBeEnabled());
      const oldBars = gantt.mock.lastCall![0].ganttItems;
      fireEvent.click(submit);
      await waitFor(() => expect(mocks.opConfigure).toHaveBeenCalledTimes(1));
      const expectLocked = () => {
        expect(submit).toBeDisabled();
        expect(actions.mock.lastCall![0].pendingItemIds?.has(head.itemId)).toBe(true);
        expect(gantt.mock.lastCall![0].writeBlocked).toBe(false);
        expect(gantt.mock.lastCall![0].ganttItems).toEqual(oldBars);
      };
      expectLocked(); expect(mocks.refetch).not.toHaveBeenCalled();
      if (outcome !== 'success') {
        await act(async () => { fail(outcome === 'conflict' ? {
          isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } }
        } : new Error('save failed')); });
        if (outcome === 'conflict') {
          expect(screen.getByText('ほかの変更と重なったため保存しませんでした')).toBeInTheDocument();
          expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
          expect(mocks.refetch).toHaveBeenCalledTimes(1);
          // The conflict's refresh keeps the piece controls locked until it settles.
          await act(async () => { refresh({ data, isError: false }); });
        } else {
          expect(await screen.findByRole('alert')).toHaveTextContent('保存できませんでした。時間をおいて再試行してください。');
          expect(submit).toBeEnabled();
        }
        expect(gantt.mock.lastCall![0].ganttItems).toEqual(oldBars);
        expect(gantt.mock.lastCall![0].writeBlocked).toBe(false);
        return;
      }
      // Even exact returned parent bars cannot describe reranks/definition changes elsewhere.
      const saved = [{ ...head, pieceSetVersion: 5 }, { ...head, pieceSetVersion: 5, itemId: 'pieceops:id-0:2', opRange: { fromOpNo: 2, toOpNo: 2 } }];
      await act(async () => { save({ parentItemId: head.parentItemId, pieces: saved, pieceSetVersion: 5 }); });
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledExactlyOnceWith({ loadAlreadyInvalidated: true }));
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(gantt.mock.lastCall![0].ganttItems).toEqual(saved);
      expect(gantt.mock.lastCall![0].writeBlocked).toBe(false);
      data = { ...data, snapshotId: 'configured', items: saved };
      await act(async () => { refresh({ data, isError: false }); });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument());
      expect(gantt.mock.lastCall![0].ganttItems).toEqual(saved);
      expect(gantt.mock.lastCall![0].writeBlocked).toBe(false);
      expect(actions.mock.lastCall![0].blocked).toBe(false);
      expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.anything(), { enabled: true, refetchIntervalMs: undefined });
    });
    it('saves operation split with the current bar revision and selects the resulting interval', async () => {
      let data = splitBoard(); const head = { ...data.items[0]!, itemId: 'piece:id-0', plannedQuantity: 1, quantity: 1,
        unitRequiredMinutes: 60, ops: [{ opNo: 10, minutes: 10 }, { opNo: 20, minutes: 20 }, { opNo: 30, minutes: 30 }] };
      const suffix = { ...head, itemId: 'pieceops:id-0:20', opRange: { fromOpNo: 20, toOpNo: 30 }, ops: head.ops.slice(1), unitRequiredMinutes: 50 };
      const leading = { ...head, opRange: { fromOpNo: 10, toOpNo: 19 }, ops: head.ops.slice(0, 1), unitRequiredMinutes: 10 };
      data = { ...data, items: [head] };
      const saved = [leading, suffix].map(item => ({ ...item, pieceSetVersion: 5, itemRevision: 'saved-op' }));
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.opSplit.mockResolvedValue({ pieces: saved, affectedItemIds: [head.itemId], pieceSetVersion: 5 });
      mocks.opClear.mockResolvedValue({ pieces: [head], affectedItemIds: saved.map(item => item.itemId), pieceSetVersion: 6 });
      mocks.refetch.mockImplementation(async () => { data = { ...data, snapshotId: 'op-saved', items: saved }; return { data, isError: false }; });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${head.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: '工程20の前で分ける' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      await waitFor(() => expect(mocks.opSplit).toHaveBeenCalledWith({ laneCategory: 'grinding', itemId: head.itemId, expectedPieceSetVersion: 4, itemRevision: head.itemRevision, fromOpNo: 20 }));
      await waitFor(() => expect(within(screen.getByTestId(`planning-board-item-${suffix.itemId}`)).getByRole('checkbox')).toBeChecked());
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${suffix.itemId}`)).getByRole('button', { name: /の数量/ }));
      const merge = screen.getByRole('button', { name: 'まとめる' });
      await waitFor(() => expect(merge).toBeEnabled()); fireEvent.click(merge);
      await waitFor(() => expect(mocks.opClear).toHaveBeenCalledWith(expect.objectContaining({
        itemId: suffix.itemId, itemRevision: 'saved-op', expectedPieceSetVersion: 5, scope: 'piece'
      })));
      expect(mocks.opMerge).not.toHaveBeenCalled();
    });
    it.each(['piece', 'set'] as const)('clears every operation split of the %s from the dialog', async scope => {
      const data = splitBoard(); const head = { ...data.items[0]!, itemId: 'piece:id-0', plannedQuantity: 1, quantity: 1,
        unitRequiredMinutes: 60, ops: [{ opNo: 10, minutes: 10 }, { opNo: 20, minutes: 20 }] };
      const leading = { ...head, opRange: { fromOpNo: 10, toOpNo: 19 }, ops: head.ops.slice(0, 1), unitRequiredMinutes: 10 };
      const suffix = { ...head, itemId: 'pieceops:id-0:20', opRange: { fromOpNo: 20, toOpNo: 20 }, ops: head.ops.slice(1), unitRequiredMinutes: 50 };
      data.items = [leading, suffix];
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.opClear.mockResolvedValue({ pieces: [head], affectedItemIds: [leading.itemId, suffix.itemId], pieceSetVersion: 5 });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${suffix.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: scope === 'piece' ? 'まとめる' : '全部まとめる' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      await waitFor(() => expect(mocks.opClear).toHaveBeenCalledWith(expect.objectContaining({
        itemId: suffix.itemId, itemRevision: suffix.itemRevision, expectedPieceSetVersion: 4, scope
      })));
      expect(mocks.opMerge).not.toHaveBeenCalled();
    });
    it('displays the returned intervals while the existing board refresh is pending', async () => {
      const data = splitBoard(); const head = { ...data.items[0]!, itemId: 'piece:id-0', quantity: 1, plannedQuantity: 1,
        unitRequiredMinutes: 30, ops: [{ opNo: 10, minutes: 10 }, { opNo: 20, minutes: 20 }] };
      data.items = [head];
      const saved = [{ ...head, opRange: { fromOpNo: 10, toOpNo: 19 }, ops: head.ops.slice(0, 1), unitRequiredMinutes: 10, itemRevision: 'saved-head' },
        { ...head, itemId: 'pieceops:id-0:20', opRange: { fromOpNo: 20, toOpNo: 20 }, ops: head.ops.slice(1), unitRequiredMinutes: 20, itemRevision: 'saved-suffix' }];
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.opSplit.mockResolvedValue({ parentItemId: head.parentItemId, pieces: saved, affectedItemIds: [head.itemId], pieceSetVersion: 5 });
      let refresh!: (value: unknown) => void;
      mocks.refetch.mockImplementation(() => new Promise(resolve => { refresh = resolve; }));
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${head.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: '工程20の前で分ける' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      await waitFor(() => expect(screen.getByTestId('planning-board-item-pieceops:id-0:20')).toBeInTheDocument());
      expect(within(screen.getByTestId('planning-board-item-pieceops:id-0:20')).getByRole('checkbox')).toBeChecked();
      await act(async () => { refresh({ data, isError: true }); });
    });
    it('closes the operation split dialog and refreshes after a conflict', async () => {
      const data = splitBoard(); const entry = { ...data.items[0]!, itemId: 'piece:id-0',
        plannedQuantity: 1, quantity: 1, unitRequiredMinutes: 50, opRange: { fromOpNo: 20, toOpNo: 30 },
        ops: [{ opNo: 20, minutes: 20 }, { opNo: 30, minutes: 30 }] };
      data.items = [entry];
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.opSplit.mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } } });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${entry.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: '工程30の前で分ける' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      expect(await screen.findByText('ほかの変更と重なったため保存しませんでした')).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
    });
    it('closes the operation merge dialog and shows the conflict notice', async () => {
      const data = splitBoard(); const entry = { ...data.items[0]!, itemId: 'pieceops:id-0:20',
        plannedQuantity: 1, quantity: 1, unitRequiredMinutes: 50, opRange: { fromOpNo: 20, toOpNo: 30 },
        ops: [{ opNo: 20, minutes: 20 }, { opNo: 30, minutes: 30 }] };
      data.items = [entry];
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.opClear.mockRejectedValue(Object.assign(new Error('Request failed with status code 409'), { isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_SESSAKU_PIECES' } } }));
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${entry.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: 'まとめる' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      expect(await screen.findByText('ほかの変更と重なったため保存しませんでした')).toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
    });
    it.each([false, true])('clears affected later selections returned by split and preserves other parts (piece=%s)', async (asPiece) => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      const root = data.items[0]!;
      const later: GrindingPlanningBoardItem = { ...root, itemId: asPiece ? 'piece:later' : 'later-parent', sourceRowId: 'later-source',
        kind: asPiece ? 'piece' : 'row', parentItemId: asPiece ? 'later-parent' : undefined, pieceId: asPiece ? 'later-id' : undefined,
        sourcePieceId: asPiece ? 'cut-id' : undefined, plannedQuantity: 2, parentPlannedQuantity: asPiece ? 5 : undefined };
      const other = data.items[2]!; data.items = [root, later, other];
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceSplit.mockResolvedValue({ pieces: [], affectedItemIds: [root.itemId, 'later-parent', later.itemId] });
      renderSeibanBoard();
      for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${root.itemId}`)).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(mocks.pieceSplit).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(within(screen.getByTestId(`planning-board-item-${later.itemId}`)).getByRole('checkbox')).not.toBeChecked());
      expect(within(screen.getByTestId(`planning-board-item-${root.itemId}`)).getByRole('checkbox')).not.toBeChecked();
      expect(within(screen.getByTestId(`planning-board-item-${other.itemId}`)).getByRole('checkbox')).toBeChecked();
    });
    it.each(['split', 'merge'])('keeps unrelated selection interactive during %s', async (operation) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      if (operation === 'merge') data.items.push(fixture().items[2]!);
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      mutation.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      renderSeibanBoard();
      const affected = operation === 'split' ? [data.items[0]!] : data.items.filter((item) => item.kind === 'piece');
      for (const item of affected) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${affected[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' }));
      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
      const unrelated = within(screen.getByTestId('planning-board-item-c')).getByRole('checkbox');
      expect(unrelated).toBeEnabled();
      const completion = within(screen.getByTestId('planning-board-item-c')).getByRole('button', { name: '完了にする' });
      fireEvent.click(unrelated);
      expect(unrelated).toBeChecked();
      fireEvent.click(completion); expect(mocks.completion).not.toHaveBeenCalled();
      expect(screen.queryByText('一覧を読み込み中…')).not.toBeInTheDocument();
      await act(async () => { finish({ pieces: [] }); });
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument());
      await waitFor(() => expect(mocks.completion).toHaveBeenCalledExactlyOnceWith({ laneCategory: 'grinding', rowId: data.items.find((item) => item.itemId === 'c')!.sourceRowId, intent: 'complete' }));
      for (const item of affected) expect(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox')).not.toBeChecked();
    });

    it('keeps scanned seiban focus when Escape closes a quantity dialog', () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting'; data.items[0]!.productNo = '1234567890';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
      scanOrder('1234567890');
      const row = screen.getByTestId('planning-board-item-a');
      expect(row).toHaveClass('ring-white');
      fireEvent.click(within(row).getByRole('button', { name: /の数量/ }));
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(row).toHaveClass('ring-white');
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(row).not.toHaveClass('ring-white');
    });

    it.each(['editor', 'drawer'])('clears scanned seiban focus on Escape in the %s with zero pieces', (mode) => {
      const data = fixture(); data.items[0]!.productNo = '1234567890';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
      scanOrder('1234567890');
      const row = screen.getByTestId('planning-board-item-a');
      expect(row).toHaveClass('ring-white');
      if (mode === 'editor') fireEvent.click(within(row).getByRole('button', { name: '部品aの個別指定' }));
      else fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      fireEvent.keyDown(document, { key: 'Escape' });
      if (mode === 'editor') expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      else expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(row).not.toHaveClass('ring-white');
    });
    it.each(['split', 'merge'])('finishes %s in the page even when an in-flight GET removes the trigger first', async (operation) => {
      let data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      const oldItems = data.items;
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      let finish!: (value: unknown) => void;
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      mutation.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const page = renderSeibanBoard();
      const affected = operation === 'split' ? [oldItems[0]!] : oldItems;
      for (const item of affected) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      const trigger = within(screen.getByTestId(`planning-board-item-${affected[0]!.itemId}`)).getByRole('button', { name: /の数量/ });
      trigger.focus(); fireEvent.click(trigger);
      const action = screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
      expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.anything(), { enabled: true, refetchIntervalMs: undefined });
      const replacements = operation === 'split' ? splitBoard().items : [fixture().items[0]!];
      data = { ...data, snapshotId: 'poll-before-save', items: replacements };
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(trigger).not.toBeInTheDocument();
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      await act(async () => { finish({ pieces: operation === 'split' ? replacements : [] }); });
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledExactlyOnceWith({ loadAlreadyInvalidated: true }));
      await waitFor(() => expect(within(screen.getByTestId(`planning-board-item-${replacements[0]!.itemId}`)).getByRole('button', { name: /の数量/ })).toHaveFocus());
      expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.anything(), { enabled: true, refetchIntervalMs: undefined });
      data = { ...data, snapshotId: 'old-rows-visible', items: oldItems };
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      for (const item of affected) expect(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox')).not.toBeChecked();
    });
    it.each([['split', 409], ['merge', 409], ['split', 400]] as const)('shows a %s conflict (%s) immediately and closes the stale dialog during a stalled recovery GET', async (operation, status) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      const report = vi.spyOn(errorTelemetry, 'reportSessakuPieceError');
      mutation.mockRejectedValue({ isAxiosError: true, response: { status, data: { errorCode: 'PIECE_QUANTITY_CONFLICT', requestId: 'server-request' } } });
      mocks.refetch.mockReturnValue(new Promise(() => {}));
      renderSeibanBoard();
      if (operation === 'merge') for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${data.items[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      expect(await screen.findByText('ほかの変更と重なったため保存しませんでした')).toBeInTheDocument();
      expect(report).toHaveBeenCalledWith(operation, data.items[0], expect.anything());
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
    });
    it('shows the server reason and keeps the dialog when the split exceeds the piece limit', async () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceSplit.mockRejectedValue({ isAxiosError: true, response: { status: 400, data: { errorCode: 'PIECE_LIMIT_EXCEEDED', message: '片は50までです' } } });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: '2つに分ける' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      expect(await within(screen.getByRole('dialog', { name: '数量' })).findByText('片は50までです')).toBeInTheDocument();
      expect(screen.queryByText('ほかの変更と重なったため保存しませんでした')).not.toBeInTheDocument();
    });
    it.each(['split', 'merge', 'merge all'])('projects the saved %s while the refresh is stalled', async (operation) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      if (operation === 'merge') data.items.push({ ...data.items[0]!, itemId: 'piece:retained', pieceId: 'retained' });
      const other = { ...splitBoard().items[0]!, fseiban: '26-1042', itemId: 'piece:other', parentItemId: 'other', pieceId: 'other' };
      data.items.push(other);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const pieces = operation === 'split' ? splitBoard().items : operation === 'merge'
        ? [{ ...data.items[0]!, itemId: 'piece:merged', pieceId: 'merged', plannedQuantity: 5 }, data.items[2]!] : [];
      const version = 5;
      (operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge).mockResolvedValue({ parentItemId: 'a', pieces, pieceSetVersion: version });
      let finish!: (value: unknown) => void;
      mocks.refetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      mocks.pieceCompletion.mockResolvedValue({ pieces: [{ ...other, isCompleted: true, completionSource: 'manual', pieceSetVersion: 5 }] });
      renderSeibanBoard();
      if (operation !== 'split') for (const item of data.items.slice(0, 2)) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${data.items[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' });
      await waitFor(() => expect(action).toBeEnabled()); fireEvent.click(action);
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
      if (operation === 'split') expect(screen.getByTestId('planning-board-item-piece:0')).toBeInTheDocument();
      else if (operation === 'merge') {
        expect(screen.queryByTestId('planning-board-item-piece:0')).not.toBeInTheDocument();
        expect(screen.getByTestId('planning-board-item-piece:merged')).toBeVisible();
      } else {
        expect(screen.getByTestId('planning-board-item-piece:0')).toBeVisible();
      }
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:other')).getByRole('button', { name: '完了にする' }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pieceId: 'other', intent: 'complete' })));
      await act(async () => { finish({ isError: true }); });
      if (operation === 'split') expect(screen.getByTestId('planning-board-item-piece:0')).toBeInTheDocument();
      else if (operation === 'merge') {
        expect(screen.queryByTestId('planning-board-item-piece:0')).not.toBeInTheDocument();
        expect(screen.getByTestId('planning-board-item-piece:merged')).toBeVisible();
      } else {
        expect(screen.getByTestId('planning-board-item-piece:0')).toBeVisible();
      }
    });
    it('keeps the unrelated completion undo after splitting another parent', async () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceSplit.mockResolvedValue({ pieces: splitBoard().items });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-c')).getByRole('button', { name: '完了にする' }));
      await screen.findByRole('button', { name: '↶ 戻す' });
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument());
      expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeInTheDocument();
    });
    it('queues completion undo during another save and sends it before the background refresh finishes', async () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let saved!: (value: unknown) => void;
      mocks.pieceSplit.mockReturnValue(new Promise((resolve) => { saved = resolve; }));
      mocks.refetch.mockImplementation(() => new Promise(() => {}));
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-c')).getByRole('button', { name: '完了にする' }));
      const undo = await screen.findByRole('button', { name: '↶ 戻す' });
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(mocks.pieceSplit).toHaveBeenCalledTimes(1));
      expect(undo).toBeEnabled();
      fireEvent.click(undo);
      expect(mocks.completion).toHaveBeenCalledTimes(1);
      await act(async () => { saved({ pieces: splitBoard().items }); });
      await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(2));
      expect(mocks.completion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', rowId: 'source-c', intent: 'incomplete' });
      expect(screen.getByTestId('planning-board-item-c')).toBeInTheDocument();
    });
    it.each(['split', 'merge'] as const)('clears affected selections in every category after %s and keeps unrelated selections', async (operation) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      if (operation === 'merge') data.items.push(fixture().items[2]!);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      (operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge).mockResolvedValue({ pieces: [] });
      renderSeibanBoard();
      const ids = operation === 'split' ? ['a', 'c'] : ['piece:0', 'piece:1', 'c'];
      const select = () => { for (const id of ids) fireEvent.click(within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('checkbox')); };
      select();
      selectToolbarOption('工程', '両方');
      select();
      // Merge requires a same-parent selection; leave the unrelated row selected in the other scope.
      if (operation === 'merge') fireEvent.click(within(screen.getByTestId('planning-board-item-c')).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${ids[0]}`)).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      for (const scope of ['all', 'grinding']) {
        for (const id of ids.filter((id) => id !== 'c')) expect(within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('checkbox')).not.toBeChecked();
        if (scope === 'grinding' || operation === 'split') expect(within(screen.getByTestId('planning-board-item-c')).getByRole('checkbox')).toBeChecked();
        if (scope === 'all') selectToolbarOption('工程', '研削');
      }
    });
    it('keeps zero-piece rows stable when blocked writes switch pending off', () => {
      const data = { ...fixture(), view: 'resource' as const, pieceCapabilities: { createEnabled: false, includePieces: true } };
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let pending = false; let blocked = false;
      const originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
      vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation((options) => ({ ...originalQueue(options), pending, blocked }));
      const page = render(<ProductionScheduleGrindingPlanningBoardPage />); openListView();
      pending = true; blocked = true; page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      const renders = vi.mocked(piecePopover.PlanningBoardPiecePopover); renders.mockClear();
      const due = vi.spyOn(planningBoardSorting, 'resolveGrindingPlanningBoardDueDate');
      pending = false; page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(renders).not.toHaveBeenCalled(); expect(due).not.toHaveBeenCalled();
      expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.anything(), { enabled: true, refetchIntervalMs: undefined });
    });
    it.each(['ready', 'blocked', 'orderPreview'] as const)('keeps zero-piece quantity consumers stable when %s switches both ways', (mode) => {
      const data = { ...fixture(), view: 'resource' as const, pieceCapabilities: { createEnabled: false, includePieces: true } };
      let ready = true; let blocked = false;
      let setPreview!: Parameters<typeof pageGanttHook.usePlanningBoardPageGantt>[0]['setOrderPreview'];
      const originalGantt = pageGanttHook.usePlanningBoardPageGantt;
      vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt').mockImplementation((options) => {
        setPreview = options.setOrderPreview; return originalGantt(options);
      });
      mocks.snapshot.mockImplementation(() => ({ data, isComplete: ready, isLoading: false, isError: false, refetch: mocks.refetch }));
      const originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
      vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation((options) => ({ ...originalQueue(options), blocked }));
      const page = render(<ProductionScheduleGrindingPlanningBoardPage />); openListView();
      const renders = vi.mocked(piecePopover.PlanningBoardPiecePopover); renders.mockClear();
      const set = (active: boolean) => {
        if (mode === 'orderPreview') {
          // Exercise the preview state while keeping quantity consumers mounted in the list.
          const options = { items: data.items, seibanOrder: data.seibanOrder, resources: data.resources,
            dailyHoursByResource: {}, today: '2026-09-11', scale: 2, allocation: 'alternate' as const, view: 'resource' as const };
          const proposal = {};
          act(() => setPreview(active ? { sourceRevision: data.sourceRevision, current: {}, proposal,
            before: { lateCount: 0, waitMinutes: 0 }, after: { lateCount: 0, waitMinutes: 0 }, options,
            layout: { value: ganttLayout.buildForwardPlanningBoardGanttLayout({ ...options, laneOrder: proposal }), scale: 2, options, laneOrder: proposal } } : null));
        }
        else { ready = mode === 'ready' ? !active : true; blocked = mode === 'blocked' && active; page.rerender(<ProductionScheduleGrindingPlanningBoardPage />); }
      };
      set(true); expect(renders).not.toHaveBeenCalled();
      set(false); expect(renders).not.toHaveBeenCalled();
    });
    it('refreshes after a successful merge with creation disabled even when its trigger disappears', async () => {
      const data = splitBoard(); data.pieceCapabilities.createEnabled = false;
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceMerge.mockResolvedValue({ pieces: [] });
      renderSeibanBoard();
      for (const entry of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${entry.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /の数量/ })).not.toBeInTheDocument();
    });
    it('closes a saved popup during a slow refresh and uses the existing list failure display', async () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceSplit.mockResolvedValue({ pieces: splitBoard().items });
      let finish!: (result: unknown) => void;
      mocks.refetch.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      const page = renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: true, refetch: mocks.refetch });
      await act(async () => { finish({ isError: true }); });
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(screen.getByText('一覧を読み込めませんでした。')).toBeInTheDocument();
    });
    it.each(['loading', 'saving'])('gates completion by target while %s', async (phase) => {
      const data = splitBoard(); data.resourceCategories['305'] = 'cutting';
      data.items.push({ ...data.items[0]!, itemId: 'piece:other', pieceId: 'other', parentItemId: 'other' }, fixture().items[2]!);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, isComplete: phase !== 'loading', refetch: mocks.refetch });
      mocks.pieceSplit.mockReturnValue(new Promise(() => {}));
      renderSeibanBoard();
      if (phase === 'saving') {
        fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
        await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
        await waitFor(() => expect(mocks.pieceSplit).toHaveBeenCalledTimes(1));
      }
      for (const entry of data.items) {
        const button = within(screen.getByTestId(`planning-board-item-${entry.itemId}`)).getByRole('button', { name: '完了にする' });
        if (phase === 'saving' ? entry.parentItemId === 'a' : entry.kind === 'piece') expect(button).toBeDisabled();
        else expect(button).toBeEnabled();
      }
    });
    it('keeps the quantity dialog usable without rerendering ordinary quantities when a different write is pending', async () => {
      const data = { ...fixture(), view: 'resource' as const, pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let pending = false;
      const originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
      vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation((options) => ({ ...originalQueue(options), pending }));
      const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
      openListView();
      const renders = vi.mocked(piecePopover.PlanningBoardPiecePopover); renders.mockClear();
      pending = true;
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(renders).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      const popup = screen.getByRole('dialog', { name: '数量' });
      expect(within(popup).queryByText('保存中…')).not.toBeInTheDocument();
      await waitFor(() => expect(within(popup).getByRole('button', { name: '2つに分ける' })).toBeEnabled());
    });

    it.each(['seiban', 'resource'])('updates only the changed piece row while merging across panes (%s)', async (view) => {
      const data = splitBoard();
      data.resourceCategories['305'] = 'cutting';
      data.items[1] = { ...data.items[1]!, fseiban: '26-1042' };
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      if (view === 'resource') fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      const dueSpy = vi.spyOn(planningBoardSorting, 'resolveGrindingPlanningBoardDueDate');
      const select = (index: number) => fireEvent.click(within(screen.getByTestId(`planning-board-item-piece:${index}`)).getByRole('checkbox'));
      try {
        select(0);
        expect(dueSpy.mock.calls.map(([item]) => item.itemId)).toEqual(['piece:0']);
        dueSpy.mockClear(); select(1);
        expect(dueSpy.mock.calls.map(([item]) => item.itemId)).toEqual(['piece:1']);
        fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled());
        fireEvent.keyDown(window, { key: 'Escape' });
        dueSpy.mockClear(); select(1);
        expect(dueSpy.mock.calls.map(([item]) => item.itemId)).toEqual(['piece:1']);
        fireEvent.click(within(screen.getByTestId('planning-board-item-piece:1')).getByRole('button', { name: /の数量/ }));
        expect(screen.queryByRole('button', { name: 'まとめる' })).not.toBeInTheDocument();
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
        expect(screen.queryByRole('button', { name: 'まとめる' })).not.toBeInTheDocument();
      } finally { dueSpy.mockRestore(); }
    });
    it.each(['split', 'merge'])('refreshes a failed %s for validation, server and network failures', async (operation) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      mutation.mockRejectedValueOnce({ isAxiosError: true, response: { status: 400 } })
        .mockRejectedValueOnce({ isAxiosError: true, response: { status: 500 } })
        .mockRejectedValueOnce(new Error('network unavailable'));
      renderSeibanBoard();
      if (operation === 'merge') for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${data.items[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      for (let attempt = 1; attempt <= 3; attempt++) {
        await waitFor(() => expect(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' }));
        await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(attempt));
        expect(mutation).toHaveBeenCalledTimes(attempt);
        expect(screen.getByRole('dialog', { name: '数量' })).toBeInTheDocument();
        await waitFor(() => expect(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' })).toBeEnabled());
      }
    });
    it.each(['pieceId', 'pieceSetVersion'] as const)('disables invalid pieces when %s is missing', (field) => {
      const data = splitBoard();
      data.pieceCapabilities.createEnabled = false;
      data.items = data.items.map((item) => ({ ...item, [field]: undefined }));
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      const row = within(screen.getByTestId('planning-board-item-piece:0'));
      expect(row.getByRole('button', { name: /の数量/ })).toBeDisabled();
      expect(row.getByRole('button', { name: '完了にする' })).toBeDisabled();
      expect(mocks.pieceMerge).not.toHaveBeenCalled();
    });
    it('keeps an open split action disabled after failed rank recovery without calling it saving', async () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.rank.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
      mocks.refetch.mockResolvedValueOnce({ isError: true });
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      chooseResourceRank('部品b', 1);
      await screen.findByRole('button', { name: '最新状態を取得' });
      expect(screen.getByRole('button', { name: '2つに分ける' })).toBeDisabled();
      expect(screen.queryByText('保存中…')).not.toBeInTheDocument();
      expect(mocks.pieceSplit).not.toHaveBeenCalled();
    });
    it('accepts unrelated piece completion while a rank write is queued', async () => {
      const data = splitBoard();
      const ordinary = fixture().items[2]!;
      data.items.push(ordinary);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      mocks.rank.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      mocks.pieceCompletion.mockResolvedValue({ pieces: [] });
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      chooseResourceRank('部品c', 1);
      await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(1));
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      expect(mocks.pieceCompletion).not.toHaveBeenCalled();
      await act(async () => { finish({ sourceRevision: 'board-2', itemRevision: 'rank-saved', overrideVersion: 1 }); });
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ pieceId: 'id-0' })));
    });
    it.each([2, 3])('keeps a pinned proposal unchanged with the HEAD fallback when precedence conflicts (rank=%s)', (rank) => {
      const data = fixture();
      data.items = [{ ...data.items[0]!, alternateRank: 1, processOrder: '20', orderPinned: true },
        { ...data.items[0]!, itemId: 'pre', alternateRank: rank, processOrder: '10' }];
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      render(<ProductionScheduleGrindingPlanningBoardPage />);
      fireEvent.click(screen.getByRole('button', { name: '今日から' }));
      fireEvent.click(screen.getByRole('button', { name: '並べ替え', exact: true }));
      expect(screen.getByText('並べ替える必要はありません')).toBeInTheDocument();
      expect(screen.queryByText('工程順と固定した順番が競合しています。')).not.toBeInTheDocument();
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    });
    it.each(['split', 'merge'])('refreshes a stale %s without resending or locking the board', async (operation) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      mutation.mockRejectedValue({ isAxiosError: true, response: { status: 409 } });
      renderSeibanBoard();
      if (operation === 'merge') for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${data.items[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      expect(mutation).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      expect(screen.getAllByRole('button', { name: '部品aの個別指定' }).every((button) => !button.hasAttribute('disabled'))).toBe(true);
    });
    it('requests pieces and load explicitly while hiding splitting on an older server', () => {
      renderSeibanBoard();
      expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ includePieces: true }), expect.anything());
      expect(mocks.load).toHaveBeenLastCalledWith('grinding', 'both', true, 'mishima');
      expect(screen.queryByRole('button', { name: /の数量/ })).not.toBeInTheDocument();
    });
    it.each(['seiban', 'focus', 'resource'])('keeps piece operations disabled until the full board is loaded (%s)', (mode) => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, isComplete: false, refetch: mocks.refetch });
      renderSeibanBoard();
      if (mode === 'resource') fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      if (mode === 'focus') fireEvent.click(screen.getByRole('button', { name: '製番26-1041を広げる' }));
      expect(screen.getAllByRole('button', { name: /の数量/ }).every((button) => button.hasAttribute('disabled'))).toBe(true);
      expect(mocks.pieceSplit).not.toHaveBeenCalled();
    });
    it('splits a parent and refreshes the full snapshot', async () => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.items[0]!.plannedQuantity = 5; data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceSplit.mockResolvedValue({ pieces: splitBoard().items });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(mocks.pieceSplit).toHaveBeenCalledExactlyOnceWith({ laneCategory: 'grinding', parentItemId: 'a', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'revision-a' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
    });
    it.each([2, 5])('hands focus to the first new piece after splitting quantity %s (including unsplittable pieces)', async (quantity) => {
      let data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      data.items[0]!.plannedQuantity = quantity;
      const pieces = splitBoard().items.map((item, index) => ({ ...item, plannedQuantity: quantity === 2 ? 1 : index + 2 }));
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.pieceSplit.mockResolvedValue({ pieces });
      mocks.refetch.mockImplementation(async () => {
        data = { ...data, snapshotId: 'split-snapshot', items: pieces };
        return { data };
      });
      renderSeibanBoard();
      const trigger = within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ });
      trigger.focus(); fireEvent.click(trigger);
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(quantity === 2
        ? within(screen.getByTestId('planning-board-item-piece:0')).getByRole('checkbox')
        : within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ })).toHaveFocus());
      expect(trigger).not.toBeInTheDocument();
    });
    it.each(['split', 'merge'])('queues %s when an unrelated completion is in flight', async (operation) => {
      const data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      if (operation === 'merge') data.items.push(fixture().items[1]!);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      mocks.completion.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      mutation.mockResolvedValue({ pieces: [] });
      renderSeibanBoard();
      if (operation === 'merge') for (const item of data.items.filter((candidate) => candidate.kind === 'piece')) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${data.items[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      const action = screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' });
      await waitFor(() => expect(action).toBeEnabled());
      fireEvent.click(within(screen.getByTestId('planning-board-item-b')).getByRole('button', { name: '完了にする' }));
      fireEvent.click(action);
      expect(action).toBeDisabled();
      expect(mutation).not.toHaveBeenCalled();
      await act(async () => { finish({}); });
      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
    });
    it('uses all acknowledged sibling revisions for consecutive completions before refetch', async () => {
      const data = splitBoard();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const savedPieces = data.items.map((item, index) => ({ ...item, itemRevision: `saved-${index}`, pieceSetVersion: 5,
        isCompleted: index === 0, completionSource: index === 0 ? 'manual' as const : null }));
      mocks.pieceCompletion.mockResolvedValueOnce({ pieces: savedPieces }).mockResolvedValueOnce({
        pieces: savedPieces.map((item) => ({ ...item, isCompleted: true, completionSource: 'manual', pieceSetVersion: 6 }))
      });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了にしました');
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:1')).getByRole('button', { name: '完了にする' }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', pieceId: 'id-1', intent: 'complete',
        expectedPieceSetVersion: 5, itemRevision: 'saved-1' }));
      expect(mocks.pieceCompletion).toHaveBeenCalledTimes(2);
      expect(mocks.refetch).toHaveBeenCalledTimes(2);
    });
    it('shows a second sibling completion at once and sends it with the revision of the first', async () => {
      const data = splitBoard();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      mocks.pieceCompletion.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      renderSeibanBoard();
      const clickComplete = (id: number) => fireEvent.click(within(screen.getByTestId(`planning-board-item-piece:${id}`)).getByRole('button', { name: '完了にする' }));
      act(() => { clickComplete(0); });
      expect(screen.queryByTestId('planning-board-item-piece:0')).not.toBeInTheDocument();
      act(() => { clickComplete(1); });
      expect(screen.queryByTestId('planning-board-item-piece:1')).not.toBeInTheDocument();
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledTimes(1));
      const pieces = data.items.map((item, index) => ({ ...item, pieceSetVersion: 5, itemRevision: `saved-${index}`,
        isCompleted: index === 0, completionSource: index === 0 ? 'manual' as const : null }));
      mocks.pieceCompletion.mockResolvedValue({ pieces: pieces.map((item) => ({ ...item, pieceSetVersion: 6, isCompleted: true, completionSource: 'manual' })) });
      const previousItemRevisions = Object.fromEntries(data.items.map(item => [item.itemId, item.itemRevision]));
      await act(async () => finish({ pieces, previousItemRevisions }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', pieceId: 'id-1', intent: 'complete', expectedPieceSetVersion: 5, itemRevision: 'saved-1' }));
    });
    it('uses the GET revision for a split after only the parent CSV changed at the same piece set and own version', async () => {
      let data = splitBoard();
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      const pieces = data.items.map((item, index) => ({ ...item, pieceSetVersion: 5, itemRevision: `saved-${index}`,
        isCompleted: index === 0, completionSource: index === 0 ? 'manual' as const : null }));
      mocks.pieceCompletion.mockResolvedValue({ pieces });
      const view = renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了にしました');
      data = { ...data, snapshotId: 'matched', items: pieces };
      view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      data = { ...data, snapshotId: 'csv-only', items: pieces.map((item) => ({ ...item, itemRevision: 'parent-csv-new' })) };
      view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      mocks.pieceSplit.mockResolvedValue({ pieces: data.items });
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:1')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(mocks.pieceSplit).toHaveBeenCalledWith(expect.objectContaining({ expectedPieceSetVersion: 5, itemRevision: 'parent-csv-new' })));
    });
    it.each(['parent-gone', 'import', 'merged', 'sibling-gone'])('does not resurrect pieces removed by a GET (%s)', async (change) => {
      let data = splitBoard();
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.pieceCompletion.mockResolvedValue({ pieces: data.items.map((item, index) => ({ ...item, pieceSetVersion: 5,
        isCompleted: index === 0, completionSource: index === 0 ? 'manual' : null })) });
      const view = renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了にしました');
      data = { ...data, snapshotId: 'external-change', items: change === 'sibling-gone' ? [data.items[1]!] : change === 'merged' ? [fixture().items[0]!] : [] };
      view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      fireEvent.click(within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方', exact: true }));
      expect(screen.queryByTestId('planning-board-item-piece:0')).not.toBeInTheDocument();
      if (change !== 'sibling-gone') expect(screen.queryByTestId('planning-board-item-piece:1')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
      expect(screen.queryByTestId('planning-gantt-bar-piece:0')).not.toBeInTheDocument();
    });
    it.each([false, true])('rerenders only the selected row and mounts no closed Dialog (create=%s)', (createEnabled) => {
      const data = { ...fixture(), pieceCapabilities: { createEnabled, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const renders = vi.mocked(piecePopover.PlanningBoardPiecePopover);
      const dialogs = vi.spyOn(dialog, 'Dialog');
      renderSeibanBoard();
      expect(dialogs.mock.calls.filter(([props]) => props.ariaLabel === '数量')).toHaveLength(0);
      renders.mockClear(); dialogs.mockClear();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('checkbox'));
      expect(renders.mock.calls.map(([props]) => props.item.itemId)).toEqual(['a']);
      // Other board dialogs remain mounted; the quantity dialog must never run while closed.
      expect(dialogs.mock.calls.filter(([props]) => props.ariaLabel === '数量')).toHaveLength(0);
    });
    it.each([false, true])('keeps a successful split successful when refresh fails (reject=%s)', async (reject) => {
      let data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } };
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.pieceSplit.mockResolvedValue({ pieces: splitBoard().items });
      if (reject) mocks.refetch.mockRejectedValueOnce(new Error('refresh failed'));
      else mocks.refetch.mockResolvedValueOnce({ isError: true, error: new Error('refresh failed') });
      const page = renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument());
      expect(screen.queryByText('保存できませんでした。時間をおいて再試行してください。')).not.toBeInTheDocument();
      expect(mocks.pieceSplit).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ })).toBeEnabled());
      const other = screen.getByRole('button', { name: '資源CD', exact: true }); other.focus();
      data = { ...data, snapshotId: 'recovered-after-failure', items: splitBoard().items };
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(other).toHaveFocus();
      expect(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ })).not.toHaveFocus();
    });
    it.each(['parent', 'sibling', 'table'])('returns to the %s when a conflict refresh removes an open popup', async (target) => {
      let data = splitBoard(); data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.pieceSplit.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
      mocks.refetch.mockImplementationOnce(async () => {
        const remaining = target === 'parent' ? fixture().items[0]! : data.items[1]!;
        data = { ...data, snapshotId: 'conflict-refreshed', items: target === 'table' ? [fixture().items[2]!] : [remaining] };
        return { data, isError: false };
      });
      renderSeibanBoard();
      const trigger = within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ });
      trigger.focus(); fireEvent.click(trigger);
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument());
      if (target === 'table') expect(screen.getByRole('table')).toHaveFocus();
      else expect(within(screen.getByTestId(`planning-board-item-${target === 'parent' ? 'a' : 'piece:1'}`)).getByRole('button', { name: /の数量/ })).toHaveFocus();
    });
    it('clears retained sibling overlays when a later merge replaces the pieces', async () => {
      let data = splitBoard();
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      const saved = data.items.map((item, index) => ({ ...item, pieceSetVersion: 5, isCompleted: index === 0,
        completionSource: index === 0 ? 'manual' as const : null }));
      mocks.pieceCompletion.mockResolvedValueOnce({ pieces: saved }).mockResolvedValueOnce({
        pieces: saved.map((item) => ({ ...item, pieceSetVersion: 6, isCompleted: false, completionSource: null }))
      });
      mocks.pieceMerge.mockResolvedValue({ pieces: [] });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了にしました');
      fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledTimes(2));
      for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      mocks.refetch.mockImplementationOnce(async () => {
        data = { ...data, snapshotId: 'merged', items: [fixture().items[0]!] };
        return { data };
      });
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
      await waitFor(() => expect(screen.getByTestId('planning-board-item-a')).toBeInTheDocument());
      expect(screen.queryByTestId('planning-board-item-piece:0')).not.toBeInTheDocument();
      expect(screen.queryByTestId('planning-board-item-piece:1')).not.toBeInTheDocument();
    });
    it('completes just one sibling and undoes using the acknowledged version', async () => {
      const data = splitBoard();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      mocks.pieceCompletion.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledExactlyOnceWith({ laneCategory: 'grinding', pieceId: 'id-0', intent: 'complete', expectedPieceSetVersion: 4, itemRevision: 'revision-a' }));
      expect(within(screen.getByTestId('planning-board-item-piece:1')).getByRole('button', { name: '完了にする' })).toBeEnabled();
      const saved = { ...data.items[0]!, isCompleted: true, itemRevision: 'saved', pieceSetVersion: 5 };
      await act(async () => finish({ pieces: [saved, { ...data.items[1], pieceSetVersion: 5 }] }));
      mocks.pieceCompletion.mockResolvedValue({ pieces: [{ ...saved, isCompleted: false }] });
      fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', pieceId: 'id-0', intent: 'incomplete', expectedPieceSetVersion: 5, itemRevision: 'saved' }));
      expect(mocks.completion).not.toHaveBeenCalled();
    });
    it('updates piece merge controls when selection changes in another seiban pane', () => {
      const data = splitBoard();
      data.pieceCapabilities.createEnabled = false;
      data.items.push(fixture().items[2]!);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      for (const id of ['piece:0', 'piece:1']) fireEvent.click(within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('checkbox'));
      expect(screen.getAllByRole('button', { name: /の数量/ })).toHaveLength(2);
      fireEvent.click(within(screen.getByTestId('planning-board-item-c')).getByRole('checkbox'));
      expect(screen.queryByRole('button', { name: /の数量/ })).not.toBeInTheDocument();
    });
    it('merges selected unfinished siblings with their revisions', async () => {
      const data = splitBoard();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceMerge.mockResolvedValue({ pieces: [] });
      renderSeibanBoard();
      for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
      await waitFor(() => expect(mocks.pieceMerge).toHaveBeenCalledExactlyOnceWith({ laneCategory: 'grinding', parentItemId: 'a', pieceIds: ['id-0', 'id-1'], expectedPieceSetVersion: 4,
        itemRevisions: { 'piece:0': 'revision-a', 'piece:1': 'revision-a' } }));
    });
    it('refreshes on piece completion conflict without automatically resending', async () => {
      const report = vi.spyOn(errorTelemetry, 'reportSessakuPieceError');
      const data = splitBoard();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceCompletion.mockRejectedValue({ isAxiosError: true, response: { status: 409 } });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      expect(mocks.pieceCompletion).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith('complete', data.items[0], expect.anything());
      await waitFor(() => expect(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' })).toBeEnabled());
      expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      expect(screen.getAllByRole('button', { name: '部品aの個別指定' }).every((button) => !button.hasAttribute('disabled'))).toBe(true);
    });
    it('keeps imported quantity warnings visible in the incomplete filter', () => {
      const data = splitBoard(); data.items = data.items.map((item) => ({ ...item, isCompleted: true, completionSource: 'import', quantityWarning: 'COMPLETED_QUANTITY_EXCEEDS_PLAN' }));
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      expect(screen.getAllByRole('button', { name: '取込で完了' })).toHaveLength(2);
      expect(screen.getByTestId('planning-board-item-piece:0')).toHaveClass('!outline-red-500');
    });
    it('keeps incomplete warnings out of the complete filter', () => {
      const data = splitBoard();
      data.items = data.items.map((item) => ({ ...item, quantityWarning: 'INVALID_PLANNED_QUANTITY' }));
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      renderSeibanBoard();
      expect(screen.getByTestId('planning-board-item-piece:0')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '完了', exact: true }));
      expect(screen.queryByTestId('planning-board-item-piece:0')).not.toBeInTheDocument();
    });
    it.each([false, true])('focuses the remaining merge result (parent=%s)', async (allMerged) => {
      let data = splitBoard(); data.resourceCategories['305'] = 'cutting';
      const remaining = allMerged ? fixture().items[0]! : { ...data.items[1]!, itemId: 'piece:merged', pieceId: 'merged', plannedQuantity: 5, itemRevision: 'merged' };
      const completed = { ...data.items[0]!, itemId: 'piece:done', pieceId: 'done', isCompleted: true, completionSource: 'manual' as const };
      if (!allMerged) data.items.push(completed);
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.pieceMerge.mockResolvedValue({ pieces: allMerged ? [] : [completed, remaining] });
      mocks.refetch.mockImplementation(async () => { data = { ...data, snapshotId: 'merged', items: allMerged ? [remaining] : [completed, remaining] }; return { data }; });
      renderSeibanBoard();
      for (const item of data.items.filter((item) => !item.isCompleted)) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      const trigger = within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ });
      trigger.focus(); fireEvent.click(trigger);
      await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
      await waitFor(() => {
        const row = screen.getByTestId(`planning-board-item-${remaining.itemId}`);
        expect(allMerged ? row.contains(document.activeElement) : within(row).getByRole('button', { name: /の数量/ }) === document.activeElement).toBe(true);
      });
    });
    it('clears the parent row undo overlay before splitting it', async () => {
      let data = { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } }; data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      mocks.pieceSplit.mockResolvedValue({ pieces: splitBoard().items });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了にしました');
      fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
      await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(2));
      mocks.refetch.mockImplementation(async () => { data = { ...data, snapshotId: 'split', items: splitBoard().items }; return { data }; });
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: '2つに分ける' }));
      await waitFor(() => expect(screen.getByTestId('planning-board-item-piece:0')).toBeInTheDocument());
      expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    });
    it.each(['split', 'merge'])('refreshes capabilities after a forbidden %s', async (operation) => {
      let data = operation === 'split' ? { ...fixture(), pieceCapabilities: { createEnabled: true, includePieces: true } } : splitBoard();
      data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      const mutation = operation === 'split' ? mocks.pieceSplit : mocks.pieceMerge;
      mutation.mockRejectedValue({ isAxiosError: true, response: { status: 403, data: { code: 'SESSAKU_PIECES_CREATE_DISABLED' } } });
      mocks.refetch.mockImplementation(async () => { data = { ...data, pieceCapabilities: { createEnabled: false, includePieces: true } }; return { data }; });
      renderSeibanBoard();
      if (operation === 'merge') for (const item of data.items) fireEvent.click(within(screen.getByTestId(`planning-board-item-${item.itemId}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId(`planning-board-item-${data.items[0]!.itemId}`)).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' })).toBeEnabled()); fireEvent.click(screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' }));
      await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
      expect(mutation).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: '2つに分ける' })).not.toBeInTheDocument();
    });
    it('keeps table and Gantt nodes when there are zero pieces and creation is off', () => {
      const data = { ...fixture(), view: 'resource' as const, pieceCapabilities: { createEnabled: false, includePieces: true } };
      let pending = false;
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      const originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
      vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation((options) => ({ ...originalQueue(options), pending }));
      const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
      const gantt = screen.getByTestId('planning-board-gantt');
      pending = true; page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(screen.getByTestId('planning-board-gantt')).toBe(gantt);
      openListView();
      const tables = screen.getAllByRole('table');
      pending = false; page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(screen.getAllByRole('table')).toEqual(tables);
      for (const [index, table] of tables.entries()) expect(screen.getAllByRole('table')[index]).toBe(table);
      expect(screen.getAllByRole('button', { name: '完了にする' }).every((button) => !button.matches(':disabled'))).toBe(true);
    });
    it.each(['split', 'merge', 'complete'] as const)('queues a rank edit on an unrelated row during %s', async (operation) => {
      const data = splitBoard();
      data.items.push(fixture().items[2]!);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      const mutation = operation === 'split' ? mocks.pieceSplit : operation === 'merge' ? mocks.pieceMerge : mocks.pieceCompletion;
      mutation.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      const unrelated = screen.getByTestId('planning-board-item-c');
      if (operation === 'merge') for (const id of ['piece:0', 'piece:1']) {
        fireEvent.click(within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('checkbox'));
      }
      const first = within(screen.getByTestId('planning-board-item-piece:0'));
      if (operation === 'complete') fireEvent.click(first.getByRole('button', { name: '完了にする' }));
      else {
        fireEvent.click(first.getByRole('button', { name: /の数量/ }));
        const action = screen.getByRole('button', { name: operation === 'split' ? '2つに分ける' : 'まとめる' });
        await waitFor(() => expect(action).toBeEnabled());
        fireEvent.click(action);
      }
      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId('planning-board-item-c')).toBe(unrelated);
      chooseResourceRank('部品c', 2);
      expect(mocks.rank).not.toHaveBeenCalled();
      await act(async () => { finish({ pieces: [] }); });
      await waitFor(() => expect(mocks.rank).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'c', alternateRank: 2 })));
      expect(screen.getByTestId('planning-board-item-c')).toBe(unrelated);
    });
    it.each(['backdrop', 'Escape'] as const)('keeps selection, pane navigation and popup %s active during an unrelated save', async (close) => {
      const data = splitBoard(); data.items.push(fixture().items[2]!); data.resourceCategories['305'] = 'cutting';
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceCompletion.mockReturnValue(new Promise(() => {}));
      renderSeibanBoard();
      const other = screen.getByTestId('planning-board-item-c');
      fireEvent.click(within(other).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: '2つに分ける' })).toBeEnabled());
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledTimes(1));
      expect(screen.getByRole('button', { name: '3つに分ける数' })).toBeEnabled();
      expect(screen.getByRole('button', { name: '2つに分ける数' })).toBeEnabled();
      fireEvent.click(screen.getByRole('button', { name: '3つに分ける数' }));
      expect(screen.getByRole('button', { name: '3つに分ける数' })).toHaveAttribute('aria-pressed', 'true');
      if (close === 'Escape') fireEvent.keyDown(window, { key: 'Escape' });
      else fireEvent.mouseDown(screen.getByRole('dialog', { name: '数量' }));
      expect(screen.queryByRole('dialog', { name: '数量' })).not.toBeInTheDocument();
      const checkbox = within(other).getByRole('checkbox');
      fireEvent.click(checkbox); expect(checkbox).toBeChecked();
      fireEvent.click(screen.getByRole('button', { name: '製番26-1042を広げる' }));
      expect(screen.getByTestId('planning-board-focus-view')).toBeInTheDocument();
      const rank = screen.getByRole('combobox', { name: /の個別指定$/ });
      fireEvent.keyDown(rank, { key: 'ArrowDown' }); fireEvent.change(rank, { target: { value: '2' } });
      expect(mocks.rank).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '製番26-1042を一覧に戻す' }));
      expect(screen.queryByTestId('planning-board-focus-view')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '製番26-1042の明細を閉じる' }));
      expect(screen.queryByTestId('planning-board-item-c')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '製番26-1042の明細を開く' }));
      expect(screen.getByTestId('planning-board-item-c')).toBeInTheDocument();
    });
    it.each(['table', 'gantt'] as const)('keeps %s nodes when merging the last pieces with creation off', async (view) => {
      let data = splitBoard(); data.pieceCapabilities.createEnabled = false; data.items.push(fixture().items[2]!);
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      let finish!: (value: unknown) => void;
      mocks.pieceMerge.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      mocks.refetch.mockImplementation(async () => { data = { ...data, items: [fixture().items[0]!, fixture().items[2]!] }; return { data }; });
      renderSeibanBoard(); fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      const other = screen.getByTestId('planning-board-item-c'); const table = other.closest('table');
      const pane = other.closest('[data-planning-board-resource-pane]')!; pane.scrollTop = 77;
      for (const id of ['piece:0', 'piece:1']) fireEvent.click(within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('checkbox'));
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: /の数量/ }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
      await waitFor(() => expect(mocks.pieceMerge).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId('planning-board-item-c')).toBe(other);
      if (view === 'gantt') fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
      const chart = view === 'gantt' ? screen.getByTestId('planning-board-gantt') : null;
      await act(async () => finish({ pieces: [] }));
      if (chart) {
        expect(screen.getByTestId('planning-board-gantt')).toBe(chart);
        return;
      }
      await waitFor(() => expect(screen.getByTestId('planning-board-item-a')).toBeInTheDocument());
      expect(screen.getByTestId('planning-board-item-c')).toBe(other);
      expect(other.closest('table')).toBe(table); expect(pane.scrollTop).toBe(77);
    });
    it('keeps Gantt mounted and interactive while queuing unrelated completion', async () => {
      const data = splitBoard(); data.items.push(fixture().items[2]!);
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      let finish!: (value: unknown) => void;
      mocks.pieceCompletion.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      render(<ProductionScheduleGrindingPlanningBoardPage />);
      const gantt = screen.getByTestId('planning-board-gantt');
      const other = screen.getByTestId('planning-gantt-bar-c');
      fireEvent.click(screen.getByTestId('planning-gantt-bar-piece:0'));
      fireEvent.click(within(gantt).getAllByRole('button', { name: '完了にする' })[0]!);
      await waitFor(() => expect(mocks.pieceCompletion).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId('planning-board-gantt')).toBe(gantt);
      fireEvent.pointerDown(other, { pointerId: 87, button: 0, clientX: 10, clientY: 10 });
      await waitFor(() => expect(other).toHaveAttribute('aria-pressed', 'true'));
      fireEvent.pointerUp(other, { pointerId: 87, clientX: 10, clientY: 10 });
      fireEvent.click(other); fireEvent.click(other);
      fireEvent.click(within(gantt).getAllByRole('button', { name: '完了にする' })[0]!);
      expect(mocks.completion).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: '2日', exact: true }));
      expect(screen.getByRole('button', { name: '2日', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await act(async () => { finish({ pieces: data.items.filter((item) => item.kind === 'piece') }); });
      await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(1));
      expect(screen.getByTestId('planning-board-gantt')).toBe(gantt);
    });
    it('blocks sibling rank and resource writes during piece completion', async () => {
      const data = splitBoard();
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.pieceCompletion.mockReturnValue(new Promise(() => {}));
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      fireEvent.click(within(screen.getByTestId('planning-board-item-piece:0')).getByRole('button', { name: '完了にする' }));
      const sibling = screen.getByTestId('planning-board-item-piece:1');
      fireEvent.click(within(sibling).getByRole('button', { name: '部品aの個別指定' }));
      expect(screen.queryByRole('dialog', { name: '順位を選択' })).not.toBeInTheDocument();
      expect(within(sibling).getByRole('button', { name: '完了にする' })).toBeEnabled();
      fireEvent.click(within(sibling).getByRole('button', { name: '資源CD 305を変更' }));
      expect(screen.queryByRole('dialog', { name: '対象を変更' })).not.toBeInTheDocument();
      expect(mocks.rank).not.toHaveBeenCalled(); expect(mocks.overrides).not.toHaveBeenCalled();
    });
  });
  it('starts Excel non-machine seibans unchecked while keeping every seiban registered', () => {
    const data = { ...fixture(), excelNonMachineFseibans: ['26-1042'] };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    expect(screen.getByTestId('planning-board-seiban-26-1041')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-board-seiban-26-1042')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    expect(within(drawer).getByRole('button', { name: /^26-1041 / })).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /^26-1042 / }));
    expect(screen.getByTestId('planning-board-seiban-26-1042')).toBeInTheDocument();
  });

  it('reflects shared saved checks and newly registered seibans on refetch', () => {
    let current = { ...fixture(), uncheckedFseibans: [] as string[] };
    mocks.snapshot.mockImplementation(() => ({ data: current, isLoading: false, isError: false, refetch: mocks.refetch }));
    const view = renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    current = {
      ...current,
      registeredFseibans: [...current.registeredFseibans, '26-1043', '26-1044'],
      seibanOrder: [...current.seibanOrder, '26-1043', '26-1044'],
      uncheckedFseibans: ['26-1042', '26-1043'],
      items: [...current.items, ...['26-1043', '26-1044'].map((fseiban) => ({
        ...current.items[0]!, fseiban, itemId: fseiban, sourceRowId: fseiban
      }))]
    };
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-board-seiban-26-1041')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-board-seiban-26-1042')).not.toBeInTheDocument();
    expect(screen.queryByTestId('planning-board-seiban-26-1043')).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-board-seiban-26-1044')).toBeInTheDocument();
  });

  it('keeps registered seibans readable and disables editing in all', () => {
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category: 'all' }));
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = within(screen.getByRole('dialog', { name: '製番登録' }));
    for (const name of [/^26-1042 /, '全て解除', '製番26-1042を上へ', '製番26-1041を下へ']) {
      const button = drawer.getByRole('button', { name });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(drawer.queryByRole('button', { name: '交互' })).toBeNull();
    expect(mocks.order).not.toHaveBeenCalled();
    expect(mocks.checks).not.toHaveBeenCalled();
  });

  it('persists optimistic toggles and clear-all through the write queue, with no remove control', async () => {
    let finish!: (result: { sourceRevision: string; uncheckedFseibans: string[] }) => void;
    mocks.checks.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    expect(within(drawer).queryByRole('button', { name: /登録を解除/ })).not.toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: /^26-1042 / }));
    expect(screen.queryByTestId('planning-board-seiban-26-1042')).not.toBeInTheDocument();
    expect(mocks.checks).toHaveBeenCalledWith({ process: 'grinding', sourceRevision: 'board-1', uncheckedFseibans: ['26-1042'] });
    fireEvent.click(within(drawer).getByRole('button', { name: '全て解除' }));
    expect(mocks.checks).toHaveBeenCalledTimes(1);
    await act(async () => finish({ sourceRevision: 'checks-2', uncheckedFseibans: ['26-1042'] }));
    expect(mocks.checks).toHaveBeenLastCalledWith({ process: 'grinding', sourceRevision: 'checks-2', uncheckedFseibans: ['26-1041', '26-1042'] });
    expect(mocks.order).not.toHaveBeenCalled();
  });

  it('rolls back a conflicting check write and refreshes automatically', async () => {
    const error = { isAxiosError: true, response: { status: 409 } };
    mocks.checks.mockRejectedValueOnce(error);
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: /^26-1042 / }));
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalled());
    expect(await screen.findByTestId('planning-board-seiban-26-1042')).toBeInTheDocument();
    expect(mocks.checks).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['register', 'success', 1],
    ['register', 'failure', 0],
    ['check', 'success', 1],
    ['check', 'failure', 0],
    ['uncheck', 'success', 0],
    ['check', 'unmount', 0],
    ['check', 'scope change', 0],
    ['register', 'editor open', 0]
  ] as const)('refreshes after %s and %s only when the saved split is relevant', async (action, outcome, expected) => {
    vi.useFakeTimers();
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category: 'cutting' }));
    const data = { ...fixture(), category: 'cutting', uncheckedFseibans: action === 'check' ? ['26-1042'] : [] };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const save = action === 'register' ? mocks.order : mocks.checks;
    if (outcome === 'failure') save.mockRejectedValueOnce(new Error('save failed'));

    const page = renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    await act(async () => {
      if (action === 'register') {
        const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
        fireEvent.change(input, { target: { value: '26-1043' } });
        fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
      } else {
        fireEvent.click(within(drawer).getByRole('button', { name: /^26-1042 / }));
      }
    });
    expect(save).toHaveBeenCalledTimes(1);
    if (action !== 'register') {
      expect(save).toHaveBeenCalledWith(expect.objectContaining({ uncheckedFseibans: action === 'check' ? [] : ['26-1042'] }));
    }
    if (outcome === 'unmount') page.unmount();
    if (outcome === 'scope change') fireEvent.click(screen.getByRole('button', { name: 'SCAW' }));
    if (outcome === 'editor open') {
      fireEvent.click(within(drawer).getByRole('button', { name: '製番登録ペインを閉じる' }));
      fireEvent.click(screen.getAllByRole('button', { name: '資源CD 305を変更' })[0]);
      expect(screen.getByRole('dialog', { name: '一括変更' })).toBeInTheDocument();
    }

    const refreshes = () => mocks.refetch.mock.calls.filter(([options]) => options?.cancelRefetch === true).length;
    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(refreshes()).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(refreshes()).toBe(expected);
    await act(() => vi.advanceTimersByTimeAsync(210_000));
    expect(refreshes()).toBe(expected * (action === 'register' ? 6 : 1));
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    expect(refreshes()).toBe(expected * (action === 'register' ? 6 : 1));
  });

  it('reads Excel by default and switches the board query to SCAW and back', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ dueSource: 'excel' }), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'SCAW' }));
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ dueSource: 'scaw' }), expect.anything());
    expect(apiHooks.useUpdateKioskGrindingPlanningBoardOverrides).toHaveBeenLastCalledWith({ invalidateOnSuccess: false, dueSource: 'scaw' });
    expect(apiHooks.useKioskSessakuPieceMutations).toHaveBeenLastCalledWith('scaw', true);
    fireEvent.click(screen.getByRole('button', { name: 'SCAW' }));
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ dueSource: 'excel' }), expect.anything());
  });
  beforeEach(() => {
    setPlanningBoardRefreshPhaseForTest(0);
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    localStorage.removeItem('kiosk-planning-board-scaw-mode');
    localStorage.removeItem('kiosk-planning-board-arrival-filter');
    localStorage.removeItem('kiosk-planning-board-gantt-scale');
    localStorage.removeItem('kiosk-planning-board-gantt-mode');
    localStorage.removeItem('kiosk-planning-board-entered-view');
    localStorage.removeItem(LARGE_SCREEN_STORAGE_KEY);
    localStorage.removeItem(CATEGORY_STORAGE_KEY);
    localStorage.removeItem('kiosk-plant');
    localStorage.removeItem(SCHEDULE_SOURCE_STORAGE_KEY);
    for (const category of ['grinding', 'cutting', 'all']) localStorage.removeItem(`kiosk.planning-board.single-resource:site-1:${category}`);
    mocks.pieceCompletion.mockReset(); mocks.pieceSplit.mockReset(); mocks.pieceMerge.mockReset(); mocks.opSplit.mockReset(); mocks.opMerge.mockReset(); mocks.opClear.mockReset(); mocks.opConfigure.mockReset();
    mocks.completion.mockReset();
    mocks.completion.mockResolvedValue({});
    mocks.capacity.mockReset();
    mocks.capacity.mockReturnValue({ data: undefined, isLoading: true });
    mocks.snapshot.mockReset();
    mocks.minutes.mockReturnValue({ data: { rows: [] } });
    mocks.processChips.mockReset();
    mocks.processChips.mockReturnValue({ data: undefined, isError: false });
    mocks.load.mockReset();
    mocks.load.mockReturnValue({ data: { load: fixture().load, unknownRequiredMinutesCount: 0 } });
    mocks.refetch.mockReset();
    mocks.overrides.mockReset();
    mocks.candidates.mockReset();
    mocks.dueDetail.mockReset();
    mocks.dueScope.mockReset();
    mocks.rank.mockReset();
    mocks.resourceOrder.mockReset();
    mocks.resourceOrderBulk.mockReset();
    mocks.resourceMove.mockReset();
    mocks.pins.mockReset();
    mocks.order.mockReset();
    mocks.checks.mockReset();
    mocks.checks.mockImplementation(async ({ uncheckedFseibans }) => ({ sourceRevision: 'board-checks', uncheckedFseibans }));
    mocks.refetch.mockImplementation(async () => ({ data: mocks.snapshot.mock.results.at(-1)?.value?.data, isError: false }));
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.overrides.mockResolvedValue({ sourceRevision: 'board-2' });
    mocks.resourceMove.mockResolvedValue({ sourceRevision: 'board-2' });
    mocks.dueDetail.mockReturnValue({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() });
    mocks.dueScope.mockResolvedValue({});
    mocks.candidates.mockReturnValue({
      data: {
        today: '2026-09-11',
        rangeStart: '2026-08-11',
        rangeEnd: '2026-10-11',
        completionFilter: 'incomplete',
        candidates: []
      },
      isLoading: false,
      isFetching: false,
      isError: false
    });
    mocks.rank.mockImplementation(async (payload: { itemId: string; itemRevision: string; overrideVersion: number; alternateRank: number | null }): Promise<GrindingPlanningBoardRankResponse> => ({
    sourceRevision: 'board-1',
    itemId: payload.itemId,
    itemRevision: `revision-${payload.itemId}-after-rank-${payload.overrideVersion + 1}`,
    overrideVersion: payload.overrideVersion + 1,
      alternateRank: payload.alternateRank
    }));
    mocks.resourceOrder.mockResolvedValue({ sourceRevision: 'board-1', items: [] });
    mocks.order.mockResolvedValue({ sourceRevision: 'board-2', seibanOrder: ['26-1041', '26-1042'] });
  });

  afterEach(() => {
    setPlanningBoardRefreshPhaseForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['finished', 'failed'].flatMap(end => [
    [end, '一覧を読み込んでいます。終わってからもう一度操作してください。', false] as const,
    [end, '前の変更を反映しています。終わってから並べ替えてください。', true] as const
  ]))('when the list is %s, leaves the notice "%s" shown: %s', (end, message, stays) => {
    const data = fixture();
    let isComplete = false, appendError: Error | null = null;
    mocks.snapshot.mockImplementation(() => ({ data, isComplete, appendError, isLoading: false, isError: false, refetch: mocks.refetch }));
    let options!: Parameters<typeof pageGanttHook.usePlanningBoardPageGantt>[0];
    const originalGantt = pageGanttHook.usePlanningBoardPageGantt;
    vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt').mockImplementation((next) => { options = next; return originalGantt(next); });
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(options.boardLoading).toBe(true);
    act(() => options.notify(message, 'error'));
    expect(screen.getByText(message)).toBeInTheDocument();
    if (end === 'finished') isComplete = true; else appendError = new Error('append');
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(options.boardLoading).toBe(false);
    expect(screen.queryByText(message) !== null).toBe(stays);
  });

  it('keeps no board between the first and the two preceding ones after three rounds of five different page refreshes', async () => {
    // React's development build keeps the closures that created each element (_debugStack), and they hold old boards.
    // The production build has no such record, so record no frames here.
    const limit = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')!;
    Object.defineProperty(Error, 'stackTraceLimit', { configurable: true, get: () => 0, set: () => {} });
    onTestFinished(() => { Object.defineProperty(Error, 'stackTraceLimit', limit); });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T02:00:00Z') });
    v8.setFlagsFromString('--expose_gc');
    const collect = vm.runInNewContext('gc') as () => void;
    vi.spyOn(machineSignalApi, 'getMachineSignalResourceUptime').mockResolvedValue({ endDate: null, days: 30, resources: [] });
    localStorage.setItem('kiosk-planning-board-gantt-mode', JSON.stringify({ schemaVersion: 1, mode: 'forward' }));
    const page = vi.spyOn(pageView, 'PlanningBoardPageView');
    const completion = vi.spyOn(completionHook, 'usePlanningBoardCompletion');
    const generations: Array<Record<string, WeakRef<object>>> = [];
    let board = fixture();
    board.items[0]!.arrived = false;
    const publish = () => mocks.snapshot.mockReturnValue({ data: board, isLoading: false, isError: false, refetch: mocks.refetch });
    const record = () => {
      const props = page.mock.calls.at(-1)![0];
      const { currentItemsRef, data } = completion.mock.calls.at(-1)![0];
      const display = currentItemsRef.current!;
      expect(props.data?.sourceRevision).toBe(board.sourceRevision);
      expect(display[0]?.requiredMinutes).toBe(board.items[0]!.requiredMinutes);
      generations.push({
        response: new WeakRef(data!), data: new WeakRef(props.data!), items: new WeakRef(props.data!.items), display: new WeakRef(display),
        bar: new WeakRef(display[0]!), layout: new WeakRef(props.ganttLayout)
      });
      // Spies and network mocks also own their arguments and results.
      vi.clearAllMocks();
    };
    publish();
    const view = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getAllByTestId('planning-board-gantt')).toHaveLength(1);
    record();
    for (let round = 0; round < 3; round++) {
      for (const change of ['duration', 'order', 'replacement', 'registration', 'filter']) {
        const generation = generations.length;
        const items = board.items.map(item => ({ ...item, requiredMinutes: 30 + generation, itemRevision: item.itemId + '-' + generation }));
        if (change === 'order') items.reverse();
        if (change === 'replacement') {
          const id = 'new-' + round;
          items[1] = { ...items[1]!, itemId: id, sourceRowId: id, fhincd: 'PART-' + id, productNo: id };
        }
        const registeredFseibans = change === 'registration' ? [...board.registeredFseibans, '26-200' + round] : board.registeredFseibans;
        board = { ...board, items, registeredFseibans, seibanOrder: registeredFseibans,
          sourceRevision: 'refresh-' + generation, snapshotId: 'snapshot-' + generation };
        publish();
        if (change === 'filter') {
          const filter = screen.getByRole('button', { name: '前工程が済んだものだけ表示' });
          const before = filter.getAttribute('aria-pressed');
          fireEvent.click(filter);
          expect(filter.getAttribute('aria-pressed')).not.toBe(before);
        } else view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
        record();
      }
    }
    expect(generations).toHaveLength(16);
    for (let pass = 0; pass < 5; pass++) {
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
      collect();
    }
    const live = generations.map((refs, index) => ({ index,
      retained: Object.keys(refs).filter(key => refs[key]!.deref() !== undefined) }));
    expect(live.at(-1)!.retained).toContain('data');
    const previous = live.slice(0, -1).filter(entry => entry.retained.length);
    // Gantt callbacks made on mount may keep the first board. No board in between may stay, however many refreshes follow.
    // A lone bar can outlive its board while an animation still points at it.
    // The board drawn first (the latest state over the older drawing) still points at the drawing before it: one more, never a growing chain.
    expect(previous.filter(entry => entry.index !== 0 && entry.index < 13 && entry.retained.some(key => key !== 'bar'))).toEqual([]);
    view.unmount();
  });

  it('keeps page actions and chip inputs stable while updating render predicates only on their dependencies', () => {
    vi.spyOn(machineSignalApi, 'getMachineSignalResourceUptime').mockResolvedValue({ endDate: null, days: 30, resources: [] });
    const page = vi.spyOn(pageView, 'PlanningBoardPageView');
    const queue = vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue');
    const gantt = vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt');
    const completion = vi.spyOn(completionHook, 'usePlanningBoardCompletion');
    const props = () => page.mock.calls.at(-1)![0];
    const actions = () => {
      const p = props();
      const q = queue.mock.calls.at(-1)![0];
      const g = gantt.mock.calls.at(-1)![0];
      return [p.onOpenDrawer, p.toggleItem, p.toggleCompletion, p.mountActions, p.onArrivalChange, p.onFirstProcessArrivalChange,
        p.moveDueByDrag, p.moveResourceByDrag, p.reorderResourceByDrag, p.changeRank, p.openEditorForItem,
        p.writeQueue.enqueue, g.rememberResourceOrder, g.enqueueOverrides, q.refresh, q.refreshLoad, q.invalidateBoard, q.onStart,
        completion.mock.calls.at(-1)![0].applyArrival, mocks.processChips.mock.calls.at(-1)![0]];
    };
    const board = fixture();
    const publish = (ready: boolean) => mocks.snapshot.mockReturnValue({ data: { ...board }, hasStableData: ready,
      isLoading: false, isError: false, refetch: mocks.refetch });
    publish(true);
    const view = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const initial = actions();
    const first = props();
    initial.forEach(action => expect(action).toBeDefined());
    board.items = board.items.map(item => ({ ...item, requiredMinutes: 90 }));
    publish(true);
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    actions().forEach((action, index) => expect(action).toBe(initial[index]));
    expect(props().rankDisabled).toBe(first.rankDisabled);
    expect(props().canMoveResource).toBe(first.canMoveResource);
    const item = board.items[0]!;
    expect(first.rankDisabled(item)).toBe(false);
    expect(first.canMoveResource(item, '584')).toBe(true);
    board.resourceCategories = { ...board.resourceCategories, '584': 'cutting' };
    publish(false);
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(props().rankDisabled).not.toBe(first.rankDisabled);
    expect(props().rankDisabled(item)).toBe(true);
    expect(props().canMoveResource).not.toBe(first.canMoveResource);
    expect(props().canMoveResource(item, '584')).toBe(false);
  });

  it.each([{ mode: 'forward', pair: false }, { mode: 'forward', pair: true }, { mode: 'backward', pair: false }] as const)(
    'keeps the page and Gantt from re-rendering when the drawer opens or closes (mode=$mode, pair=$pair)', async ({ mode, pair }) => {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
      vi.setSystemTime(new Date('2026-11-05T08:00:00+09:00'));
      vi.spyOn(machineSignalApi, 'getMachineSignalResourceUptime').mockResolvedValue({ endDate: null, days: 30, resources: [] });
      const data = fixture();
      data.resources = ['021', '022'];
      data.resourceCategories = { '021': 'grinding', '022': 'grinding' };
      data.items.forEach((item, index) => { item.originalResourceCd = index % 2 ? '022' : '021'; item.originalDueDate = '2026-11-06'; });
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      localStorage.setItem('kiosk-planning-board-gantt-mode', JSON.stringify({ schemaVersion: 1, mode }));
      // ページの1台/2台表示は常に前向き。後ろ向きは通常表示で測る。
      if (mode === 'forward') localStorage.setItem('kiosk.planning-board.single-resource:site-1:grinding', JSON.stringify({ schemaVersion: 1, resourceCd: pair ? '021+022' : '021' }));
      ganttRowRenders.forward.length = 0;
      ganttRowRenders.backward.length = 0;
      render(<ProductionScheduleGrindingPlanningBoardPage />);
      // Flush startup query notifications and layout before taking the render baseline.
      await act(() => vi.advanceTimersByTimeAsync(32));
      const boards = screen.getAllByTestId('planning-board-gantt');
      expect(boards).toHaveLength(pair ? 2 : 1);
      expect(ganttRowRenders[mode].length).toBeGreaterThan(0);
      ganttRowRenders.forward.length = 0;
      ganttRowRenders.backward.length = 0;
      const sortedRenders = () => ({ forward: [...ganttRowRenders.forward].sort(), backward: [...ganttRowRenders.backward].sort() });
      const expectedRenders = { forward: [], backward: [] };
      mocks.snapshot.mockClear();
      fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
      expect(screen.getByRole('button', { name: '製番登録ペインを閉じる' })).toBeInTheDocument();
      expect(mocks.snapshot).not.toHaveBeenCalled();
      expect(sortedRenders()).toEqual(expectedRenders);
      ganttRowRenders.forward.length = 0;
      ganttRowRenders.backward.length = 0;
      mocks.snapshot.mockClear();
      fireEvent.click(screen.getByRole('button', { name: '製番登録ペインを閉じる' }));
      await act(() => vi.advanceTimersByTimeAsync(32));
      expect(screen.queryByRole('button', { name: '製番登録ペインを閉じる' })).not.toBeInTheDocument();
      expect(mocks.snapshot).not.toHaveBeenCalled();
      const currentBoards = screen.getAllByTestId('planning-board-gantt');
      expect(currentBoards).toHaveLength(boards.length);
      boards.forEach((board, index) => expect(currentBoards[index]).toBe(board));
      expect(sortedRenders()).toEqual(expectedRenders);
    }
  );

  it.each(['grinding', 'cutting'] as const)('dims unarrived %s bars, filters only list rows and retains special due/completed rows and ranks', (category) => {
    const data = fixture();
    data.category = category as typeof data.category;
    data.resourceCategories['305'] = category;
    data.items.forEach((item, index) => { item.alternateRank = index + 1; item.arrived = false; });
    data.items[0]!.arrived = true;
    data.items[2]!.specialDue = { kind: 'today', expiresAt: '2026-12-01T00:00:00Z' };
    data.items[3]!.isCompleted = true;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    if (category === 'cutting') {
      selectToolbarOption('工程', '切削');
    }
    expect(screen.getByTestId('planning-gantt-bar-a')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-gantt-bar-a')).not.toHaveClass('opacity-50');
    expect(screen.getByTestId('planning-gantt-bar-c')).toBeInTheDocument();
    openListView();
    expect(screen.queryByTestId('planning-board-item-b')).not.toBeInTheDocument();
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '部品aの個別指定' })).toHaveTextContent('2');
    expect(within(screen.getByTestId('planning-board-item-c')).getByRole('button', { name: '部品cの個別指定' })).toHaveTextContent('1');
    expect(screen.getByLabelText('今日中のアイテム件数')).toHaveTextContent('1件');
    fireEvent.click(within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方', exact: true }));
    expect(screen.getByTestId('planning-board-item-d')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-board-item-b')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '完了', exact: true }));
    expect(screen.getByTestId('planning-board-item-d')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '未完', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '前工程が済んだものだけ表示' }));
    expect(screen.getByTestId('planning-board-item-b')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    expect(screen.getByTestId('planning-gantt-bar-b')).not.toHaveClass('opacity-50');
  });

  it.each([true, false])('間の空いた順位は、隠れた棒も数えて詰めて出す(読み終わり: %s)', (isComplete) => {
    const data = fixture();
    data.items.forEach((item, index) => { item.alternateRank = [1, 511, 512, 513][index]!; item.arrived = index !== 1; });
    mocks.snapshot.mockReturnValue({ data, isComplete, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    expect(screen.queryByTestId('planning-board-item-b')).not.toBeInTheDocument();
    const rank = (id: string) => within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('button', { name: `部品${id}の個別指定` }).textContent;
    expect(rank('a')).toBe(isComplete ? '1' : '');
    expect(rank('c')).toBe(isComplete ? '3' : '');
  });

  it('records arrival from a grey queue card, shows the Gantt immediately, and allows cancellation', { timeout: 15_000 }, async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-06T00:00:00Z'));
    const data = fixture();
    data.items[1]!.arrived = false;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.arrival.mockResolvedValueOnce({ itemId: 'b', manualArrivalDate: '2026-11-06' })
      .mockResolvedValueOnce({ itemId: 'b', manualArrivalDate: null });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    fireEvent.pointerEnter(screen.getByTestId('planning-gantt-bar-a'), { pointerType: 'mouse' });
    const card = await screen.findByTestId('planning-forward-queue-card-b', undefined, { timeout: 3000 });
    expect(card).toHaveClass('border-slate-950', 'text-slate-500');
    const arrive = within(card).getByRole('button', { name: '着', exact: true });
    expect(arrive).toHaveClass('h-5');
    fireEvent.click(arrive);
    await waitFor(() => expect(mocks.arrival).toHaveBeenCalledWith({ itemId: 'b', itemRevision: 'revision-b', overrideVersion: 2, recorded: true }));
    await waitFor(() => expect(screen.getByTestId('planning-gantt-bar-b')).toBeInTheDocument());
    fireEvent.pointerEnter(screen.getByTestId('planning-gantt-bar-b'), { pointerType: 'mouse' });
    const arrived = await screen.findByTestId('planning-forward-queue-card-b', undefined, { timeout: 3000 });
    expect(arrived).not.toHaveClass('text-slate-500');
    fireEvent.click(within(arrived).getByRole('button', { name: '取消・手押1106', exact: true }));
    await waitFor(() => expect(mocks.arrival).toHaveBeenLastCalledWith({ itemId: 'b', itemRevision: 'revision-b', overrideVersion: 2, recorded: false }));
    await waitFor(() => expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument());
  });

  it('hides unarrived processes even in the focused chain', () => {
    const data = fixture();
    data.items[1] = { ...data.items[1]!, fseiban: data.items[0]!.fseiban, fhincd: data.items[0]!.fhincd,
      processOrder: '20', arrived: false };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    expect(screen.queryByTestId('planning-gantt-chain-badge-b')).not.toBeInTheDocument();
  });

  it.each(['納期順に並べる', '並べ替え'])('%s preserves hidden rank slots without duplicates and undo restores the full order', async (action) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-15T00:00:00Z'));
    const data = fixture();
    data.items.forEach((item, index) => {
      item.alternateRank = index + 1;
      item.originalDueDate = ['2026-10-20', '2026-10-10', '2026-10-18', '2026-10-16'][index]!;
    });
    data.items[1]!.arrived = false;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockImplementation(async (payload) => ({ sourceRevision: data.sourceRevision,
      items: payload.items.map((request: { itemId: string; overrideVersion: number }, index: number) => ({
        ...data.items.find((item) => item.itemId === request.itemId), alternateRank: index + 1,
        version: request.overrideVersion + 1, itemRevision: `saved-${request.itemId}`
      })) }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '遅れなし', exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: action }));
    if (action === '並べ替え') {
      expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
      expect(screen.getByRole('status', { name: '並べ替えの比較' })).toHaveTextContent('遅れ 0 → 0');
      fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    }
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1));
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].items.map((item: { itemId: string }) => item.itemId)).toEqual(['d', 'b', 'c', 'a']);
    await waitFor(() => expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeEnabled());
    openListView();
    fireEvent.click(screen.getByRole('button', { name: '前工程が済んだものだけ表示' }));
    const ranks = () => ['a', 'b', 'c', 'd'].map((id) => within(screen.getByTestId(`planning-board-item-${id}`))
      .getByRole('button', { name: `部品${id}の個別指定` }).textContent);
    expect(ranks()).toEqual(['4', '2', '3', '1']);
    expect(new Set(ranks()).size).toBe(4);
    fireEvent.click(screen.getByRole('button', { name: '前工程が済んだものだけ表示' }));
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(2));
    expect(mocks.resourceOrderBulk.mock.calls[1]![0].items.map((item: { itemId: string }) => item.itemId)).toEqual(['a', 'b', 'c', 'd']);
    fireEvent.click(screen.getByRole('button', { name: '前工程が済んだものだけ表示' }));
    expect(screen.getByRole('button', { name: '遅れ 1', exact: true })).toBeInTheDocument();
    openListView();
    await waitFor(() => expect(ranks()).toEqual(['1', '2', '3', '4']));
    expect(new Set(ranks()).size).toBe(4);
  });

  it('keeps previous rows mounted and locked while the completion filter is loading', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    const row = screen.getByTestId('planning-board-item-a');
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isFetching: true,
      isPlaceholderData: true, scopeReady: false, hasStableData: false, refetch: mocks.refetch });
    fireEvent.click(screen.getByRole('button', { name: '完了', exact: true }));
    expect(screen.getByTestId('planning-board-item-a')).toBe(row);
    expect(within(row).getByRole('checkbox')).toBeDisabled();
  });

  it('keeps resource scroll containers mounted when category changes', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    const row = screen.getByTestId('planning-board-item-a');
    const scroll = row.closest('[data-resource-scroll]')!;
    scroll.scrollTop = 120;
    selectToolbarOption('工程', '両方');
    expect(screen.getByTestId('planning-board-item-a').closest('[data-resource-scroll]')).toBe(scroll);
    expect(scroll.scrollTop).toBe(120);
  });

  it('skips layout and chip calculations for snapshot-only board/chips/minutes refetches and updates changed payloads', () => {
    localStorage.setItem('kiosk-planning-board-resource-chips', JSON.stringify({ schemaVersion: 1, enabled: true }));
    const gantt = vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt');
    const queue = vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue');
    const strips = vi.spyOn(chipStrips, 'layoutForwardRowChips');
    const layouts = vi.spyOn(indexedLayout, 'planningBoardIndexedLayout');
    const chips = vi.spyOn(chipData, 'buildPlanningBoardProcessChipsByPart');
    let board = fixture();
    let processChips = { chipsByPartKey: { ['26-1041\0PRODUCT-a\0PART-a']: [{ rowId: 'chip-a', resourceCd: '305', isCompleted: false }] } };
    let minutes = { rows: [{ fseiban: '26-1041', outsourceMarks: ['A'], memo: null, surfaceSendOutDates: [{ date: '2026-09-11', note: null }] }] };
    mocks.snapshot.mockImplementation(() => ({ data: board, isLoading: false, isError: false, refetch: mocks.refetch }));
    mocks.processChips.mockImplementation(() => ({ data: processChips, isError: false }));
    mocks.minutes.mockImplementation(() => ({ data: minutes }));
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(layouts).toHaveBeenCalled();
    expect(chips).toHaveBeenCalled();
    const previousGantt = gantt.mock.lastCall![0];
    const previousQueue = queue.mock.lastCall![0];
    layouts.mockClear(); chips.mockClear(); strips.mockClear();
    board = { ...structuredClone(board), snapshotId: 'same-content-new-snapshot' };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(layouts).not.toHaveBeenCalled(); expect(chips).not.toHaveBeenCalled(); expect(strips).not.toHaveBeenCalled();
    const nextGantt = gantt.mock.lastCall![0];
    expect(nextGantt.ganttItems).toBe(previousGantt.ganttItems);
    expect(nextGantt.visibleItems).toBe(previousGantt.visibleItems);
    expect(nextGantt.sortedItemsBySeiban).toBe(previousGantt.sortedItemsBySeiban);
    expect(nextGantt.data).toBe(previousGantt.data);
    expect(queue.mock.lastCall![0].items).toBe(previousQueue.items);
    expect(queue.mock.lastCall![0].order).toBe(previousQueue.order);
    processChips = structuredClone(processChips);
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(layouts).not.toHaveBeenCalled(); expect(chips).not.toHaveBeenCalled(); expect(strips).not.toHaveBeenCalled();
    minutes = structuredClone(minutes);
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(layouts).not.toHaveBeenCalled(); expect(chips).not.toHaveBeenCalled(); expect(strips).not.toHaveBeenCalled();
    board = { ...board, items: board.items.map((item, i) => i ? item : { ...item, requiredMinutes: item.requiredMinutes + 1 }) };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(layouts).toHaveBeenCalled(); expect(chips).not.toHaveBeenCalled(); expect(strips).toHaveBeenCalled();
    layouts.mockClear(); chips.mockClear(); strips.mockClear();
    const original = board.items;
    board = { ...board, items: board.items.map((item, i) => i ? item : { ...item, fhincd: `${item.fhincd}-moved` }) };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(layouts).toHaveBeenCalled(); expect(chips).toHaveBeenCalled();
    board = { ...board, items: original };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    const shown = layouts.mock.results.at(-1)!.value.layout;
    layouts.mockClear(); chips.mockClear(); strips.mockClear();
    processChips = { chipsByPartKey: { ...processChips.chipsByPartKey,
      ['26-1041\0PRODUCT-a\0PART-a']: [{ rowId: 'chip-a', resourceCd: 'CHANGED', isCompleted: false }] } };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(chips).toHaveBeenCalledTimes(1);
    expect(strips).toHaveBeenCalled();
    expect(chips.mock.calls[0]![1]).toBe(processChips.chipsByPartKey);
    expect(layouts).not.toHaveBeenCalled();
    chips.mockClear();
    board = { ...board, items: [...board.items].reverse() };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    // The bars keep their own order, and the chips only depend on which parts are shown.
    for (const { value } of layouts.mock.results) expect(value.layout).toBe(shown);
    expect(chips).not.toHaveBeenCalled();
  });

  it('provides loaded part chips and hides them after a chip fetch error without breaking the board', () => {
    const data = { chipsByPartKey: { ['26-1041\0PRODUCT-a\0PART-a']: [{ rowId: 'chip-a', resourceCd: 'CHIP-305', isCompleted: true }] } };
    mocks.processChips.mockReturnValue({ data, isError: false });
    const page = renderSeibanBoard();
    expect(mocks.processChips).toHaveBeenLastCalledWith(fixture().items.map(({ fseiban, productNo, fhincd }) => ({ fseiban, productNo, fhincd })), 'both', true, 'mishima');
    expect(within(screen.getByTestId('planning-board-item-a')).getByText('CHIP-305')).toBeVisible();
    mocks.processChips.mockReturnValue({ data, isError: true });
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.queryByText('CHIP-305')).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-board-item-a')).toBeVisible();
  });

  it('completes the source row, removes its selection and undoes from the notice', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    const row = screen.getByTestId('planning-board-item-a');
    fireEvent.click(within(row).getByRole('checkbox'));
    fireEvent.click(within(row).getByRole('button', { name: '完了にする' }));
    await waitFor(() => expect(mocks.completion).toHaveBeenCalledWith({ laneCategory: 'grinding', rowId: 'source-a', intent: 'complete' }));
    expect(await screen.findByText('完了にしました')).toBeVisible();
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['kiosk-grinding-planning-board'], predicate: expect.any(Function), refetchType: 'none'
    });
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('checkbox')).not.toBeChecked();
    await waitFor(() => expect(mocks.completion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', rowId: 'source-a', intent: 'incomplete' }));
    expect(screen.queryByText('完了にしました')).not.toBeInTheDocument();
  });

  it('clears saved completion after two snapshot-only disagreeing GETs', async () => {
    let data = fixture();
    mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
    const page = renderSeibanBoard();
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
    await screen.findByText('完了にしました');
    await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    data = { ...structuredClone(data), snapshotId: 'disagreeing-1' };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    data = { ...structuredClone(data), snapshotId: 'disagreeing-2' };
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-board-item-a')).toBeInTheDocument();
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' })).toBeEnabled();
  });

  describe('completion revision compatibility', () => {
    beforeEach(() => {
      vi.spyOn(machineSignalApi, 'getMachineSignalResourceUptime').mockResolvedValue({ endDate: null, days: 30, resources: [] });
    });
    it.each(['rank', 'resource'])('uses an acknowledged row revision after completion for the next %s write', async (operation) => {
      let data = fixture();
      mocks.snapshot.mockImplementation(() => ({ data, isLoading: false, isError: false, refetch: mocks.refetch }));
      const view = renderSeibanBoard();
      // Keep the row visible after completing it.
      fireEvent.click(within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方', exact: true }));
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了にしました');
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      // Undo retains the completion overlay while subsequent writes acknowledge a newer revision.
      fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
      await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(2));
      chooseResourceRank('部品a', 1);
      await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(1));
      // A GET can acknowledge the rank while still carrying the earlier completion state.
      data = { ...data, snapshotId: 'rank-ack', items: data.items.map((item) => item.itemId === 'a'
        ? { ...item, version: 3, itemRevision: 'revision-a-after-rank-3', alternateRank: 1, isCompleted: true, completionSource: 'manual' } : item) };
      view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      if (operation === 'rank') {
        chooseResourceRank('部品a', 2);
        await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(2));
        expect(mocks.rank.mock.calls[1]?.[0]).toMatchObject({ itemId: 'a', itemRevision: 'revision-a-after-rank-3', overrideVersion: 3 });
      } else {
        fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '資源CD 305を変更' }));
        const editor = screen.getByRole('dialog', { name: '一括変更' });
        fireEvent.click(within(editor).getByRole('button', { name: '資源CD 584へ変更' }));
        fireEvent.click(within(editor).getByRole('button', { name: '適用' }));
        await waitFor(() => expect(mocks.overrides).toHaveBeenCalled());
        expect(mocks.overrides.mock.calls[0]?.[0].items[0]).toMatchObject({ itemId: 'a', itemRevision: 'revision-a-after-rank-3', overrideVersion: 3 });
      }
    });
    it('sends the mount the screen showed when the editor moves a bar to another machine', async () => {
      mocks.snapshot.mockImplementation(() => ({ data: fixture(), isLoading: false, isError: false, refetch: mocks.refetch }));
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '資源CD 305を変更' }));
      const editor = screen.getByRole('dialog', { name: '一括変更' });
      fireEvent.click(within(editor).getByRole('button', { name: '資源CD 584へ変更' }));
      fireEvent.click(within(editor).getByRole('button', { name: '適用' }));
      await waitFor(() => expect(mocks.overrides).toHaveBeenCalled());
      expect(mocks.overrides.mock.calls[0]?.[0].items[0]).toMatchObject({ itemId: 'a', resourceCd: '584', expectedMountedResourceCd: null });
    });
    it('queues unrelated completion and applies a requested status change after the writes', async () => {
      let finish!: (value: unknown) => void;
      mocks.rank.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      mocks.refetch.mockImplementation(() => new Promise(() => {}));
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      chooseResourceRank('部品b', 1);
      await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(1));
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
      const all = within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方' });
      fireEvent.click(all);
      expect(all).toHaveAttribute('aria-pressed', 'false');
      expect(mocks.completion).not.toHaveBeenCalled();
      await act(async () => { finish({ sourceRevision: 'board-2', itemRevision: 'rank-saved', overrideVersion: 1 }); });
      await waitFor(() => expect(mocks.completion).toHaveBeenCalledExactlyOnceWith({ laneCategory: 'grinding', rowId: 'source-a', intent: 'complete' }));
      expect(all).toHaveAttribute('aria-pressed', 'true');
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
    });
    it('treats an ordinary row completion 409 as a toast and keeps ordering editable', async () => {
      mocks.completion.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409 } });
      renderSeibanBoard();
      fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
      await screen.findByText('完了状態を保存できませんでした。時間をおいて再試行してください。');
      expect(mocks.refetch).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
      chooseResourceRank('部品b', 1);
      await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(1));
    });
  });
  it('replaces the undo notice and expires it five seconds after the latest completion', async () => {
    vi.useFakeTimers();
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    const complete = async (id: string) => {
      await act(async () => {
        fireEvent.click(within(screen.getByTestId(`planning-board-item-${id}`)).getByRole('button', { name: '完了にする' }));
      });
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    };
    await complete('a');
    expect(screen.getByText('完了にしました')).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await complete('b');
    expect(screen.getAllByText('完了にしました')).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(4999); });
    expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeVisible();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.queryByText('完了にしました')).not.toBeInTheDocument();
    await complete('c');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' })); });
    expect(mocks.completion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', rowId: 'source-c', intent: 'incomplete' });
    page.unmount();
  });

  it('updates completion immediately, locks only that button and reverts on rejection', async () => {
    let reject!: (error: Error) => void;
    mocks.completion.mockImplementation(() => new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    fireEvent.click(within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方', exact: true }));
    const row = screen.getByTestId('planning-board-item-a');
    fireEvent.click(within(row).getByRole('button', { name: '完了にする' }));
    const completed = within(row).getByRole('button', { name: '未完了に戻す' });
    expect(completed).toHaveClass('border-slate-400');
    expect(completed).toBeDisabled();
    fireEvent.click(completed);
    const otherRow = screen.getByTestId('planning-board-item-b');
    expect(within(otherRow).getByRole('button', { name: '完了にする' })).toBeEnabled();
    expect(within(otherRow).getByRole('button', { name: '部品bの個別指定' })).toBeEnabled();
    expect(within(otherRow).getByRole('button', { name: '資源CD 305を変更' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '未完', exact: true })).toBeEnabled();
    await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(1));
    await act(async () => reject(new Error('completion failed')));
    expect(within(row).getByRole('button', { name: '完了にする' })).toBeEnabled();
    expect(await screen.findByText('完了状態を保存できませんでした。時間をおいて再試行してください。')).toBeVisible();
    expect(screen.queryByText('完了にしました')).not.toBeInTheDocument();
  });

  it('hides a newly completed row immediately in the incomplete filter and restores it on failure', async () => {
    let reject!: (error: Error) => void;
    mocks.completion.mockImplementation(() => new Promise((_resolve, rejectPromise) => { reject = rejectPromise; }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.completion).toHaveBeenCalledTimes(1));
    await act(async () => reject(new Error('completion failed')));
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' })).toBeEnabled();
  });

  it('hides a manually completed row instantly when undoing in the complete filter', async () => {
    const data = fixture();
    Object.assign(data.items[0]!, { isCompleted: true, completionSource: 'manual' });
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    let resolve!: (value: unknown) => void;
    mocks.completion.mockImplementationOnce(() => new Promise((resolvePromise) => { resolve = resolvePromise; }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    fireEvent.click(screen.getByRole('button', { name: '完了', exact: true }));
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '未完了に戻す' }));
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.completion).toHaveBeenCalledWith({ laneCategory: 'grinding', rowId: 'source-a', intent: 'incomplete' }));
    await act(async () => resolve({}));
  });

  it('restores a row instantly on undo after the server omitted it from the incomplete filter', async () => {
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
    await screen.findByText('完了にしました');
    const refreshed = fixture();
    refreshed.items = refreshed.items.filter((item) => item.itemId !== 'a');
    mocks.snapshot.mockReturnValue({ data: refreshed, isLoading: false, isError: false, refetch: mocks.refetch });
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    let resolve!: (value: unknown) => void;
    mocks.completion.mockImplementationOnce(() => new Promise((resolvePromise) => { resolve = resolvePromise; }));
    fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' })).toBeDisabled();
    await waitFor(() => expect(mocks.completion).toHaveBeenLastCalledWith({ laneCategory: 'grinding', rowId: 'source-a', intent: 'incomplete' }));
    await act(async () => resolve({}));
  });

  it('keeps the overlay until a matching refresh, then allows import completion to take over', async () => {
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    fireEvent.click(within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方', exact: true }));
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' }));
    await screen.findByText('完了にしました');
    let snapshotNumber = 1;
    const refresh = (isCompleted: boolean, completionSource: GrindingPlanningBoardItem['completionSource']) => {
      const data = fixture();
      data.snapshotId = `snapshot-${++snapshotNumber}`;
      Object.assign(data.items[0]!, { isCompleted, completionSource });
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    };
    refresh(false, null);
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '未完了に戻す' })).toBeEnabled();
    refresh(true, 'manual');
    refresh(false, null);
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '完了にする' })).toBeEnabled();
    refresh(true, 'import');
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '取込で完了' })).toBeDisabled();
  });

  it('scans a visible order, enables Gantt colors and shares shelf focus, including Escape and mode reset', () => {
    const data = fixture();
    data.items[0]!.productNo = '1234567890';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '製番ごとに色分け' }));
    expect(screen.getByRole('button', { name: '製番ごとに色分け' })).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('1234567890');
    expect(screen.queryByRole('dialog', { name: '製造オーダー番号を読み取る' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '製番ごとに色分け' })).toHaveAttribute('aria-pressed', 'true');
    const shelf = screen.getByRole('group', { name: '製番の棚' });
    const seiban = within(shelf).getByRole('button', { name: '26-1041', exact: true });
    expect(seiban).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveClass('ring-[3px]', 'ring-white');
    expect(screen.getByText('1234567890 → 製番 26-1041')).toHaveAttribute('role', 'status');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(seiban).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('planning-gantt-bar-a')).not.toHaveClass('ring-white');
    fireEvent.click(seiban);
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveClass('ring-[3px]', 'ring-white');
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    expect(screen.queryByRole('button', { name: '目立たせるのをやめる' })).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-board-item-a')).not.toHaveClass('ring-white');
  });

  it.each([
    { selection: '021', resources: ['021', '022', '305'], visible: ['a'], hidden: ['b', 'c'] },
    { selection: '021+022', resources: ['021', '022', '305'], visible: ['a', 'b'], hidden: ['c'] },
    { selection: '021+022', resources: ['021', '022', '021+022'], visible: ['c'], hidden: ['a', 'b'] }
  ])('scans only rendered Gantt lanes for $selection in $resources', ({ selection, resources, visible, hidden }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-05T08:00:00+09:00'));
    const data = fixture();
    data.resources = resources;
    data.resourceCategories = Object.fromEntries(resources.map((resource) => [resource, 'grinding']));
    data.items = data.items.slice(0, 3).map((item, index) => ({ ...item, originalResourceCd: resources[index]!,
      productNo: String(index + 1).padStart(10, '0'), originalDueDate: '2026-11-06' }));
    localStorage.setItem('kiosk.planning-board.single-resource:site-1:grinding', JSON.stringify({ schemaVersion: 1, resourceCd: selection }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const color = screen.getByRole('button', { name: '製番ごとに色分け' });
    if (color.getAttribute('aria-pressed') === 'true') fireEvent.click(color);
    const scanner = screen.getByRole('button', { name: '移動票で製番を探す' });
    fireEvent.click(scanner);
    for (const id of hidden) {
      const item = data.items.find((entry) => entry.itemId === id)!;
      expect(screen.queryByTestId(`planning-gantt-bar-${id}`)).not.toBeInTheDocument();
      scanOrder(item.productNo);
      expect(screen.getByRole('alert')).toHaveTextContent(`${item.productNo} の棒は現在の表示にありません（資源CD ${item.originalResourceCd}）。`);
      expect(scanner).toHaveAttribute('aria-pressed', 'true');
      expect(color).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByText(`${item.productNo} → 製番 ${item.fseiban}`)).not.toBeInTheDocument();
    }
    for (const id of visible) {
      const item = data.items.find((entry) => entry.itemId === id)!;
      if (scanner.getAttribute('aria-pressed') === 'false') fireEvent.click(scanner);
      scanOrder(item.productNo);
      expect(scanner).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getByTestId(`planning-gantt-bar-${id}`)).toHaveClass('ring-white');
      expect(screen.getByText(`${item.productNo} → 製番 ${item.fseiban}`)).toHaveAttribute('role', 'status');
    }
  });

  it.each(['up', 'down', 'clear'])('limits the drawer action %s to visible seibans on the selected resource', async action => {
    const base = fixture();
    const order = ['26-1041', '26-1042', '26-1043'];
    const data = { ...base, category: 'cutting', resources: ['021', '099'], registeredFseibans: order, seibanOrder: order,
      items: order.map((fseiban, index) => ({ ...base.items[index]!, fseiban, originalResourceCd: index === 1 ? '021' : '099' })) };
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category: 'cutting' }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const swapped = ['26-1043', '26-1042', '26-1041'];
    mocks.order.mockResolvedValueOnce({ sourceRevision: 'next', seibanOrder: swapped, uncheckedFseibans: [] });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = within(screen.getByRole('dialog', { name: '製番登録' }));
    fireEvent.click(drawer.getByRole('button', { name: '資源' }));
    fireEvent.click(within(screen.getByRole('group', { name: '資源CD' })).getByRole('button', { name: '099' }));
    expect(drawer.queryByRole('button', { name: '製番26-1042を上へ' })).toBeNull();
    expect(drawer.getByRole('button', { name: '製番26-1041を上へ' })).toBeDisabled();
    expect(drawer.getByRole('button', { name: '製番26-1043を下へ' })).toBeDisabled();
    const name = action === 'clear' ? '全て解除' : action === 'up' ? '製番26-1043を上へ' : '製番26-1041を下へ';
    fireEvent.click(drawer.getByRole('button', { name }));
    if (action === 'clear') {
      await waitFor(() => expect(mocks.checks).toHaveBeenCalledWith(expect.objectContaining({ uncheckedFseibans: ['26-1041', '26-1043'] })));
    } else {
      await waitFor(() => expect(mocks.order).toHaveBeenCalledWith(expect.objectContaining({ process: 'cutting', fseibans: swapped })));
    }
  });

  it('shares cutting resource selection with the drawer and persists an alternate delta independently', async () => {
    const base = fixture();
    const data = { ...base, category: 'cutting', resources: ['021', '099'], uncheckedFseibans: ['26-1042'],
      items: base.items.map(item => ({ ...item, kind: 'piece', unitRequiredMinutes: 10, originalResourceCd: item.itemId === 'a' ? '099' : '021' })) };
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category: 'cutting' }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const key = JSON.stringify(['26-1041', 'PART-a', 'PRODUCT-a', '099']);
    mocks.checks.mockResolvedValueOnce({ sourceRevision: 'next', uncheckedFseibans: ['26-1042'], alternatePartKeys: [key] });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '1台', exact: true }));
    fireEvent.click(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '099' }));
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = within(screen.getByRole('dialog', { name: '製番登録' }));
    expect(drawer.getByRole('button', { name: '資源' })).toHaveTextContent('099');
    fireEvent.click(drawer.getByRole('button', { name: '交互' }));
    const check = drawer.getByRole('checkbox', { name: '製番26-1041を交互' });
    fireEvent.click(check);
    await waitFor(() => expect(mocks.checks).toHaveBeenCalledWith({
      process: 'cutting', sourceRevision: 'board-1', uncheckedFseibans: ['26-1042'], alternateChange: { keys: [key], checked: true,
        rows: { '26-1041': [key, JSON.stringify(['26-1041', 'PART-b', 'PRODUCT-b', '021'])] } }
    }));
    expect(check).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(drawer.getByRole('button', { name: '資源' }));
    fireEvent.click(within(screen.getByRole('group', { name: '資源CD' })).getByRole('button', { name: '021' }));
    expect(screen.getByRole('button', { name: '099+021 2台表示をやめる' })).toBeInTheDocument();
  });

  it('scans only entered bars in the entered-only cutting Gantt', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-05T08:00:00+09:00'));
    const data = { ...fixture(), category: 'cutting', enteredOrderSupported: true, resources: ['021', '022'] };
    data.resourceCategories = { '021': 'cutting', '022': 'cutting' };
    data.items = data.items.map((item, index) => ({ ...item, originalResourceCd: index % 2 === 0 ? '021' : '022',
      entered: index === 0, productNo: String(index + 1).padStart(10, '0'), originalDueDate: '2026-11-06' }));
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category: 'cutting' }));
    localStorage.setItem('kiosk.planning-board.single-resource:site-1:cutting', JSON.stringify({ schemaVersion: 1, resourceCd: '021+022' }));
    localStorage.setItem('kiosk-planning-board-entered-view', JSON.stringify({ schemaVersion: 1, only: true }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('0000000002');
    expect(screen.getByRole('alert')).toHaveTextContent('0000000002 の棒はこのガントにありません。');
    scanOrder('0000000001');
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveClass('ring-white');
    expect(screen.getByText('0000000001 → 製番 26-1041')).toHaveAttribute('role', 'status');
  });

  it('scans only rows in the focused seiban list', () => {
    const data = fixture();
    data.items[0]!.productNo = '1234567890';
    data.items[2]!.productNo = '0987654321';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '製番26-1041を広げる' }));
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('0987654321');
    expect(screen.getByRole('alert')).toHaveTextContent('0987654321 の行はこの画面にありません。');
    scanOrder('1234567890');
    expect(screen.getByTestId('planning-board-seiban-26-1041')).toHaveClass('ring-white');
    expect(screen.getByText('1234567890 → 製番 26-1041')).toHaveAttribute('role', 'status');
  });

  it('does not find orders absent from the list or bars absent from the current Gantt', () => {
    const data = fixture();
    data.items[0]!.productNo = '1234567890';
    data.items[0]!.originalDueDate = null as unknown as string;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('12345');
    expect(screen.getByRole('alert')).toHaveTextContent('製造オーダー番号は数字10桁です（読取値: 12345）。読み直してください。');
    scanOrder('9999999999');
    expect(screen.getByRole('alert')).toHaveTextContent('9999999999 の行はこの画面にありません。');
    fireEvent.click(screen.getByRole('button', { name: '閉じる', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '納期から', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('1234567890');
    expect(screen.getByRole('alert')).toHaveTextContent('1234567890 の棒はこのガントにありません。');
    expect(screen.getByRole('button', { name: '移動票で製番を探す' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '製造オーダー番号を読み取る' })).not.toBeInTheDocument();
  });

  it('highlights resource rows, scrolls each resource at 70% zoom and clears via chip, Escape or Gantt toggle', () => {
    const data = fixture();
    data.items[0]!.productNo = '1234567890';
    data.items[1]!.originalResourceCd = '584';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    const getStyle = window.getComputedStyle;
    const computed = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo);
      if (element === document.documentElement) style.zoom = '0.7';
      return style;
    });
    const rects = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return { top: this.dataset.seibanFocused === 'true' ? 210 : 70, left: 0, bottom: 100, width: 200, height: 30 } as DOMRect;
    });
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('1234567890');
    expect(screen.getByTestId('planning-board-item-a')).toHaveClass('ring-2', 'ring-white');
    expect(screen.getByTestId('planning-board-item-b')).toHaveClass('ring-white');
    expect(screen.getByTestId('planning-board-item-c')).toHaveClass('opacity-25');
    document.querySelectorAll<HTMLElement>('[data-resource-scroll]').forEach((scroll) => expect(scroll.scrollTop).toBe(200));
    document.querySelectorAll<HTMLElement>('[data-resource-scroll]').forEach((scroll) => { scroll.scrollTop = 0; });
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('1234567890');
    document.querySelectorAll<HTMLElement>('[data-resource-scroll]').forEach((scroll) => expect(scroll.scrollTop).toBe(200));
    rects.mockRestore();
    computed.mockRestore();
    fireEvent.click(screen.getByRole('button', { name: '目立たせるのをやめる' }));
    expect(screen.getByTestId('planning-board-item-a')).not.toHaveClass('ring-white');
    expect(screen.getByTestId('planning-board-item-c')).not.toHaveClass('opacity-25');
    for (const clear of ['escape', 'gantt']) {
      fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
      scanOrder('1234567890');
      if (clear === 'escape') fireEvent.keyDown(document, { key: 'Escape' });
      else fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
      expect(screen.queryByRole('button', { name: '目立たせるのをやめる' })).not.toBeInTheDocument();
    }
    expect(screen.getByTestId('planning-gantt-bar-a')).not.toHaveClass('ring-white');
  });

  it('opens and scrolls the scanned seiban pane and dismisses the notice after two seconds', () => {
    const data = fixture();
    data.items[0]!.productNo = '1234567890';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '製番26-1041の明細を閉じる' }));
    const pane = screen.getByTestId('planning-board-seiban-26-1041');
    const scroll = vi.fn();
    pane.scrollIntoView = scroll;
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: '移動票で製番を探す' }));
    scanOrder('1234567890');
    expect(pane).toHaveClass('ring-2', 'ring-white');
    expect(screen.getByRole('button', { name: '製番26-1041の明細を閉じる' })).toHaveAttribute('aria-expanded', 'true');
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(screen.getByText('1234567890 → 製番 26-1041')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.queryByText('1234567890 → 製番 26-1041')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '目立たせるのをやめる' }));
    expect(pane).not.toHaveClass('ring-white');
  });

  it('toggles large-screen display, restores it on return and clears zoom when leaving the page', () => {
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const toggle = screen.getByRole('button', { name: '50インチ表示' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.style.zoom).toBe('0.7');
    page.unmount();
    expect(document.documentElement.style.zoom).toBe('');
    const returned = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const restored = screen.getByRole('button', { name: '50インチ表示' });
    expect(restored).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement.style.zoom).toBe('0.7');
    fireEvent.click(restored);
    expect(restored).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement.style.zoom).toBe('');
    returned.unmount();
  });

  it.each(['editor', 'drawer'])('preserves the open %s and selection when capabilities arrive late', async (panel) => {
    const cacheKey = `kiosk.planning-board.offline-enabled:${getResolvedClientKey() ?? ''}`;
    localStorage.removeItem(cacheKey);
    let enableOffline!: () => void;
    const capabilities = new Promise((resolve) => {
      enableOffline = () => resolve({ status: 200, data: { planningBoardOfflineEnabled: true } });
    });
    const get = vi.spyOn(api, 'get').mockImplementation(async (url) => {
      if (url === '/mobile-placement/client-capabilities') return capabilities;
      if (url.endsWith('/arrival-revision')) return { status: 200, data: { revision: 'arrival-1' } };
      return { status: 200, data: {
        dailyHoursByResource: {}, runsThroughBreaksResources: [], load: [], resources: [],
        rows: [], values: [], ownSourceResourceCds: [], candidates: [], ...(url.endsWith('/grinding-planning-board') && fixture())
      }, headers: {} };
    });
    const post = vi.spyOn(api, 'post').mockImplementation(async (url, body) => ({ status: 200, headers: {}, data: url.endsWith('/changes')
      ? changesFixture(fixture(), body as GrindingPlanningBoardChangesRequest) : { chipsByPartKey: {} } }));
    try {
      renderSeibanBoard();
      const row = screen.getByTestId('planning-board-item-a');
      fireEvent.click(within(row).getByRole('checkbox'));
      if (panel === 'editor') fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
      else fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
      const dialog = screen.getByRole('dialog');

      await act(async () => { enableOffline(); });
      await waitFor(() => expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ enabled: false })));
      await waitFor(() => expect(post).toHaveBeenCalledWith(expect.stringMatching(/grinding-planning-board\/changes$/), expect.anything(), expect.anything()));
      expect(screen.getByRole('dialog')).toBe(dialog);
      expect(within(screen.getByTestId('planning-board-item-a')).getByRole('checkbox', { hidden: true })).toBeChecked();
    } finally {
      localStorage.removeItem(cacheKey);
      get.mockRestore();
      post.mockRestore();
    }
  });

  it('follows plant changes and removal in another tab', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const key = 'kiosk-plant';
    localStorage.setItem(key, JSON.stringify({ schemaVersion: 1, plant: 'sendai' }));
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
    expect(screen.getByRole('button', { name: '仙台' })).toBeInTheDocument();
    localStorage.removeItem(key);
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });
    expect(screen.getByRole('button', { name: '三島' })).toBeInTheDocument();
  });

  it.each([null, '{broken', '{"schemaVersion":1,"plant":"both"}'])('defaults to Mishima and restores Sendai after remount (stored=%s)', saved => {
    const key = 'kiosk-plant';
    if (saved) localStorage.setItem(key, saved);
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const button = screen.getByRole('button', { name: '三島' });
    expect(button.previousElementSibling).toHaveAccessibleName('製番登録ペインを開く');
    expect(screen.queryByRole('button', { name: '仙台' })).toBeNull();
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ plant: 'mishima' }), expect.anything());
    fireEvent.click(button);
    expect(button).toHaveAccessibleName('仙台');
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ schemaVersion: 1, plant: 'sendai' });
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ plant: 'sendai' }), expect.anything());
    expect(mocks.load).toHaveBeenLastCalledWith('grinding', 'both', true, 'sendai');
    expect(mocks.candidates).toHaveBeenLastCalledWith(expect.objectContaining({ plant: 'sendai' }), expect.anything());
    page.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '仙台' }));
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ schemaVersion: 1, plant: 'mishima' });
  });

  it('persists schedule source, scopes board/load/chips and keeps the full registration count', () => {
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '区分' })).toHaveTextContent('一般・D社');
    for (const [scheduleSource, option, closed] of [['general', '一般', '一般'], ['dCompany', 'D社', 'D社'], ['both', '両方', '一般・D社']] as const) {
      selectToolbarOption('区分', option);
      expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ scheduleSource }), expect.anything());
      expect(mocks.load).toHaveBeenLastCalledWith('grinding', scheduleSource, true, 'mishima');
      expect(mocks.processChips).toHaveBeenLastCalledWith(expect.any(Array), scheduleSource, true, 'mishima');
      expect(screen.getByRole('button', { name: '区分' })).toHaveTextContent(closed);
      expect(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]).toHaveTextContent('2');
    }
    selectToolbarOption('区分', 'D社');
    page.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '区分' })).toHaveTextContent('D社');
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ scheduleSource: 'dCompany' }), expect.anything());
  });

  it.each(['success', 'error'])('hides the previous Gantt while changing category until %s', (outcome) => {
    const data = fixture();
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-gantt-bar-a')).toBeVisible();
    const pending = { data, isLoading: false, isPlaceholderData: true, scopeReady: false, refetch: mocks.refetch };
    mocks.snapshot.mockReturnValue({ ...pending, isError: false });
    selectToolbarOption('工程', '切削');
    const hidden = screen.getByTestId('planning-gantt-bar-a').closest('[inert]');
    expect(hidden).toHaveAttribute('aria-hidden', 'true');
    expect(hidden).toHaveStyle({ visibility: 'hidden', pointerEvents: 'none' });
    expect(screen.queryByRole('button', { name: /部品a 工順/ })).toBeNull();
    expect(screen.getByTestId('planning-empty-lanes').querySelectorAll('.animate-spin')).toHaveLength(2);
    expect(screen.getByTestId('planning-gantt-bar-a')).not.toBeVisible();

    const next = { ...data, category: 'cutting', items: [{ ...data.items[0]!, itemId: 'new' }],
      resourceCategories: { '305': 'cutting', '584': 'cutting' } };
    mocks.snapshot.mockReturnValue(outcome === 'error' ? { ...pending, isError: true }
      : { data: next, isLoading: false, isError: false, refetch: mocks.refetch });
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    const arrived = () => {
      expect(screen.queryByTestId('planning-empty-lanes')).toBeNull();
      expect(screen.queryByText('一覧を読み込めませんでした。')).toBeNull();
      expect(screen.getByTestId('planning-gantt-bar-new')).toBeVisible();
      expect(screen.queryByTestId('planning-gantt-bar-a')).toBeNull();
    };
    if (outcome === 'success') return arrived();
    const failed = () => {
      expect(screen.getByTestId('planning-empty-lanes').querySelectorAll('.animate-spin')).toHaveLength(2);
      expect(screen.getByText('一覧を読み込めませんでした。')).toBeVisible();
      expect(screen.getByText('一覧を読み込めませんでした。').closest('[aria-hidden="true"]')).toBeNull();
      expect(screen.getByTestId('planning-gantt-bar-a')).not.toBeVisible();
    };
    failed();
    // A reread clears isError for a while; the mark and the message stay.
    mocks.snapshot.mockReturnValue({ ...pending, isError: false });
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    failed();
    mocks.snapshot.mockReturnValue({ data: next, isLoading: false, isError: false, refetch: mocks.refetch });
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    arrived();
  });

  it.each(['category', 'progress'])('drops the failed switch message when another %s is chosen', (choice) => {
    const data = fixture();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const pending = { data, isLoading: false, isPlaceholderData: true, scopeReady: false, refetch: mocks.refetch };
    mocks.snapshot.mockImplementation((params: { category: string; completionFilter: string }) => ({ ...pending, isError: params.category === 'cutting' && params.completionFilter === 'incomplete' }));
    selectToolbarOption('工程', '切削');
    expect(screen.getByText('一覧を読み込めませんでした。')).toBeVisible();
    if (choice === 'category') selectToolbarOption('工程', '両方');
    else fireEvent.click(within(screen.getByRole('group', { name: '進捗' })).getByRole('button', { name: '両方', exact: true }));
    expect(screen.queryByText('一覧を読み込めませんでした。')).toBeNull();
    expect(screen.getByTestId('planning-empty-lanes')).toBeInTheDocument();
  });

  it('lengthens the reread wait while a category switch keeps failing', async () => {
    const data = fixture();
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const pending = { data, isLoading: false, isPlaceholderData: true, scopeReady: false, refetch: mocks.refetch };
    const board = (isError: boolean) => {
      mocks.snapshot.mockReturnValue({ ...pending, isError });
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    };
    mocks.snapshot.mockReturnValue({ ...pending, isError: false });
    selectToolbarOption('工程', '切削');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      mocks.refetch.mockResolvedValue({ isError: true });
      board(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
      board(false);
      board(true);
      await act(async () => { await vi.advanceTimersByTimeAsync(3999); });
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(mocks.refetch).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('読み直し中に表示が切り替わって捨てた操作は、切り替えのためと知らせて残す', async () => {
    const original = writeQueueHook.usePlanningBoardWriteQueue;
    let queue!: ReturnType<typeof original>, suffix = '';
    const spy = vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue')
      .mockImplementation(options => { queue = original({ ...options, scope: options.scope + suffix }); return queue; });
    mocks.refetch.mockImplementation(() => new Promise(() => undefined));
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const write = { label: '順位', itemIds: ['a'], seibans: ['26-1041'], apply: <T,>(display: T) => display, save: () => new Promise<never>(() => undefined) };
    await act(async () => { queue.enqueue(write); queue.enqueue({ ...write, itemIds: ['b'] }); void queue.recoverConflict(); });
    suffix = ':switched';
    await act(async () => page.rerender(<ProductionScheduleGrindingPlanningBoardPage />));
    expect(screen.getByRole('status')).toHaveTextContent('表示を切り替えたため保存しませんでした');
    spy.mockRestore();
  });

  it('restores the selected category when the page is remounted', () => {
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '工程', exact: true })).toHaveTextContent('研削');
    selectToolbarOption('工程', '切削');
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'cutting' }), expect.anything());
    page.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '工程', exact: true })).toHaveTextContent('切削');
    expect(screen.queryByRole('group', { name: '工程' })).not.toBeInTheDocument();
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'cutting' }), expect.anything());
  });

  it('keeps selections scoped to the all category and restores each scope', () => {
    renderSeibanBoard();
    selectAllBoardItems();
    expect(screen.getByText('4件')).toBeInTheDocument();
    selectToolbarOption('工程', '両方');
    expect(mocks.snapshot).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'all' }), expect.anything());
    expect(mocks.load).toHaveBeenLastCalledWith('all', 'both', true, 'mishima');
    expect(mocks.candidates).toHaveBeenLastCalledWith(expect.objectContaining({ category: 'all' }), expect.anything());
    expect(screen.getByRole('button', { name: '一括変更' })).toBeDisabled();
    selectToolbarOption('工程', '研削');
    expect(screen.getByText('4件')).toBeInTheDocument();
  });

  it('filters editor targets by original category and disables mixed bulk resource changes', () => {
    const data = fixture();
    data.resources = ['100', '305', '584'];
    data.resourceCategories['100'] = 'cutting';
    data.items[1]!.originalResourceCd = '100';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    selectToolbarOption('工程', '両方');
    fireEvent.click(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '資源CD 305を変更' }));
    let dialog = screen.getByRole('dialog', { name: '一括変更' });
    expect(within(dialog).getByRole('button', { name: '資源CD 584へ変更' })).toBeEnabled();
    expect(within(dialog).queryByRole('button', { name: '資源CD 100へ変更' })).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'キャンセル' }));
    selectAllBoardItems();
    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    dialog = screen.getByRole('dialog', { name: '一括変更' });
    expect(within(dialog).getByText('研削と切削が混ざっているため変更できません')).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: /資源CD .+へ変更/ })).not.toBeInTheDocument();
    expect(within(dialog).getAllByRole('button', { name: '元に戻す' })[0]).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: '指定日' })).toBeEnabled();
  });

  it.each([true, false])('rejects cross-category drag and orders resource panes (map available: %s)', (hasMap) => {
    const data = fixture();
    data.resources = ['100', '584', '305'];
    data.resourceCategories = hasMap ? { ...data.resourceCategories, '100': 'cutting' } : {};
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    selectToolbarOption('工程', '両方');
    const panes = [...screen.getByTestId('planning-board-resource-view').querySelectorAll<HTMLElement>('[data-resource-code]')];
    if (hasMap) expect(panes.map((pane) => pane.dataset.resourceCode)).toEqual(['584', '305', '100']);
    const source = within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '資源CD 305を変更' });
    const sourcePane = source.closest('[data-planning-board-resource-pane]')!;
    const targetPane = panes.find((pane) => pane.dataset.resourceCode === '100')!;
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [targetPane]) });
    fireEvent.pointerDown(source, { pointerId: 11, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(sourcePane, { pointerId: 11, clientX: 21, clientY: 10 });
    fireEvent.pointerUp(sourcePane, { pointerId: 11, clientX: 21, clientY: 10 });
    expect(mocks.overrides).not.toHaveBeenCalled();
  });

  it('keeps explicit refresh available in the table after dismissing failed recovery feedback', async () => {
    const data = fixture();
    data.sourceRevision = JSON.stringify({ boardVersion: 1, orderHash: 'a'.repeat(64) });
    data.items[0]!.originalDueDate = '2026-10-20';
    data.items[1]!.originalDueDate = '2026-10-17';
    data.items[2]!.originalDueDate = '2026-10-18';
    data.items[3]!.originalDueDate = '2026-10-16';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } });
    mocks.refetch.mockResolvedValueOnce({ isError: true });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '納期順に並べる' }));
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('ほかの変更と重なったため保存しませんでした')).toBeVisible();
    expect(screen.queryByRole('button', { name: '最新状態を取得' })).toBeNull();
    expect(screen.getByRole('button', { name: '納期順に並べる' })).toBeDisabled();
    openListView();
    expect(screen.getByRole('button', { name: '最新状態を取得' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '通知を閉じる' }));
    expect(screen.getByText('最新状態を取得できませんでした。再試行してください。')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '通知を閉じる' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '最新状態を取得' })).toBeInTheDocument();
    expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1);

    mocks.refetch.mockResolvedValueOnce({ isError: true });
    fireEvent.click(screen.getByRole('button', { name: '最新状態を取得' }));
    await waitFor(() => expect(screen.getByText('最新状態を取得できませんでした。再試行してください。')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '最新状態を取得' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'ガント' }));
    expect(screen.queryByText('最新状態を取得できませんでした。再試行してください。')).toBeNull();
    expect(screen.getByRole('button', { name: '納期順に並べる' })).toBeDisabled();
    openListView();

    mocks.refetch.mockResolvedValueOnce({ data, isError: false });
    fireEvent.click(screen.getByRole('button', { name: '最新状態を取得' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: '最新状態を取得' })).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'ガント' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '納期順に並べる' })).toBeEnabled());
    expect(mocks.refetch).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
    expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1);
  });

  it('retries a failed Gantt read after two seconds and on reconnect without a save', async () => {
    const data = fixture();
    const board = (isError: boolean) => mocks.snapshot.mockReturnValue({ data, isLoading: false, isError, refetch: mocks.refetch });
    board(false);
    const page = render(<ProductionScheduleGrindingPlanningBoardPage />);
    const mark = () => document.querySelector('[data-gantt-lane-label] .animate-spin, [data-testid="planning-single-resource-head"] .animate-spin, [aria-label="305の機械を選ぶ"] .animate-spin');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      board(true);
      mocks.refetch.mockResolvedValueOnce({ isError: true }).mockImplementationOnce(async () => {
        board(false);
        return { data, isError: false };
      });
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(mark()).toBeVisible();
      expect(screen.queryByText('一覧を読み込めませんでした。')).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(1999); });
      expect(mocks.refetch).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(mocks.refetch).toHaveBeenCalledExactlyOnceWith({ cancelRefetch: false });
      expect(mark()).toBeVisible();
      await act(async () => { fireEvent(window, new Event('online')); });
      page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
      expect(mark()).toBeNull();
      fireEvent(window, new Event('online'));
      await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
      expect(mocks.refetch).toHaveBeenCalledTimes(2);
      expect(mocks.refetch).toHaveBeenLastCalledWith({ cancelRefetch: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the messages in the seiban Gantt, which has no machine name to mark', async () => {
    const data = fixture();
    data.sourceRevision = JSON.stringify({ boardVersion: 1, orderHash: 'a'.repeat(64) });
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } });
    mocks.refetch.mockImplementation(async () => {
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: true, refetch: mocks.refetch });
      return { isError: true };
    });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '納期順に並べる' }));
    await waitFor(() => expect(document.querySelector('main .animate-spin')).toBeInTheDocument());
    fireEvent.click(screen.getAllByRole('button', { name: '製番', exact: true })[0]!);
    expect(document.querySelector('main .animate-spin')).toBeNull();
    expect(screen.getByRole('button', { name: '最新状態を取得' })).toBeVisible();
    expect(screen.getByText('一覧を読み込めませんでした。')).toBeVisible();
  });

  it('shows the list error when Gantt has no board data', () => {
    mocks.snapshot.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByText('一覧を読み込めませんでした。')).toBeVisible();
  });

  it('rereads a blocked board by itself and clears the machine waiting mark', async () => {
    const data = fixture();
    data.sourceRevision = JSON.stringify({ boardVersion: 1, orderHash: 'a'.repeat(64) });
    const board = (isError: boolean) => mocks.snapshot.mockReturnValue({ data, isLoading: false, isError, refetch: mocks.refetch });
    board(false);
    mocks.resourceOrderBulk.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } });
    mocks.refetch.mockImplementationOnce(async () => { board(true); return { isError: true }; }).mockResolvedValueOnce({ isError: true });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '納期順に並べる' }));
    const mark = () => document.querySelector('[data-gantt-lane-label] .animate-spin, [data-testid="planning-single-resource-head"] .animate-spin, [aria-label="305の機械を選ぶ"] .animate-spin');
    await waitFor(() => expect(mark()).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: '最新状態を取得' })).toBeNull();
    expect(screen.queryByText('最新状態を取得できませんでした。再試行してください。')).toBeNull();
    expect(screen.queryByText('一覧を読み込めませんでした。')).toBeNull();
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(2));
    mocks.refetch.mockImplementationOnce(async () => { board(false); return { data, isError: false }; });
    await waitFor(() => expect(mark()).toBeNull(), { timeout: 5000 });
    expect(mocks.refetch).toHaveBeenLastCalledWith({ cancelRefetch: false });
    expect(screen.queryByText('最新状態を取得できませんでした。再試行してください。')).not.toBeInTheDocument();
  }, 10_000);

  it.each(['納期順に並べる', '並べ替え'])('%s saves through the queue and undoes with acknowledged revisions', async (action) => {
    const data = fixture();
    data.items[0]!.originalDueDate = '2026-10-20';
    data.items[1]!.originalDueDate = '2026-10-17';
    data.items[2]!.originalDueDate = '2026-10-18';
    data.items[3]!.originalDueDate = '2026-10-16';
    const initialIds = planningBoardSorting.sortGrindingPlanningBoardItems(data.items, data.seibanOrder, 'resource', 'alternate').map((item) => item.itemId);
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockImplementation(async (payload) => ({ sourceRevision: data.sourceRevision,
      items: payload.items.map((request: { itemId: string; overrideVersion: number }, index: number) => ({
        ...data.items.find((item) => item.itemId === request.itemId), alternateRank: index + 1,
        version: request.overrideVersion + 1, itemRevision: `saved-${request.itemId}-${request.overrideVersion + 1}`
      })) }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '今日から' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: action }));
    if (action === '並べ替え') {
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
      expect(screen.getByRole('status', { name: '並べ替えの比較' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '一括変更' })).toBeDisabled();
      expect(screen.queryByRole('button', { name: '納期順に並べる' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    } else {
      expect(screen.queryByRole('status', { name: '並べ替えの比較' })).not.toBeInTheDocument();
    }
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1));
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].items.map((item: { itemId: string }) => item.itemId)).toEqual(['d', 'b', 'c', 'a']);
    await waitFor(() => expect(screen.getByText(action === '並べ替え' ? '並べ替えを保存しました。' : '納期の早い順に並べ直しました')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(2));
    const restored = mocks.resourceOrderBulk.mock.calls[1]![0];
    expect(restored.items.map((item: { itemId: string }) => item.itemId)).toEqual(initialIds);
    expect(restored.items.every((item: { itemRevision: string; overrideVersion: number }) => item.overrideVersion === 3 && item.itemRevision.startsWith('saved-'))).toBe(true);
    await waitFor(() => expect(screen.getByText('1つ前の順番に戻しました')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled();
  });

  it.each([
    { name: 'moves a gantt bar atomically and restores resource 305 plus both orders', previousResource: '305', source: 'toolbar' },
    { name: 'moves a gantt bar atomically and restores resource 306 plus both orders', previousResource: '306', source: 'toolbar' },
    { name: 'returns an already arrived shelf placement to its original machine and order', previousResource: '305', source: 'shelf' },
    { name: 'does nothing on shelf release after a Gantt-only move', previousResource: '305', source: 'gantt' }
  ])('$name', async ({ previousResource, source }) => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    const data = fixture();
    data.resources.push('306');
    data.resourceCategories['306'] = 'grinding';
    data.items[1]!.originalResourceCd = previousResource;
    data.items[2]!.originalResourceCd = '584';
    data.items[3]!.originalResourceCd = '584';
    const items: GrindingPlanningBoardItem[] = data.items.map((item, index) => ({ ...item,
      effectiveResourceCd: index === 0 ? previousResource : item.originalResourceCd, alternateRank: index === 0 ? 2 : index === 1 ? 1 : index + 1 }));
    const server = new Map(items.map((item) => [item.itemId, item]));
    mocks.snapshot.mockReturnValue({ data: { ...data, items }, isLoading: false, isError: false, refetch: mocks.refetch });
    let finishMove!: () => void;
    mocks.resourceMove.mockImplementation(async (payload) => {
      await new Promise<void>((resolve) => { finishMove = resolve; });
      return { sourceRevision: 'board-1', items: payload.items.map((request: { itemId: string; overrideVersion: number }, index: number) => {
        const saved = { ...server.get(request.itemId)!, effectiveResourceCd: payload.move.resourceCd, alternateRank: index + 1,
          version: request.overrideVersion + 1, itemRevision: `move-${request.itemId}-${request.overrideVersion + 1}` };
        server.set(saved.itemId, saved); return saved;
      }) };
    });
    mocks.overrides.mockImplementation(async (payload) => {
      return { sourceRevision: 'board-1', items: payload.items.map((request: { itemId: string; resourceCd: string; overrideVersion: number }) => {
        const saved = { ...server.get(request.itemId)!, effectiveResourceCd: request.resourceCd, alternateRank: null,
          version: request.overrideVersion + 1, itemRevision: `override-${request.itemId}-${request.overrideVersion + 1}` };
        server.set(saved.itemId, saved); return saved;
      }) };
    });
    mocks.resourceOrderBulk.mockImplementation(async (payload) => ({ sourceRevision: 'board-1',
      items: payload.items.map((request: { itemId: string; overrideVersion: number }, index: number) => {
        const saved = { ...server.get(request.itemId)!, alternateRank: index + 1,
          version: request.overrideVersion + 1, itemRevision: `rank-${request.itemId}-${request.overrideVersion + 1}` };
        server.set(saved.itemId, saved); return saved;
      }) }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const bar = screen.getByTestId(source === 'shelf' ? 'planning-shelf-tile-a' : 'planning-gantt-bar-a');
    const target = screen.getByTestId('planning-gantt-bar-d');
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    const x = parseFloat(target.style.left);
    fireEvent.pointerDown(bar, { pointerId: 41, clientX: x, clientY: source === 'shelf' ? 350 : 20, button: 0 });
    if (source === 'shelf') fireEvent.pointerMove(bar, { pointerId: 41, clientX: x, clientY: 120 });
    fireEvent.pointerUp(bar, { pointerId: 41, clientX: x, clientY: 120 });
    const laneIds = (resource: string) => [...screen.getByTestId(`planning-forward-lane-${resource}`).querySelectorAll<HTMLElement>('[data-testid^="planning-gantt-bar-"]')]
      .map((element) => element.dataset.testid!.replace('planning-gantt-bar-', '')).filter((id) => !id.includes('-segment-'));
    await waitFor(() => expect(laneIds('584')).toEqual(['c', 'a', 'd']));
    expect(laneIds(previousResource)).toEqual(['b']);
    expect(mocks.resourceMove).toHaveBeenCalledExactlyOnceWith({ scheduleSource: 'both', sourceRevision: 'board-1',
      move: { itemId: 'a', resourceCd: '584', itemRevision: 'revision-a', overrideVersion: 2, expectedMountedResourceCd: null },
      items: [
        { itemId: 'c', itemRevision: 'revision-c', overrideVersion: 2 },
        { itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2 },
        { itemId: 'd', itemRevision: 'revision-d', overrideVersion: 2 }
      ] });
    expect(mocks.overrides).not.toHaveBeenCalled();
    expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    await act(async () => finishMove());
    await waitFor(() => expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeEnabled());
    expect(mocks.resourceMove).toHaveBeenCalledTimes(1);
    expect(mocks.overrides).not.toHaveBeenCalled();
    expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    expect(laneIds('584')).toEqual(['c', 'a', 'd']);
    await waitFor(() => expect(invalidate.mock.calls.filter(([filters]) =>
      filters?.queryKey === productionScheduleQueryKeys.grindingPlanningBoardLoadAll)).toHaveLength(1));
    expect(screen.getByRole('status')).toHaveTextContent('資源CDと順番を保存しました');
    if (source === 'toolbar') fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    else {
      const shelf = screen.getByTestId('planning-seiban-shelf');
      vi.spyOn(shelf, 'getBoundingClientRect').mockReturnValue({ left: 0, right: 500, top: 300, bottom: 400 } as DOMRect);
      vi.mocked(document.elementsFromPoint).mockReturnValue([shelf]);
      const moved = screen.getByTestId('planning-gantt-bar-a');
      fireEvent.pointerDown(moved, { pointerId: 42, clientX: 300, clientY: 120, button: 0 });
      fireEvent.pointerMove(moved, { pointerId: 42, clientX: 300, clientY: 350 });
      fireEvent.pointerUp(moved, { pointerId: 42, clientX: 300, clientY: 350 });
    }
    if (source === 'gantt') {
      expect(mocks.resourceMove).toHaveBeenCalledOnce();
      expect(mocks.overrides).not.toHaveBeenCalled();
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
      expect(laneIds('584')).toEqual(['c', 'a', 'd']);
      expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeEnabled();
      return;
    }
    await waitFor(() => expect(laneIds(previousResource)).toEqual(['b', 'a']));
    expect(laneIds('584')).toEqual(['c', 'd']);
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1));
    expect(mocks.resourceMove).toHaveBeenCalledTimes(1);
    expect(mocks.overrides).toHaveBeenCalledTimes(1);
    expect(mocks.overrides.mock.calls[0]![0]).toMatchObject({ items: [{ itemId: 'a', resourceCd: previousResource, itemRevision: 'move-a-3', overrideVersion: 3 }] });
    expect(mocks.resourceOrderBulk.mock.calls.map(([request]) => [request.resourceCd, request.items.map((item: { itemId: string }) => item.itemId)])).toEqual([
      [previousResource, ['b', 'a']]
    ]);
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].items[1]).toMatchObject({ itemId: 'a', itemRevision: 'override-a-4', overrideVersion: 4 });
    await waitFor(() => expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled());
    expect(laneIds(previousResource)).toEqual(['b', 'a']);
    expect(laneIds('584')).toEqual(['c', 'd']);
  });

  it('sends a resource override without the order mark', async () => {
    const gantt = vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt');
    const data = fixture();
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const request = { itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2, resourceCd: '584' };
    act(() => { gantt.mock.lastCall![0].enqueueOverrides([data.items[0]!], [request], '資源CDを戻す'); });
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledOnce());
    const { entryOrder, movedIds, items } = mocks.overrides.mock.calls[0]![0];
    expect({ entryOrder, movedIds, items }).toEqual({ items: [expect.objectContaining(request)] });
  });

  it.each(['special band', 'empty lane', 'move failure', 'order failure', 'unlisted resource', 'different category'])('handles gantt resource movement with %s', async (scenario) => {
    const data = { ...fixture(), testBars: scenario === 'order failure' ? [{
      kind: 'test' as const, itemId: 'test:00000000-0000-4000-8000-000000000584', itemRevision: 'test-r1', version: 1,
      sequence: 1, name: 'テスト1', resourceCd: '584', minutes: 30, alternateRank: 2, isCompleted: false, completedAt: null, deletedAt: null
    }] : [] };
    if (scenario !== 'empty lane') data.items[3]!.originalResourceCd = '584';
    if (scenario === 'special band') data.items[3]!.specialDue = { kind: 'today', expiresAt: '2099-10-14T15:00:00Z' };
    if (scenario === 'unlisted resource') data.resources = ['305'];
    if (scenario === 'different category') data.resourceCategories['584'] = 'cutting';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.overrides.mockImplementation(async (payload) => ({ sourceRevision: 'board-1', items: payload.items.map((request: { itemId: string; resourceCd: string; overrideVersion: number }) => ({
      ...data.items.find((item) => item.itemId === request.itemId)!, effectiveResourceCd: request.resourceCd, alternateRank: null,
      version: request.overrideVersion + 1, itemRevision: `override-${request.itemId}-${request.overrideVersion + 1}`
    })) }));
    mocks.resourceOrderBulk.mockImplementation(async (payload) => ({ sourceRevision: 'board-1',
      items: payload.items.flatMap((request: { itemId: string; overrideVersion: number }, index: number) => request.itemId.startsWith('test:') ? [] : [{
        ...data.items.find((item) => item.itemId === request.itemId)!, effectiveResourceCd: payload.resourceCd, alternateRank: index + 1,
        version: request.overrideVersion + 1, itemRevision: `rank-${request.itemId}-${request.overrideVersion + 1}`
      }]),
      testBars: data.testBars.map((bar) => {
        const index = payload.items.findIndex((request: { itemId: string }) => request.itemId === bar.itemId);
        return index < 0 ? bar : { ...bar, alternateRank: index + 1, version: bar.version + 1, itemRevision: `rank-${bar.itemId}` };
      })
    }));
    mocks.resourceMove.mockImplementation(async (payload) => ({ sourceRevision: 'board-1', items: payload.items.map((request: { itemId: string; overrideVersion: number }, index: number) => ({
      ...data.items.find((item) => item.itemId === request.itemId)!, effectiveResourceCd: payload.move.resourceCd, alternateRank: index + 1,
      version: request.overrideVersion + 1, itemRevision: `move-${request.itemId}-${request.overrideVersion + 1}`
    })) }));
    if (scenario === 'move failure') mocks.resourceMove.mockRejectedValueOnce(new Error('move failed'));
    if (scenario === 'order failure') {
      mocks.resourceOrderBulk.mockRejectedValueOnce(new Error('order failed'));
      const moved = { ...data.items[0]!, effectiveResourceCd: '584', alternateRank: null, version: 3, itemRevision: 'override-a-3' };
      mocks.refetch.mockResolvedValueOnce({ isError: false, data: { ...data, items: [moved, ...data.items.slice(1)] } });
    }
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const target = screen.getByTestId('planning-forward-lane-584');
    const dropTarget = scenario === 'order failure' ? screen.getByTestId('planning-gantt-bar-d') : target;
    const x = scenario === 'order failure' ? parseFloat(dropTarget.style.left) : 0;
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [dropTarget]) });
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { pointerId: 42, clientX: x, clientY: 20, button: 0 });
    fireEvent.pointerMove(bar, { pointerId: 42, clientX: x, clientY: 120 });
    if (scenario === 'unlisted resource' || scenario === 'different category') {
      expect(target.closest('[data-gantt-lane]')!.querySelector(':scope > [data-gantt-lane-dim]')).toHaveStyle({ opacity: '0.7' });
      expect(screen.queryByTestId('planning-gantt-insertion')).not.toBeInTheDocument();
      fireEvent.pointerUp(bar, { pointerId: 42, clientX: x, clientY: 120 });
      expect(mocks.resourceMove).not.toHaveBeenCalled();
      expect(mocks.overrides).not.toHaveBeenCalled();
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
      return;
    }
    fireEvent.pointerUp(bar, { pointerId: 42, clientX: x, clientY: 120 });
    if (scenario === 'move failure') {
      await waitFor(() => expect(mocks.resourceMove).toHaveBeenCalledTimes(1));
      expect(mocks.overrides).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('保存できませんでした'));
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled();
      await waitFor(() => expect(screen.getByTestId('planning-forward-lane-305')).toContainElement(screen.getByTestId('planning-gantt-bar-a')));
      return;
    }
    if (scenario === 'order failure') {
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('資源CDは変更済み、順番は未保存'));
      expect(mocks.resourceMove).not.toHaveBeenCalled();
      expect(mocks.overrides).toHaveBeenCalledTimes(1);
      expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1);
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled();
      await waitFor(() => expect(screen.getByTestId('planning-forward-lane-584')).toContainElement(screen.getByTestId('planning-gantt-bar-a')));
      return;
    }
    await waitFor(() => expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeEnabled());
    if (scenario === 'empty lane') {
      expect(mocks.resourceMove).toHaveBeenCalledExactlyOnceWith({ scheduleSource: 'both', sourceRevision: 'board-1',
        move: { itemId: 'a', resourceCd: '584', itemRevision: 'revision-a', overrideVersion: 2, expectedMountedResourceCd: null },
        items: [{ itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2 }] });
      expect(mocks.overrides).not.toHaveBeenCalled();
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    } else {
      expect(mocks.resourceMove).not.toHaveBeenCalled();
      expect(mocks.overrides).toHaveBeenCalledTimes(1);
      expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    }
    fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    const undoOverrideCount = scenario === 'empty lane' ? 1 : 2;
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(undoOverrideCount));
    expect(mocks.overrides.mock.calls[undoOverrideCount - 1]![0]).toMatchObject({ items: [{ itemId: 'a', resourceCd: '305' }] });
    await waitFor(() => expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled());
    await waitFor(() => expect(screen.getByTestId('planning-forward-lane-305')).toContainElement(screen.getByTestId('planning-gantt-bar-a')));
  });

  it('shares optimistic pins through the write queue, blocks pending actions and rolls back a failure', async () => {
    const data = fixture();
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    let resolvePin!: (value: unknown) => void;
    mocks.pins.mockImplementationOnce(() => new Promise((resolve) => { resolvePin = resolve; }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '固定', exact: true }));
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveAttribute('data-gantt-pinned', 'true');
    expect(mocks.pins).toHaveBeenCalledWith({ sourceRevision: 'board-1', pinned: true,
      items: [{ itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2 }] });
    expect(screen.getByRole('button', { name: '並べ替え' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '納期順に並べる' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '固定', exact: true })).toBeDisabled();
    await act(async () => resolvePin({ sourceRevision: 'board-1', items: [{ ...data.items[0], orderPinned: true, itemRevision: 'pin-saved', version: 3 }] }));
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveAttribute('data-gantt-pinned', 'true');
    mocks.pins.mockRejectedValueOnce(new Error('failed'));
    mocks.refetch.mockResolvedValueOnce({ isError: false, data: { ...data,
      items: [{ ...data.items[0]!, orderPinned: true, itemRevision: 'pin-saved', version: 3 }, ...data.items.slice(1)] } });
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    await waitFor(() => expect(screen.getByText('保存できませんでした。時間をおいて再試行してください。')).toBeInTheDocument());
    expect(mocks.pins.mock.calls[1]![0]).toMatchObject({ pinned: false, items: [{ itemId: 'a', itemRevision: 'pin-saved', overrideVersion: 3 }] });
    await waitFor(() => expect(screen.getByTestId('planning-gantt-bar-a')).toHaveAttribute('data-gantt-pinned', 'true'));
  });

  it('previews all machine lanes, cancels without writing, and applies only changed lanes', async () => {
    const data = fixture();
    data.items.forEach((item, index) => { item.alternateRank = index + 1; });
    data.items[0]!.originalDueDate = '2026-11-20'; data.items[1]!.originalDueDate = '2026-11-10';
    data.items[2]!.originalResourceCd = '584'; data.items[3]!.originalResourceCd = '584';
    data.items[2]!.originalDueDate = '2026-11-20'; data.items[3]!.originalDueDate = '2026-11-10';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockImplementation(async (payload) => ({ sourceRevision: data.sourceRevision,
      items: payload.items.map((request: { itemId: string }, index: number) => ({ ...data.items.find((item) => item.itemId === request.itemId), alternateRank: index + 1, version: 3, itemRevision: `saved-${request.itemId}` })) }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    expect(screen.getByTestId('planning-gantt-bar-a')).toBeDisabled();
    expect(screen.getByRole('button', { name: '朝まで' })).toBeDisabled();
    expect(within(screen.getByRole('group', { name: '305の1日の稼働時間' })).getByRole('button', { name: '10H' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }));
    expect(mocks.resourceOrderBulk).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(2));
    expect(mocks.resourceOrderBulk.mock.calls.map(([request]) => [request.resourceCd, request.items.map((item: { itemId: string }) => item.itemId)])).toEqual([['305', ['b', 'a']], ['584', ['d', 'c']]]);
    await waitFor(() => expect(screen.getByRole('button', { name: '並べ替え' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    expect(screen.getByText('並べ替える必要はありません')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '適用', exact: true })).not.toBeInTheDocument();
  });

  it('switches the order method while comparing and applies the balanced machine moves', async () => {
    const gantt = vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt');
    localStorage.setItem('kiosk.planning-board.single-resource:site-1:grinding', JSON.stringify({ schemaVersion: 1, resourceCd: '305+584' }));
    const data = fixture();
    data.items = data.items.map((item, index) => ({ ...item, kind: 'piece' as const, parentItemId: `parent-${index}`, unitRequiredMinutes: 20, alternateRank: index + 1 })) as never;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    for (const name of ['順に回す', '2台に均す', 'まとめる', '2台に均す']) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(screen.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
    }
    const request = { itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2, resourceCd: '584' };
    act(() => { expect(gantt.mock.lastCall![0].enqueueOverrides([data.items[0]!], [request], '資源CD')).toBe(false); });
    expect(mocks.overrides).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledOnce());
    const moved = mocks.overrides.mock.calls[0]![0].items as { resourceCd: string }[];
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.every((item) => item.resourceCd === '584')).toBe(true);
  });

  it('機械の変更を含む案の適用を反映中に断ると、反映中のためと一度だけ知らせる', () => {
    const original = writeQueueHook.usePlanningBoardWriteQueue, queued = vi.fn();
    const spy = vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation(options => ({ ...original(options),
      enqueue: write => { queued(write.label); write.onRefused?.('busy'); return false; } }));
    localStorage.setItem('kiosk.planning-board.single-resource:site-1:grinding', JSON.stringify({ schemaVersion: 1, resourceCd: '305+584' }));
    const data = fixture();
    data.items = data.items.map((item, index) => ({ ...item, kind: 'piece' as const, parentItemId: `parent-${index}`, unitRequiredMinutes: 20, alternateRank: index + 1 })) as never;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    fireEvent.click(screen.getByRole('button', { name: '2台に均す' }));
    fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    expect(queued).toHaveBeenCalledExactlyOnceWith('資源CDと並べ替え');
    expect(screen.getByText('前の変更を反映しています。終わってから並べ替えてください。')).toBeVisible();
    expect(screen.queryByText(/対象の工程が変わったため|反映中のため保存/)).not.toBeInTheDocument();
    spy.mockRestore();
  });

  it('does not move pinned slots or write an unchanged pinned lane', async () => {
    const data = fixture();
    data.items[0]!.orderPinned = true;
    data.items.forEach((item, index) => { item.alternateRank = index + 1; });
    data.items[0]!.originalDueDate = '2026-11-20'; data.items[1]!.originalDueDate = '2026-11-10';
    data.items[2]!.originalResourceCd = '584'; data.items[3]!.originalResourceCd = '584';
    data.items[2]!.originalDueDate = '2026-11-20'; data.items[3]!.originalDueDate = '2026-11-10';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockImplementation(async (payload) => ({ sourceRevision: data.sourceRevision,
      items: payload.items.map((request: { itemId: string }, index: number) => ({ ...data.items.find((item) => item.itemId === request.itemId), alternateRank: index + 1, version: 3, itemRevision: `saved-${request.itemId}` })) }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const pinnedLeft = screen.getByTestId('planning-gantt-bar-a').style.left;
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    expect(screen.getByTestId('planning-gantt-bar-a').style.left).toBe(pinnedLeft);
    fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: '並べ替え' })).toBeEnabled());
    expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1);
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].resourceCd).toBe('584');
  });

  it('keeps special-due items first after applying an order after a new snapshot and remount', async () => {
    const data = fixture();
    data.items = data.items.slice(0, 3);
    data.items[0]!.specialDue = { kind: 'today', expiresAt: '2099-11-20T10:00:00Z' };
    data.items.forEach((item, index) => { item.alternateRank = index + 1; });
    data.items[0]!.originalDueDate = '2099-11-20'; data.items[1]!.originalDueDate = '2099-11-15';
    data.items[2]!.originalDueDate = '2099-11-10';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockImplementation(async (payload) => {
      const saved = payload.items.map((request: { itemId: string }, index: number) => ({ ...data.items.find((item) => item.itemId === request.itemId)!, alternateRank: index + 1, version: 3, itemRevision: `saved-${request.itemId}` }));
      data.items = saved;
      return { sourceRevision: data.sourceRevision, items: saved };
    });
    const rendered = render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    fireEvent.click(screen.getByRole('button', { name: '適用', exact: true }));
    await waitFor(() => expect(screen.getByRole('button', { name: '並べ替え' })).toBeEnabled());
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].items.map((item: { itemId: string }) => item.itemId)).toEqual(['a', 'c', 'b']);
    rendered.unmount();
    const remounted = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(parseFloat(screen.getByTestId('planning-gantt-bar-a').style.left)).toBeLessThan(parseFloat(screen.getByTestId('planning-gantt-bar-c').style.left));
    expect(parseFloat(screen.getByTestId('planning-gantt-bar-c').style.left)).toBeLessThan(parseFloat(screen.getByTestId('planning-gantt-bar-b').style.left));
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    expect(screen.getByText('並べ替える必要はありません')).toBeInTheDocument();
    remounted.unmount();
    data.items.find((item) => item.itemId === 'b')!.specialDue = { kind: 'overnight', expiresAt: '2099-11-20T00:00:00Z' };
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(parseFloat(screen.getByTestId('planning-gantt-bar-b').style.left)).toBeLessThan(parseFloat(screen.getByTestId('planning-gantt-bar-a').style.left));

  });

  it.each(['305', '305+584'])('keeps resource and machine count on Escape during order preview (%s)', selection => {
    const data = fixture();
    data.items.forEach((item, index) => { item.alternateRank = index + 1; });
    data.items[0]!.originalDueDate = '2026-11-20';
    data.items[1]!.originalDueDate = '2026-11-10';
    localStorage.setItem('kiosk.planning-board.single-resource:site-1:grinding', JSON.stringify({ schemaVersion: 1, resourceCd: selection }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '並べ替え' }));
    expect(screen.getByRole('button', { name: '適用', exact: true })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /品番の値/ })[0]);
    expect(screen.getByRole('region', { name: '品番の値' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: '品番の値' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    const count = selection.includes('+') ? 2 : 1;
    expect(screen.getByRole('button', { name: `${selection} ${count}台表示をやめる` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `${count}台`, exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '適用', exact: true })).toBeInTheDocument();
  });

  it('selects and restores two independent machine panes, totals their late bars and exits', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-11T00:00:00Z'));
    const data = fixture();
    data.resources = ['021', '022', '305'];
    data.resourceCategories = { '021': 'grinding', '022': 'grinding', '305': 'grinding' };
    data.items.forEach((item, index) => {
      item.originalResourceCd = ['021', '022', '305', '305'][index]!;
      item.originalDueDate = index === 3 ? '2099-01-01' : '2000-01-01';
      item.requiredMinutes = 20;
      item.fhincd = `PART-${index}`;
    });
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const first = render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '1台', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '021', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: '2台', exact: true }));
    const upper = screen.getByRole('region', { name: '021', exact: true });
    const lower = screen.getByRole('region', { name: '022', exact: true });
    expect(upper.firstElementChild).toHaveTextContent(/^021▼$/);
    expect(lower.firstElementChild).toHaveTextContent(/^022▼$/);
    expect(lower).toHaveClass('border-t-4');
    expect(upper).not.toHaveClass('border-t-4');
    expect(screen.queryByRole('meter')).toBeNull();
    expect(upper.nextElementSibling).toBe(lower);
    expect(within(upper).getByTestId('planning-gantt-bar-a')).toBeInTheDocument();
    expect(within(upper).queryByTestId('planning-gantt-bar-b')).toBeNull();
    expect(within(lower).getByTestId('planning-gantt-bar-b')).toBeInTheDocument();
    expect(within(lower).queryByTestId('planning-gantt-bar-a')).toBeNull();
    const topScroll = within(upper).getByLabelText('ガントの日付と工程');
    const bottomScroll = within(lower).getByLabelText('ガントの日付と工程');
    topScroll.scrollTop = 180;
    fireEvent.scroll(topScroll);
    expect(bottomScroll.scrollTop).toBe(0);
    expect(screen.getByRole('button', { name: '遅れ 2', exact: true })).toBeInTheDocument();
    const jumpTop = vi.fn();
    const jumpBottom = vi.fn();
    topScroll.scrollTo = jumpTop;
    bottomScroll.scrollTo = jumpBottom;
    fireEvent.click(screen.getByRole('button', { name: '遅れ 2', exact: true }));
    expect(jumpTop).toHaveBeenCalledOnce();
    expect(jumpBottom).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '遅れ 2', exact: true }));
    expect(jumpBottom).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByRole('button', { name: /品番の値/ })[0]);
    const sheet = screen.getByRole('region', { name: '品番の値' });
    expect(sheet.parentElement!.parentElement).toBe(screen.getByTestId('planning-two-machine'));
    expect(within(sheet).getByText('PART-0')).toBeInTheDocument();
    expect(within(sheet).getByText('PART-1')).toBeInTheDocument();
    expect(within(upper).queryByRole('region', { name: '品番の値' })).toBeNull();
    expect(within(lower).queryByRole('region', { name: '品番の値' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: '品番の値' })).toBeNull();
    expect(screen.getByRole('button', { name: '021+022 2台表示をやめる' })).toHaveTextContent('021+022 ✕');
    first.unmount();
    const restored = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-two-machine')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '1台の資源CDを選ぶ' }));
    expect(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '021', exact: true })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '021', exact: true }));
    expect(screen.queryByTestId('planning-two-machine')).toBeNull();
    expect(screen.getByRole('button', { name: '1台', exact: true })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '021 1台表示をやめる' }));
    restored.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '1台', exact: true })).toHaveAttribute('aria-pressed', 'false');
  });

  it('closes the value sheet when swapping the machine pane labels', () => {
    const data = fixture();
    data.resources = ['021', '022'];
    data.resourceCategories = { '021': 'grinding', '022': 'grinding' };
    data.items.forEach((item, index) => { item.originalResourceCd = index % 2 ? '022' : '021'; });
    localStorage.setItem('kiosk.planning-board.single-resource:site-1:grinding', JSON.stringify({ schemaVersion: 1, resourceCd: '021+022' }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getAllByRole('button', { name: /品番の値/ })[0]);
    expect(screen.getByRole('region', { name: '品番の値' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '021の機械を選ぶ' }));
    fireEvent.click(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '022', exact: true }));
    expect(screen.getByRole('button', { name: '022+021 2台表示をやめる' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: '品番の値' })).toBeNull();
  });

  it('persists single-resource mode, selects for bulk edit, and handles Escape dialog → picker → sheet → single mode', () => {
    const data = fixture();
    data.items[3]!.originalResourceCd = '584';
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const first = render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '1台', exact: true }));
    fireEvent.click(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '305 研削機Ａ' }));
    expect(screen.queryByTestId('planning-gantt-bar-d')).toBeNull();
    const key = 'kiosk.planning-board.single-resource:site-1:grinding';
    expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ schemaVersion: 1, resourceCd: '305' });
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-a')[0]!);
    expect(screen.getByRole('button', { name: '一括変更' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /品番の値/ })[0]);
    expect(screen.getByRole('region', { name: '品番の値' })).toBeInTheDocument();
    // Open the picker behind the existing dialog to exercise the priority, too.
    fireEvent.click(screen.getByRole('button', { name: '1台の資源CDを選ぶ' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('group', { name: '1台の資源CD' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('group', { name: '1台の資源CD' })).toBeNull();
    expect(screen.getByTestId('planning-single-resource-head')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: '品番の値' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: '品番の値' })).toBeNull();
    expect(screen.getByTestId('planning-single-resource-head')).toBeInTheDocument();
    first.unmount();
    const second = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-single-resource-head')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('planning-single-resource-head')).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    second.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.queryByTestId('planning-single-resource-head')).toBeNull();
    expect(screen.getByTestId('planning-gantt-bar-d')).toBeInTheDocument();
  });
  it('exits single-resource mode with toolbar ✕ and keeps the cleared preference on remount', () => {
    const first = render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '1台', exact: true }));
    fireEvent.click(within(screen.getByRole('group', { name: '1台の資源CD' })).getByRole('button', { name: '305 研削機Ａ' }));
    fireEvent.click(screen.getByRole('button', { name: '305 1台表示をやめる' }));
    expect(screen.queryByTestId('planning-single-resource-head')).toBeNull();
    first.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '1台', exact: true })).toHaveAttribute('aria-pressed', 'false');
  });

  it('資源CDの表示で開く', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '資源CD', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });
  it('ガントと製番の色分けがONで開き、切り替えても再マウント時は両方ONに戻る', () => {
    const first = render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-board-gantt')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ガント' })).toHaveAttribute('aria-pressed', 'true');
    const toggle = screen.getByRole('button', { name: '製番ごとに色分け' });
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const coloredClass = bar.className;
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('group', { name: '製番の棚' })).toBeVisible();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(bar.className).not.toBe(coloredClass);
    expect(screen.queryByRole('group', { name: '製番の棚' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(bar.className).toBe(coloredClass);
    expect(screen.getByRole('group', { name: '製番の棚' })).toBeVisible();
    fireEvent.click(toggle);
    openListView();
    expect(screen.getByRole('button', { name: 'ガント' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('planning-board-gantt')).not.toBeInTheDocument();
    first.unmount();
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByTestId('planning-board-gantt')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ガント' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '製番ごとに色分け' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('group', { name: '製番の棚' })).toBeVisible();
    expect(screen.getByTestId('planning-gantt-bar-a').className).toBe(coloredClass);
  });
  it('ガント切替と縮尺変更でボード取得条件が変わらず、通常表示へ戻る', () => {
    renderSeibanBoard();
    const args = mocks.snapshot.mock.calls.at(-1);
    mocks.snapshot.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'ガント' }));
    expect(screen.getByTestId('planning-board-gantt')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-board-seiban-26-1041')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'ガント' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '1日' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByRole('button', { name: '他の幅' }));
    fireEvent.click(screen.getByRole('button', { name: '4週' }));
    expect(screen.getByRole('button', { name: '他の幅' })).toHaveTextContent('4週 ▾');
    fireEvent.click(screen.getByRole('button', { name: '納期から' }));
    expect(screen.getByRole('button', { name: '重なりなし' })).toBeInTheDocument();
    expect(mocks.capacity).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'ガント' }));
    expect(screen.queryByTestId('planning-board-gantt')).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-board-seiban-26-1041')).toBeInTheDocument();
    expect(mocks.capacity).toHaveBeenLastCalledWith(false);
    for (const call of mocks.snapshot.mock.calls) expect(call).toEqual(args);
    expect(mocks.refetch).not.toHaveBeenCalled();
  });

  it('ガントで選択し、離した時だけ指定納期をキュー保存し楽観反映する', async () => {
    mocks.overrides.mockImplementation(() => new Promise(() => {}));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '納期から' }));
    fireEvent.click(screen.getByRole('button', { name: '他の幅' }));
    fireEvent.click(screen.getByRole('button', { name: '2週' }));
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.click(bar);
    expect(bar).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '一括変更' })).toBeEnabled();
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: 100, clientY: 20 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 214, clientY: 20 });
    expect(mocks.overrides).not.toHaveBeenCalled();
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 214, clientY: 20 });
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledWith({ sourceRevision: 'board-1', items: [
      { itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2, due: { kind: 'date', date: '2026-09-14' } }
    ] }));
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveAttribute('aria-label', expect.stringContaining('納期2026-09-14'));
  });

  it('元割当はガントのドラッグを無効にし、選択は維持する', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getByRole('button', { name: '元割当' }));
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar).toHaveAttribute('data-drag-disabled', 'true');
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: 100 });
    fireEvent.pointerMove(bar, { pointerId: 1, clientX: 300 });
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 300 });
    fireEvent.click(bar); // Suppress the synthetic click following a swipe.
    expect(bar).toHaveAttribute('aria-pressed', 'false');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fireEvent.pointerDown(bar, { pointerId: 2, button: 0, clientX: 100 });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerUp(bar, { pointerId: 2, clientX: 100 });
    fireEvent.click(bar);
    vi.useRealTimers();
    expect(bar).toHaveAttribute('aria-pressed', 'true');
    expect(mocks.overrides).not.toHaveBeenCalled();
  });

  it('同日へのドロップとキャンセルでは保存しない', () => {
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { pointerId: 1, button: 0, clientX: 100 });
    fireEvent.pointerUp(bar, { pointerId: 1, clientX: 110 });
    fireEvent.pointerDown(bar, { pointerId: 2, button: 0, clientX: 100 });
    fireEvent.pointerMove(bar, { pointerId: 2, clientX: 300 });
    fireEvent.pointerCancel(bar, { pointerId: 2 });
    expect(mocks.overrides).not.toHaveBeenCalled();
  });

  it('負荷未着でも一覧と編集操作を使え、別取得の負荷が開いた編集パネルへ反映される', () => {
    const board = { ...fixture(), load: [], loadDeferred: true };
    mocks.snapshot.mockReturnValue({ data: board, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.load.mockReturnValue({ data: undefined, isLoading: true });
    const page = renderSeibanBoard();
    expect(screen.getAllByRole('button', { name: '資源CD 305を変更' })).toHaveLength(4);
    selectAllBoardItems();
    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const editor = screen.getByRole('dialog', { name: '一括変更' });
    const resource = within(editor).getByRole('button', { name: '資源CD 305へ変更' });
    expect(resource).toBeEnabled();
    expect(resource).toHaveTextContent('…');
    expect(resource).not.toHaveTextContent('0分');
    fireEvent.click(resource);
    expect(editor).not.toHaveTextContent('移動後負荷:');
    const summary = { ...fixture().load[0]!, originalRequiredMinutes: 240, alternateRequiredMinutes: 240, requiredMinutes: 240 };
    mocks.load.mockReturnValue({ data: { load: [summary], unknownRequiredMinutesCount: 0 }, isLoading: false });
    page.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(within(editor).getByRole('button', { name: '資源CD 305へ変更' })).toHaveTextContent('240分');
    expect(editor).toHaveTextContent('移動後負荷: 240分');
    expect(mocks.load).toHaveBeenCalledWith('grinding', 'both', true, 'mishima');
  });

  it('通常表示で製番明細を初期展開し、手動で閉じられる', () => {
    renderSeibanBoard();

    expect(screen.getByTestId('planning-board-seiban-26-1041')).toBeInTheDocument();
    expect(screen.getByTestId('planning-board-seiban-26-1042')).toBeInTheDocument();
    expect(screen.getByText('自動組立機 AX-200')).toBeInTheDocument();
    expect(screen.getByLabelText('部品aを選択')).not.toBeChecked();
    expect(screen.getByLabelText('部品bを選択')).not.toBeChecked();
    expect(screen.getAllByText('5個')).toHaveLength(4);
    expect(screen.queryByText(/3\/20工程/)).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '選択' })).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-board-item-a')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '製番26-1041の明細を閉じる' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '製番26-1041の明細を閉じる' }));
    expect(screen.queryByTestId('planning-board-item-a')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '製番26-1041の明細を開く' })).toBeInTheDocument();
  });

  it('新規登録はactive/openへ追加し、既存の閉じた・除外した状態を変えず、再登録は新規として扱う', async () => {
    let current = fixture();
    const view = renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '製番26-1041の明細を閉じる' }));
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: /^26-1042 / }));

    await waitFor(() => expect(screen.getByRole('button', { name: '工程', exact: true })).toBeEnabled());

    const newItem = {
      ...current.items[0]!,
      itemId: 'new-item',
      sourceRowId: 'source-new-item',
      fseiban: '26-1043',
      fhincd: 'PART-new-item',
      fhinmei: '部品new-item',
      productNo: 'PRODUCT-new-item'
    };
    current = {
      ...current,
      sourceRevision: 'board-2',
      uncheckedFseibans: ['26-1042'],
      registeredFseibans: ['26-1041', '26-1042', '26-1043'],
      seibanOrder: ['26-1041', '26-1042', '26-1043'],
      items: [...current.items, newItem]
    };
    mocks.snapshot.mockImplementation(() => ({ data: current, isLoading: false, isError: false, refetch: mocks.refetch }));
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);

    expect(screen.getByRole('button', { name: '製番26-1041の明細を開く' })).toBeInTheDocument();
    expect(screen.queryByTestId('planning-board-seiban-26-1042')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '製番26-1043の明細を閉じる' })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const reopenedDrawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(reopenedDrawer).getByRole('button', { name: /^26-1043 / }));
    await waitFor(() => expect(screen.getByRole('button', { name: '工程', exact: true })).toBeEnabled());
    current = {
      ...current,
      sourceRevision: 'board-3',
      registeredFseibans: ['26-1041', '26-1042'],
      seibanOrder: ['26-1041', '26-1042'],
      items: current.items.filter((item) => item.fseiban !== '26-1043')
    };
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    current = {
      ...current,
      sourceRevision: 'board-4',
      registeredFseibans: ['26-1041', '26-1042', '26-1043'],
      seibanOrder: ['26-1041', '26-1042', '26-1043'],
      items: [...current.items, newItem]
    };
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '製番26-1043の明細を閉じる' })).toBeInTheDocument();
  });

  it('保存中も次のドラッグを即時表示し、確定した版で順番に保存する', async () => {
    const replies: ((value: unknown) => void)[] = [];
    mocks.resourceOrder.mockImplementation(() => new Promise((resolve) => replies.push(resolve)));
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
    const drag = (from: string, to: string, pointerId: number) => {
      const source = within(screen.getByTestId(`planning-board-item-${from}`)).getByRole('button', { name: '資源CD 305を変更' });
      const pane = source.closest('[data-planning-board-resource-pane]')!;
      const target = screen.getByTestId(`planning-board-item-${to}`);
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, height: 40 } as DOMRect);
      fireEvent.pointerDown(source, { pointerId, button: 0, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(pane, { pointerId, clientX: 10, clientY: 21 });
      fireEvent.pointerUp(pane, { pointerId, clientX: 10, clientY: 110 });
    };
    const order = () => [...screen.getByTestId('planning-board-resource-view').querySelectorAll<HTMLElement>('tbody tr')].map((row) => row.dataset.planningBoardItemId);
    drag('d', 'a', 31);
    drag('c', 'd', 32);
    expect(order()).toEqual(['c', 'd', 'a', 'b']);
    expect(mocks.resourceOrder).toHaveBeenCalledTimes(1);
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    const response = (ids: string[], version: number) => ({ sourceRevision: 'board-1', items: ids.map((id, index) => ({
      ...fixture().items.find((item) => item.itemId === id)!, itemRevision: `${id}-saved-${version}`, version, alternateRank: index + 1
    })) });
    replies[0](response(['d', 'a', 'b', 'c'], 3));
    await waitFor(() => expect(mocks.resourceOrder).toHaveBeenCalledTimes(2));
    expect(mocks.resourceOrder.mock.calls[1][0]).toMatchObject({ itemId: 'c', itemRevision: 'c-saved-3', targetItemId: 'd', targetItemRevision: 'd-saved-3' });
    expect(order()).toEqual(['c', 'd', 'a', 'b']);
    replies[1](response(['c', 'd', 'a', 'b'], 4));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('順序を保存しました'));
    expect(order()).toEqual(['c', 'd', 'a', 'b']);
    // The unsaved-changes guard is released in an effect after the status renders.
    await waitFor(() => {
      const savedUnload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(savedUnload);
      expect(savedUnload.defaultPrevented).toBe(false);
    });
  });

  it('drops before the displayed alternating block in resource view and persists that lane order', async () => {
    const base = fixture();
    const items = base.items.map((item, index) => ({
      ...item, kind: 'piece', pieceId: item.itemId, pieceSetVersion: 1, piecePosition: index === 1 ? 2 : 1,
      unitRequiredMinutes: 20, alternateRank: index + 1,
      parentItemId: index < 2 ? 'first' : `parent-${item.itemId}`, processOrder: '10',
      fhincd: index < 2 ? 'PART-a' : item.fhincd, productNo: index < 2 ? 'PRODUCT-a' : item.productNo
    }));
    const alternatePartKeys = [items[0]!, items[2]!].map(item =>
      JSON.stringify([item.fseiban, item.fhincd, item.productNo, item.originalResourceCd]));
    const data = { ...base, category: 'cutting', items, alternatePartKeys, resourceCategories: { '305': 'cutting' } };
    localStorage.setItem(CATEGORY_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, category: 'cutting' }));
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.resourceOrderBulk.mockImplementation(async payload => ({ sourceRevision: data.sourceRevision,
      items: payload.items.map((request: { itemId: string; orderPinned?: boolean }, index: number) => ({
        ...items.find(item => item.itemId === request.itemId), alternateRank: index + 1, version: 3, itemRevision: `saved-${request.itemId}`,
        ...('orderPinned' in request ? { orderPinned: request.orderPinned } : {})
      })) }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    openListView();
    const order = () => [...screen.getByTestId('planning-board-resource-view').querySelectorAll<HTMLElement>('tbody tr')]
      .map(row => row.dataset.planningBoardItemId);
    expect(order()).toEqual(['a', 'c', 'b', 'd']);
    const source = within(screen.getByTestId('planning-board-item-d')).getByRole('button', { name: '資源CD 305を変更' });
    const pane = source.closest('[data-planning-board-resource-pane]')!;
    const target = screen.getByTestId('planning-board-item-a');
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, height: 40 } as DOMRect);
    fireEvent.pointerDown(source, { pointerId: 22, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pane, { pointerId: 22, clientX: 10, clientY: 21 });
    fireEvent.pointerUp(pane, { pointerId: 22, clientX: 10, clientY: 110 });
    expect(order()).toEqual(['d', 'a', 'c', 'b']);
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1));
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].items.map((item: { itemId: string }) => item.itemId)).toEqual(order());
    expect(mocks.resourceOrderBulk.mock.calls[0]![0].items[0]).toMatchObject({ itemId: 'd', orderPinned: true });
    expect(mocks.resourceOrder).not.toHaveBeenCalled();
  });

  it.each([true, false])('drag retains full-pane behavior and unique ranks with arrival filter %s', async (arrivalEnabled) => {
    localStorage.setItem('kiosk-planning-board-arrival-filter', JSON.stringify({ schemaVersion: 1, enabled: arrivalEnabled }));
    const data = fixture();
    data.items.forEach((item, index) => { item.alternateRank = index + 1; });
    data.items[1]!.arrived = false;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    let reply: ((value: unknown) => void) | undefined;
    mocks.resourceOrder.mockImplementation(() => new Promise((resolve) => { reply = resolve; }));
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));
    const source = within(screen.getByTestId('planning-board-item-d')).getByRole('button', { name: '資源CD 305を変更' });
    const pane = source.closest('[data-planning-board-resource-pane]')!;
    const target = screen.getByTestId('planning-board-item-c');
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, height: 40 } as DOMRect);
    fireEvent.pointerDown(source, { pointerId: 22, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pane, { pointerId: 22, clientX: 10, clientY: 21 });
    fireEvent.pointerUp(pane, { pointerId: 22, clientX: 10, clientY: 110 });
    expect(mocks.resourceOrder.mock.calls[0]![0]).toMatchObject({ itemId: 'd', targetItemId: 'c', placement: 'before' });
    expect(mocks.resourceOrder.mock.calls[0]![0]).not.toHaveProperty('visibleItemIds');
    if (arrivalEnabled) fireEvent.click(screen.getByRole('button', { name: '前工程が済んだものだけ表示' }));
    const ranks = () => ['a', 'b', 'c', 'd'].map((id) => within(screen.getByTestId(`planning-board-item-${id}`))
      .getByRole('button', { name: `部品${id}の個別指定` }).textContent);
    expect(ranks()).toEqual(['1', '2', '4', '3']);
    expect(new Set(ranks()).size).toBe(4);
    reply?.({ sourceRevision: data.sourceRevision, items: ['a', 'b', 'd', 'c'].map((id, index) => ({
      ...data.items.find((item) => item.itemId === id)!, alternateRank: index + 1, version: 3, itemRevision: `saved-${id}`
    })) });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('順序を保存しました'));
    expect(ranks()).toEqual(['1', '2', '4', '3']);
    expect(new Set(ranks()).size).toBe(4);
  });

  it('資源CD内の並べ替えを即時表示し、保存失敗時に元の順序へ戻す', async () => {
    let rejectResourceOrder: ((error: Error) => void) | undefined;
    mocks.resourceOrder.mockImplementation(() => new Promise((_resolve, reject) => {
      rejectResourceOrder = reject;
    }));
    const data = fixture(); data.items[1]!.arrived = false;
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD', exact: true }));

    const resourceView = screen.getByTestId('planning-board-resource-view');
    const rowIds = () => [...resourceView.querySelectorAll<HTMLElement>('tbody tr')]
      .map((row) => row.dataset.planningBoardItemId);
    expect(rowIds()).toEqual(['a', 'c', 'd']);
    const source = within(screen.getByTestId('planning-board-item-d')).getByRole('button', { name: '資源CD 305を変更' });
    const pane = source.closest('[data-planning-board-resource-pane]')!;
    const targetRow = screen.getByTestId('planning-board-item-a');
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [targetRow])
    });
    vi.spyOn(targetRow, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 140, height: 40 } as DOMRect);

    fireEvent.pointerDown(source, { pointerId: 21, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pane, { pointerId: 21, clientX: 10, clientY: 21 });
    fireEvent.pointerUp(pane, { pointerId: 21, clientX: 10, clientY: 110 });

    expect(rowIds()).toEqual(['d', 'a', 'c']);
    expect(within(screen.getByTestId('planning-board-item-a')).getByRole('button', { name: '部品aの個別指定' })).not.toBeDisabled();
    await waitFor(() => expect(mocks.resourceOrder.mock.calls[0]?.[0]).toMatchObject({
      itemId: 'd', targetItemId: 'a', placement: 'before'
    }));

    expect(mocks.resourceOrder.mock.calls[0]![0]).not.toHaveProperty('visibleItemIds');
    rejectResourceOrder?.(new Error('save failed'));
    await waitFor(() => expect(rowIds()).toEqual(['a', 'c', 'd']));
    expect(screen.getByRole('status')).toHaveTextContent('保存できませんでした');
  });

  it('区分内に工程が無い登録製番も、サーバーが返す機種名を製番登録ペインに出す', () => {
    const data = {
      ...fixture(),
      registeredFseibans: ['26-1041', '26-1042', '26-1050'],
      machineNames: { '26-1041': 'NVD-5000', '26-1042': 'NVD-5000', '26-1050': 'DAD3351XYZ-3724343' }
    };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    expect(within(drawer).getByRole('button', { name: /^26-1050 / })).toHaveTextContent('DAD3351XYZ-3724343');
    expect(within(drawer).queryByText('機種名未登録')).not.toBeInTheDocument();
  });

  it('機種名数字検索は入力時だけ候補を表示し、解除後も登録製番と選択を保持する', () => {
    const candidates = [
      {
        fseiban: 'CAND-200',
        machineName: '自動組立機 ＡＸ－２００',
        dueDate: '2026-09-12',
        completedProcessCount: 0,
        totalProcessCount: 1,
        isCompleted: false
      },
      {
        fseiban: 'CAND-80',
        machineName: '搬送装置 ＣＶ－８０',
        dueDate: '2026-09-13',
        completedProcessCount: 0,
        totalProcessCount: 1,
        isCompleted: false
      }
    ];
    mocks.candidates.mockReturnValue({
      data: {
        today: '2026-09-11',
        rangeStart: '2026-08-11',
        rangeEnd: '2026-10-11',
        completionFilter: 'incomplete',
        candidates
      },
      isLoading: false,
      isFetching: false,
      isError: false
    });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const machineNameSearch = within(drawer).getByTestId('planning-board-machine-name-search');
    expect(within(drawer).queryByRole('button', { name: '機種名で検索' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('CAND-200を登録候補に選択')).not.toBeInTheDocument();
    expect(within(drawer).getByText('26-1041', { exact: true })).toBeInTheDocument();
    fireEvent.click(within(machineNameSearch).getByRole('button', { name: '2', exact: true }));
    expect(within(drawer).getByLabelText('機種名数字検索値')).toHaveTextContent('2');

    expect(screen.getByLabelText('CAND-200を登録候補に選択')).toBeInTheDocument();
    expect(screen.queryByLabelText('CAND-80を登録候補に選択')).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('CAND-200を登録候補に選択'));
    expect(within(drawer).getByText('CAND-200 · 自動組立機 AX-200')).toBeInTheDocument();

    fireEvent.click(within(machineNameSearch).getByRole('button', { name: '入力を1文字削除' }));
    expect(screen.queryByLabelText('CAND-200を登録候補に選択')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('CAND-80を登録候補に選択')).not.toBeInTheDocument();
    expect(within(drawer).getByText('CAND-200 · 自動組立機 AX-200')).toBeInTheDocument();
  });

  it('納期候補を機種名でまとめ、複数選択を一括登録する', async () => {
    const candidates = [
      {
        fseiban: 'CAND-1',
        machineName: '長い機種名 これは36文字を超える末尾検索対象Ａ',
        dueDate: '2026-08-10',
        completedProcessCount: 0,
        totalProcessCount: 2,
        isCompleted: false
      },
      {
        fseiban: 'CAND-2',
        machineName: '長い機種名 これは36文字を超える末尾検索対象Ａ',
        dueDate: '2026-09-20',
        completedProcessCount: 0,
        totalProcessCount: 1,
        isCompleted: false
      },
      {
        fseiban: 'CAND-DONE',
        machineName: null,
        dueDate: '2026-09-21',
        completedProcessCount: 1,
        totalProcessCount: 1,
        isCompleted: true
      }
    ];
    mocks.candidates.mockImplementation((args: [{ completionFilter: string }]) => ({
      data: {
        today: '2026-09-11',
        rangeStart: '2026-08-11',
        rangeEnd: '2026-10-11',
        completionFilter: args[0]?.completionFilter,
        candidates
      },
      isLoading: false,
      isFetching: false,
      isError: false
    }));
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.change(within(drawer).getByRole('searchbox'), { target: { value: '末尾検索対象Ａ' } });
    expect(screen.getByRole('button', { name: /末尾検索対象Aの候補を閉じる/ })).toBeInTheDocument();
    const overdueCandidateCard = screen.getByLabelText('CAND-1を登録候補に選択').closest('label');
    expect(overdueCandidateCard).not.toBeNull();
    expect(overdueCandidateCard).toHaveTextContent('08/10');
    expect(overdueCandidateCard).toHaveTextContent('未登録');
    expect(overdueCandidateCard).not.toHaveTextContent('納期');
    expect(screen.queryByText(/期限超過/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('CAND-DONEを登録候補に選択')).not.toBeInTheDocument();

    fireEvent.change(within(drawer).getByRole('searchbox'), { target: { value: '末尾検索対象Ａ' } });
    expect(screen.getByLabelText('CAND-1を登録候補に選択')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('CAND-1を登録候補に選択'));
    fireEvent.click(screen.getByLabelText('CAND-2を登録候補に選択'));
    const register = screen.getByRole('button', { name: '選択した製番を登録' });
    await act(async () => { fireEvent.click(register); fireEvent.click(register); });

    expect(mocks.order).toHaveBeenCalledTimes(1);
    expect(mocks.order.mock.calls[0]?.[0]).toMatchObject({
      sourceRevision: 'board-1',
      fseibans: ['CAND-1', 'CAND-2'], addByDueDate: true
    });
  });

  it('一括登録失敗時は候補選択を保持し、カテゴリ切替時だけ選択を破棄する', async () => {
    const candidates = [{
      fseiban: 'CAND-FAIL',
      machineName: '機種Ｆ',
      dueDate: '2026-09-10',
      completedProcessCount: 0,
      totalProcessCount: 1,
      isCompleted: false
    }];
    mocks.candidates.mockReturnValue({
      data: {
        today: '2026-09-11',
        rangeStart: '2026-08-11',
        rangeEnd: '2026-10-11',
        completionFilter: 'incomplete',
        candidates
      },
      isLoading: false,
      isFetching: false,
      isError: false
    });
    mocks.order.mockRejectedValueOnce(new Error('save failed'));
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    fireEvent.change(screen.getByRole('searchbox', { name: '製番を検索' }), { target: { value: 'CAND' } });
    const candidateCheckbox = screen.getByLabelText('CAND-FAILを登録候補に選択');
    fireEvent.click(candidateCheckbox);
    fireEvent.click(screen.getByRole('button', { name: '選択した製番を登録' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('製番登録を保存できませんでした'));
    expect(candidateCheckbox).toBeChecked();

    selectToolbarOption('工程', '両方');
    await waitFor(() => expect(screen.getByLabelText('CAND-FAILを登録候補に選択')).not.toBeChecked());
  });

  it('登録済み99件でも候補を2件まとめて登録できる', async () => {
    const manyRegistered = Array.from({ length: 99 }, (_, index) => `REGISTERED-${index + 1}`);
    const board = fixture();
    mocks.snapshot.mockReturnValue({
      data: { ...board, registeredFseibans: manyRegistered, seibanOrder: manyRegistered, items: [] },
      isLoading: false,
      isError: false,
      refetch: mocks.refetch
    });
    mocks.candidates.mockReturnValue({
      data: {
        today: '2026-09-11',
        rangeStart: '2026-08-11',
        rangeEnd: '2026-10-11',
        completionFilter: 'incomplete',
        candidates: [
          { fseiban: 'CAND-LIMIT-1', machineName: null, dueDate: '2026-09-12', completedProcessCount: 0, totalProcessCount: 1, isCompleted: false },
          { fseiban: 'CAND-LIMIT-2', machineName: null, dueDate: '2026-09-13', completedProcessCount: 0, totalProcessCount: 1, isCompleted: false }
        ]
      },
      isLoading: false,
      isFetching: false,
      isError: false
    });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    fireEvent.change(screen.getByRole('searchbox', { name: '製番を検索' }), { target: { value: 'CAND' } });
    fireEvent.click(screen.getByLabelText('CAND-LIMIT-1を登録候補に選択'));
    fireEvent.click(screen.getByLabelText('CAND-LIMIT-2を登録候補に選択'));
    const registerButton = screen.getByRole('button', { name: '選択した製番を登録' });
    expect(registerButton).not.toBeDisabled();
    fireEvent.click(registerButton);
    await waitFor(() => expect(mocks.order).toHaveBeenCalledWith(expect.objectContaining({
      fseibans: ['CAND-LIMIT-1', 'CAND-LIMIT-2'], addByDueDate: true
    })));
  });

  it('資源CD表示は資源名を見出しに表示し、部品情報を上下2段にする', () => {
    renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));

    expect(screen.getByTestId('planning-board-resource-view')).toBeInTheDocument();
    expect(screen.getByTestId('planning-board-resource-view')).toHaveClass('xl:grid-cols-4');
    for (const checkbox of screen.getAllByRole('checkbox').filter((element) => element.getAttribute('aria-label')?.includes('を選択'))) {
      expect(checkbox).not.toBeChecked();
    }
    expect(screen.getByText('305（研削機Ａ）')).toBeInTheDocument();
    expect(screen.queryByText(/未完\d+件/)).not.toBeInTheDocument();
    expect(screen.queryByText(/合計分/)).not.toBeInTheDocument();
    expect(screen.getAllByText((_, element) => element?.tagName === 'SPAN' && element.textContent === '5個 · 20分').length).toBeGreaterThan(0);
    expect(screen.getAllByText('26-1041 · 自動組立機 AX-200')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: '資源CD 305を変更' })[0]).toHaveClass('text-[15px]', 'text-white');
    expect(screen.getByTestId('planning-board-item-a').querySelector('td:nth-child(3)')).toHaveTextContent('1305');
    expect(screen.getByTestId('planning-board-item-c').querySelector('td:nth-child(3)')).toHaveTextContent('2305');
  });

  it('Resource-CDの特別納期はtoolbarで相互排他し、行本体で付与・解除・置換できる', async () => {
    const baseItems = fixture().items;
    const itemA = baseItems.find((item) => item.itemId === 'a')!;
    mocks.overrides
      .mockResolvedValueOnce({
        sourceRevision: 'board-2',
        items: [{ ...itemA, specialDue: { kind: 'today' as const, expiresAt: '2099-09-12T00:00:00.000Z' }, itemRevision: 'revision-a-special-today', version: 3 }]
      })
      .mockResolvedValueOnce({
        sourceRevision: 'board-3',
        items: [{ ...itemA, specialDue: null, itemRevision: 'revision-a-special-cleared', version: 4 }]
      })
      .mockResolvedValueOnce({
        sourceRevision: 'board-4',
        items: [{ ...itemA, specialDue: { kind: 'overnight' as const, expiresAt: '2099-09-13T23:00:00.000Z' }, itemRevision: 'revision-a-special-overnight', version: 5 }]
      });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));

    const todayButton = screen.getByRole('button', { name: '今日中', exact: true });
    const overnightButton = screen.getByRole('button', { name: '朝まで', exact: true });
    const rowA = screen.getByTestId('planning-board-item-a');
    expect(screen.getByLabelText('朝までのアイテム件数')).toHaveTextContent('0件');
    expect(screen.getByLabelText('今日中のアイテム件数')).toHaveTextContent('0件');
    expect(todayButton).toHaveAttribute('aria-pressed', 'false');
    expect(overnightButton).toHaveAttribute('aria-pressed', 'false');
    expect(within(rowA).queryByText('今日中')).not.toBeInTheDocument();

    fireEvent.click(todayButton);
    expect(todayButton).toHaveAttribute('aria-pressed', 'true');
    expect(overnightButton).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(rowA);
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
    expect(mocks.overrides.mock.calls[0]?.[0]).toMatchObject({ items: [{ itemId: 'a', specialDue: 'today' }] });
    await waitFor(() => expect(within(rowA).getByText('今日中')).toBeInTheDocument());
    expect(screen.getByLabelText('今日中のアイテム件数')).toHaveTextContent('1件');
    expect(rowA).toHaveClass('outline-amber-300');

    fireEvent.click(rowA);
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(2));
    expect(mocks.overrides.mock.calls[1]?.[0]).toMatchObject({ items: [{ itemId: 'a', specialDue: null }] });
    await waitFor(() => expect(within(rowA).queryByText('今日中')).not.toBeInTheDocument());
    expect(screen.getByLabelText('今日中のアイテム件数')).toHaveTextContent('0件');
    expect(rowA).not.toHaveClass('outline-amber-300');

    fireEvent.click(todayButton);
    fireEvent.click(overnightButton);
    expect(todayButton).toHaveAttribute('aria-pressed', 'false');
    expect(overnightButton).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(rowA);
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(3));
    expect(mocks.overrides.mock.calls[2]?.[0]).toMatchObject({ items: [{ itemId: 'a', specialDue: 'overnight' }] });
    await waitFor(() => expect(screen.getByLabelText('朝までのアイテム件数')).toHaveTextContent('1件'));
    expect(screen.getByLabelText('今日中のアイテム件数')).toHaveTextContent('0件');
  });

  it('特別納期の保存中も同じ製番の別行・同じ行と他の製番を押した順に保存する', async () => {
    const item = fixture().items[0]!;
    let resolveFirst: ((value: unknown) => void) | undefined;
    mocks.overrides.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }));
    mocks.overrides.mockResolvedValueOnce({ sourceRevision: 'board-3' }).mockResolvedValueOnce({
      sourceRevision: 'board-4', items: [{ ...item, itemRevision: 'saved-special-2', version: 8,
        specialDue: { kind: 'overnight', expiresAt: '2099-09-13T23:00:00.000Z' } }]
    });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    fireEvent.click(screen.getByRole('button', { name: '今日中', exact: true }));
    const row = screen.getByTestId(`planning-board-item-${item.itemId}`);
    fireEvent.click(row);
    expect(within(row).getByText('今日中')).toBeInTheDocument();
    expect(row).toHaveClass('outline-amber-300');
    expect(screen.getByLabelText('今日中のアイテム件数')).toHaveTextContent('1件');
    fireEvent.click(screen.getByRole('button', { name: '朝まで', exact: true }));
    fireEvent.click(screen.getByTestId('planning-board-item-b'));
    fireEvent.click(row);
    expect(within(row).getByText('朝まで')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('planning-board-item-c'));
    expect(within(screen.getByTestId('planning-board-item-c')).getByText('朝まで')).toBeInTheDocument();
    expect(mocks.overrides).toHaveBeenCalledTimes(1);
    await act(async () => resolveFirst?.({ sourceRevision: 'board-2', items: [{ ...item,
      itemRevision: 'saved-special-1', version: 7,
      specialDue: { kind: 'today', expiresAt: '2099-09-12T00:00:00.000Z' } }] }));
    expect(mocks.overrides.mock.calls.map(([request]) => request.items[0])).toMatchObject([
      { itemId: 'a', specialDue: 'today' },
      { itemId: 'b', specialDue: 'overnight' },
      { itemId: 'a', itemRevision: 'saved-special-1', overrideVersion: 7, specialDue: 'overnight' },
      { itemId: 'c', specialDue: 'overnight' }
    ]);
    expect(within(row).getByText('朝まで')).toBeInTheDocument();
    fireEvent.click(row);
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(5));
    expect(mocks.overrides.mock.calls[4]?.[0].items[0]).toMatchObject({ itemId: 'a', itemRevision: 'saved-special-2', overrideVersion: 8, specialDue: null });
  });

  it.each([
    ['特別納期', false, false], ['特別納期', false, true], ['特別納期', true, false], ['特別納期', 'unread', false],
    ['一括変更', false, false], ['一括変更', false, true], ['一括変更', true, false], ['一括変更', 'unread', true]
  ] as const)('納期範囲の保存中に%sを受け付け、自分の保存だけを追う（他端末の変更 %s、再読遅延 %s）', async (action, conflict, delayed) => {
    const data = { ...fixture(), laneRevisions: { '305': 'old', '584': 'other' } };
    const before = data.items[1]!;
    before.alternateRank = 2;
    const saved = { ...before, previousItemRevision: before.itemRevision, previousOverrideVersion: before.version,
      itemRevision: 'due-b', version: 3, overrideVersion: 3, effectiveDueDate: '2026-09-11', alternateRank: null };
    const fresh = { ...data, sourceRevision: 'board-2', laneRevisions: { ...data.laneRevisions, '305': 'new' },
      items: data.items.map(row => row !== before ? row : conflict ? { ...saved, itemRevision: 'external', version: 4 } : saved) };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.refetch.mockResolvedValue({ data: fresh, isError: false });
    const onError = vi.fn(), originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
    vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation(options => originalQueue({
      ...options, onError: error => { onError(error); options.onError(error); }
    }));
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    const finish = await startDueSave('26-1041');
    const row = () => screen.getByTestId('planning-board-item-b');
    if (action === '一括変更') {
      fireEvent.click(within(row()).getByRole('button', { name: '資源CD 305を変更' }));
      fireEvent.click(within(screen.getByRole('dialog', { name: action })).getByRole('button', { name: '資源CD 584へ変更' }));
    } else {
      fireEvent.click(screen.getByRole('button', { name: '今日中', exact: true }));
      fireEvent.click(row());
      expect(within(row()).getByText('今日中')).toBeVisible();
    }
    expect(mocks.overrides).not.toHaveBeenCalled();
    if (conflict === 'unread') mocks.refetch.mockResolvedValue({ isError: true });
    else if (delayed) mocks.refetch.mockResolvedValueOnce({ isError: true });
    const applyFirst = action === '一括変更' && delayed;
    const editor = () => within(screen.getByRole('dialog', { name: action }));
    if (applyFirst) {
      fireEvent.click(editor().getByRole('button', { name: '適用' }));
      expect(editor().getByRole('button', { name: '資源CD 584へ変更' })).toBeDisabled();
      expect(mocks.overrides).not.toHaveBeenCalled();
    }
    await finish({ scopeRevision: 'scope-due-2', items: [saved] });
    if (action === '一括変更' && !applyFirst) {
      expect(mocks.overrides).not.toHaveBeenCalled();
      fireEvent.click(editor().getByRole('button', { name: '適用' }));
    }
    if (conflict) {
      expect(await screen.findAllByText(conflict === 'unread' ? '最新状態を取得できなかったため保存しませんでした' : 'ほかの変更と重なったため保存しませんでした')).toHaveLength(1);
      expect(onError).toHaveBeenCalledOnce();
      expect(mocks.overrides).not.toHaveBeenCalled();
      expect(within(row()).queryByText('今日中')).not.toBeInTheDocument();
      if (conflict === 'unread') {
        expect(screen.getByRole('button', { name: '最新状態を取得' })).toBeVisible();
        if (action === '一括変更') expect(editor().getByRole('button', { name: '資源CD 584へ変更' })).toBeVisible();
        fireEvent.click(screen.getByRole('button', { name: 'ガント', exact: true }));
        expect(screen.getByText('最新状態を取得できなかったため保存しませんでした')).toBeVisible();
      }
    } else {
      await waitFor(() => expect(mocks.overrides).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        laneRevisions: expect.objectContaining({ '305': 'new' }),
        items: [expect.objectContaining({ itemId: 'b', itemRevision: 'due-b', overrideVersion: 3,
          ...(action === '一括変更' ? { resourceCd: '584' } : { specialDue: 'today' }) })]
      })));
    }
  });

  it.each([
    ['動かす棒の製番', 'sent'], ['行き先の機械の別の製番', 'destination'], ['元の機械の別の製番', 'source'],
    ['読み直しが1回失敗', 'retry'], ['他端末が同じ棒を変更', 'conflict']
  ] as const)('区切りをまたぐ移動を納期範囲の保存中に受け付ける（%s）', async (_name, scenario) => {
    const data = { ...fixture(), laneRevisions: { '305': 'old', '584': 'other' } };
    const [a, , , d] = data.items;
    d!.originalResourceCd = '584';
    d!.specialDue = { kind: 'today', expiresAt: '2099-10-14T15:00:00Z' };
    // The saving seiban is always 26-1041; in these two cases the moved bar belongs to another one.
    if (scenario === 'destination') { a!.fseiban = '26-1042'; data.items[1]!.fseiban = '26-1042'; d!.fseiban = '26-1041'; }
    if (scenario === 'source') a!.fseiban = '26-1042';
    const { fresh, reply } = dueBoards(data, '26-1041', scenario === 'conflict' ? 'a' : undefined);
    mocks.overrides.mockImplementation(async payload => ({ sourceRevision: 'board-3', laneRevisions: { '305': 'moved-305', '584': 'moved-584' },
      items: [{ ...fresh.items.find(row => row.itemId === 'a')!, effectiveResourceCd: payload.items[0].resourceCd, alternateRank: null,
        itemRevision: `override-${mocks.overrides.mock.calls.length}`, version: 9 }] }));
    render(<ProductionScheduleGrindingPlanningBoardPage />);
    const finish = await startDueSave('26-1041');
    const bar = () => screen.getByTestId('planning-gantt-bar-a');
    const lane = (resource: string) => screen.getByTestId(`planning-forward-lane-${resource}`);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [lane('584')]) });
    const source = bar();
    fireEvent.pointerDown(source, { pointerId: 42, clientX: 0, clientY: 20, button: 0 });
    fireEvent.pointerMove(source, { pointerId: 42, clientX: 0, clientY: 120 });
    fireEvent.pointerUp(source, { pointerId: 42, clientX: 0, clientY: 120 });
    await waitFor(() => expect(lane('584')).toContainElement(bar()));
    const changed = a!.fseiban === '26-1041';
    if (changed) expect(mocks.overrides).not.toHaveBeenCalled();
    if (scenario === 'retry') mocks.refetch.mockResolvedValueOnce({ isError: true });
    await finish(reply);
    if (scenario === 'conflict') {
      expect(await screen.findAllByText('ほかの変更と重なったため保存しませんでした')).toHaveLength(1);
      expect(mocks.overrides).not.toHaveBeenCalled();
      await waitFor(() => expect(lane('305')).toContainElement(bar()));
      expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeDisabled();
      return;
    }
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
    expect(mocks.overrides.mock.calls[0]![0]).toMatchObject({ laneRevisions: fresh.laneRevisions,
      items: [{ itemId: 'a', resourceCd: '584', itemRevision: changed ? 'due-a' : 'revision-a', overrideVersion: changed ? 3 : 2 }] });
    await waitFor(() => expect(screen.getByRole('button', { name: '↶ 戻す' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '↶ 戻す' }));
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(2));
    expect(mocks.overrides.mock.calls[1]![0].items).toEqual([expect.objectContaining({ itemId: 'a', resourceCd: '305' })]);
    await waitFor(() => expect(lane('305')).toContainElement(bar()));
  });

  it.each([['選ぶ', 2], ['消す', null]] as const)('納期範囲の保存中に順位を%sと、保存の後に新しい版で1回だけ送る', async (_name, rank) => {
    const data = { ...fixture(), laneRevisions: { '305': 'old', '584': 'other' } };
    // b is alone on its lane, so choosing a number writes the rank itself instead of reordering bars.
    data.items[1]!.alternateRank = 2;
    data.items.forEach(row => { if (row.itemId !== 'b') row.originalResourceCd = '584'; });
    const { fresh, reply } = dueBoards(data, '26-1041');
    mocks.rank.mockImplementation(() => new Promise(() => {}));
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    const finish = await startDueSave('26-1041');
    chooseResourceRank('部品b', rank);
    const sent = () => mocks.rank.mock.calls.map(([body]) => body);
    expect(sent()).toHaveLength(0);
    await finish(reply);
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]).toMatchObject({ alternateRank: rank, laneRevisions: { '305': fresh.laneRevisions['305'] } });
    expect(JSON.stringify(sent()[0])).toContain('"itemRevision":"due-b","overrideVersion":3');
  });

  it.each([['1回だけ送る', false], ['別の端末が固定を変えていたら送らない', true]] as const)('納期範囲の保存中に並びの変わる番号を選ぶと、保存の後に新しい版で%s', async (_name, pinned) => {
    const data = { ...fixture(), laneRevisions: { '305': 'old', '584': 'other' } };
    data.items.forEach((row, i) => { row.alternateRank = i + 1; });
    const { fresh, reply } = dueBoards(data, '26-1041');
    if (pinned) fresh.items = fresh.items.map(row => row.itemId === 'b' ? { ...row, itemRevision: 'external', version: 4, orderPinned: true } : row);
    mocks.placements.mockReturnValue(true);
    const put = vi.spyOn(api, 'put').mockImplementation(() => new Promise(() => {}));
    try {
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
      const finish = await startDueSave('26-1041', ['source-a', 'source-b']);
      chooseResourceRank('部品b', 1);
      expect(put).not.toHaveBeenCalled();
      await finish(reply);
      if (pinned) {
        expect(await screen.findAllByText('ほかの変更と重なったため保存しませんでした')).toHaveLength(1);
        expect(put).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => expect(put).toHaveBeenCalledOnce());
      expect(put.mock.calls[0]![1]).toMatchObject({ placements: [{ items: [{ itemId: 'b', itemRevision: 'due-b', overrideVersion: 3 }] }] });
      expect(screen.queryByText('ほかの変更と重なったため保存しませんでした')).not.toBeInTheDocument();
    } finally { put.mockRestore(); mocks.placements.mockReturnValue(false); }
  });

  it('一覧の読み込みに失敗している間に特別納期を押すと、保存せずに知らせる', () => {
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isError: true, refetch: mocks.refetch });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    fireEvent.click(screen.getByRole('button', { name: '今日中', exact: true }));
    fireEvent.click(screen.getByTestId('planning-board-item-a'));
    expect(screen.getByRole('status')).toHaveTextContent('最新状態を取得できませんでした');
    expect(mocks.overrides).not.toHaveBeenCalled();
  });

  it('成功通知は2.5秒で消え、後発通知を古いtimerが消さず、エラーは残る', async () => {
    vi.useFakeTimers();
    try {
      const view = renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
      const selectRank = async (rank: number) => {
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: '部品bの個別指定' }));
        });
        const picker = screen.getByRole('dialog', { name: '順位を選択' });
        await act(async () => {
          fireEvent.click(within(picker).getByRole('button', { name: String(rank), exact: true }));
          await Promise.resolve();
          await Promise.resolve();
        });
      };

      await selectRank(1);
      expect(screen.getByText('個別順位を保存しました。')).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(1_000));
      await selectRank(2);
      expect(screen.getByText('個別順位を保存しました。')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1_600));
      expect(screen.getByText('個別順位を保存しました。')).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(900));
      expect(screen.queryByText('個別順位を保存しました。')).not.toBeInTheDocument();

      mocks.rank.mockRejectedValueOnce(new Error('rank save failed'));
      await selectRank(3);
      expect(screen.getByRole('status')).toHaveTextContent('保存できませんでした');
      act(() => vi.advanceTimersByTime(10_000));
      expect(screen.getByRole('status')).toHaveTextContent('保存できませんでした');
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('同一scopeの背景再取得中も資源CD編集をロックしない', () => {
    mocks.snapshot.mockReturnValue({
      data: fixture(),
      isLoading: false,
      isFetching: true,
      isError: false,
      isPlaceholderData: false,
      scopeReady: true,
      refetch: mocks.refetch
    });
    renderSeibanBoard();

    const resourceButton = screen.getAllByRole('button', { name: '資源CD 305を変更' })[0]!;
    expect(resourceButton).not.toBeDisabled();
    fireEvent.click(resourceButton);
    expect(screen.getByRole('dialog', { name: '一括変更' })).toBeInTheDocument();
  });

  it('資源CD chipのdragは別paneへのdrop時に既存override経路を1回だけ呼ぶ', async () => {
    const responseItem = {
      ...fixture().items[0]!,
      effectiveResourceCd: '584',
      itemRevision: 'revision-a-after-drag',
      version: 3
    };
    mocks.overrides.mockResolvedValueOnce({ sourceRevision: 'board-2', items: [responseItem] });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));

    const source = screen.getAllByRole('button', { name: '資源CD 305を変更' })[0]!;
    const sourcePane = source.closest('[data-planning-board-resource-pane]')!;
    const targetPane = screen.getByTestId('planning-board-resource-view').querySelector('[data-resource-code="584"]')!;
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [targetPane])
    });

    fireEvent.pointerDown(source, { pointerId: 11, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(sourcePane, { pointerId: 11, clientX: 21, clientY: 10 });
    fireEvent.pointerUp(sourcePane, { pointerId: 11, clientX: 21, clientY: 10 });
    fireEvent.click(source);

    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
    expect(mocks.overrides.mock.calls[0]?.[0]).toMatchObject({
      sourceRevision: 'board-1',
      items: [{ itemId: 'a', itemRevision: 'revision-a', overrideVersion: 2, resourceCd: '584' }]
    });
    await waitFor(() => expect(screen.getAllByRole('button', { name: '資源CD 584を変更' })).toHaveLength(1));
  });

  it('資源CD chipのdrag保存失敗時は元のpane表示へ戻す', async () => {
    mocks.overrides.mockRejectedValueOnce(new Error('drag save failed'));
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));

    const source = screen.getAllByRole('button', { name: '資源CD 305を変更' })[0]!;
    const sourcePane = source.closest('[data-planning-board-resource-pane]')!;
    const targetPane = screen.getByTestId('planning-board-resource-view').querySelector('[data-resource-code="584"]')!;
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: vi.fn(() => [targetPane])
    });
    fireEvent.pointerDown(source, { pointerId: 12, button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(sourcePane, { pointerId: 12, clientX: 21, clientY: 10 });
    fireEvent.pointerUp(sourcePane, { pointerId: 12, clientX: 21, clientY: 10 });

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('保存できませんでした'));
    await waitFor(() => expect(screen.getAllByRole('button', { name: '資源CD 305を変更' })).toHaveLength(4));
  });

  it.each([3650, 3651])('+暦日 %i の上限をプレビューと保存で検証する', async (days) => {
    renderSeibanBoard();
    selectAllBoardItems();
    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '+暦日' }));
    const input = within(dialog).getByRole('spinbutton', { name: '加算日数' });
    expect(input).toHaveAttribute('max', '3650');
    fireEvent.change(input, { target: { value: String(days) } });
    expect(within(dialog).queryAllByText(/入力エラー/).length > 0).toBe(days > 3650);
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));
    if (days > 3650) {
      expect(mocks.overrides).not.toHaveBeenCalled();
      expect(within(dialog).getByRole('alert')).toHaveTextContent('加算日数は1以上3650以下の整数で入力してください。');
    } else {
      await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
      expect(mocks.overrides.mock.calls[0]?.[0].items).toEqual(expect.arrayContaining([
        expect.objectContaining({ due: { kind: 'offsetDays', days: 3650 } })
      ]));
    }
  });

  it('+暦日の同期連打は1回だけ保存し、適用ボタンを保存完了までbusyにする', async () => {
    let resolve!: (value: unknown) => void;
    mocks.overrides.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    renderSeibanBoard();
    selectAllBoardItems();
    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '+暦日' }));
    const apply = within(dialog).getByRole('button', { name: '適用' });
    act(() => { fireEvent.click(apply); fireEvent.click(apply); });
    expect(apply).toBeDisabled();
    expect(apply).toHaveAttribute('aria-busy', 'true');
    expect(mocks.overrides).toHaveBeenCalledTimes(1);
    expect(mocks.overrides.mock.calls[0]?.[0].items).toEqual(expect.arrayContaining([
      expect.objectContaining({ due: { kind: 'offsetDays', days: 1 } })
    ]));
    await act(async () => resolve({ sourceRevision: 'board-2' }));
    expect(mocks.overrides).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog', { name: '一括変更' })).not.toBeInTheDocument();
  });

  it('製番登録のクリックとEnter連打を無視し、自分で登録済みの製番にもエラーを出さない', async () => {
    let resolve!: (value: unknown) => void;
    mocks.order.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    const register = within(drawer).getByRole('button', { name: '登録' });
    act(() => { fireEvent.click(register); fireEvent.keyDown(input, { key: 'Enter' }); fireEvent.click(register); });
    expect(mocks.order).toHaveBeenCalledTimes(1);
    expect(within(drawer).queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => resolve({ sourceRevision: 'board-2', seibanOrder: ['26-1043', '26-1041', '26-1042'] }));
    fireEvent.change(input, { target: { value: '26-1043' } });
    await act(async () => { fireEvent.click(register); });
    expect(mocks.order).toHaveBeenCalledTimes(1);
    expect(within(drawer).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('資源CD変更はPUT完了前に表示し、保存失敗時は元へ戻す', async () => {
    let resolveOverrides: ((value: { sourceRevision: string }) => void) | undefined;
    mocks.overrides.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOverrides = resolve;
    }));
    renderSeibanBoard();
    selectAllBoardItems();

    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));
    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
    expect(screen.getAllByRole('button', { name: '資源CD 584を変更' }).length).toBeGreaterThan(0);

    resolveOverrides?.({ sourceRevision: 'board-2' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '一括変更' })).not.toBeInTheDocument());
  });

  it('資源CDの保存中も順位変更を即時表示し、保存された版で続ける', async () => {
    const item = fixture().items[1]!;
    let resolveOverride: ((value: unknown) => void) | undefined;
    mocks.overrides.mockImplementationOnce(() => new Promise((resolve) => { resolveOverride = resolve; }));
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    fireEvent.click(within(screen.getByTestId('planning-board-item-b')).getByRole('button', { name: '資源CD 305を変更' }));
    const editor = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(editor).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.click(within(editor).getByRole('button', { name: '適用' }));
    expect(within(editor).getByRole('button', { name: '適用' })).toHaveAttribute('aria-busy', 'true');
    fireEvent.click(within(editor).getByRole('button', { name: 'キャンセル' }));
    expect(within(screen.getByTestId('planning-board-item-b')).getByRole('button', { name: '資源CD 584を変更' })).toBeInTheDocument();
    chooseResourceRank('部品b', 2);
    expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('1');
    expect(mocks.rank).not.toHaveBeenCalled();
    await act(async () => resolveOverride?.({ sourceRevision: 'board-2', items: [{ ...item,
      effectiveResourceCd: '584', itemRevision: 'resource-b-3', version: 3 }] }));
    expect(mocks.rank).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'b', itemRevision: 'resource-b-3', overrideVersion: 3, alternateRank: 2 }));
    expect(within(screen.getByTestId('planning-board-item-b')).getByRole('button', { name: '資源CD 584を変更' })).toBeInTheDocument();
  });

  it('資源CD変更の保存失敗時は元の表示へ戻す', async () => {
    mocks.overrides.mockRejectedValueOnce(new Error('override save failed'));
    renderSeibanBoard();
    selectAllBoardItems();

    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));
    await waitFor(() => expect(within(screen.getByRole('dialog', { name: '一括変更' })).getByRole('alert')).toHaveTextContent('保存できませんでした'));
    await waitFor(() => expect(screen.getAllByRole('button', { name: '資源CD 305を変更' }).length).toBeGreaterThan(0));
  });

  it('資源CD変更の保存済みレスポンスを保持し、遅い古いGETで元へ戻さない', async () => {
    const responseItems = fixture().items.map((item) => ({
      ...item,
      effectiveResourceCd: '584',
      itemRevision: `revision-${item.itemId}-after-override`,
      version: 3,
      alternateRank: null
    }));
    mocks.overrides.mockResolvedValueOnce({ sourceRevision: 'board-1', items: responseItems });
    const view = renderSeibanBoard();
    selectAllBoardItems();

    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '一括変更' })).not.toBeInTheDocument());
    expect(screen.getAllByRole('button', { name: '資源CD 584を変更' })).toHaveLength(4);

    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isError: false, isPlaceholderData: false, refetch: mocks.refetch });
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getAllByRole('button', { name: '資源CD 584を変更' })).toHaveLength(4);
  });

  it('rank-only write-queue refresh keeps load only for its own saved board revision', async () => {
    const invalidate = vi.spyOn(QueryClient.prototype, 'invalidateQueries');
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank('部品b', 1);

    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    expect(mocks.refetch).toHaveBeenCalledExactlyOnceWith({ loadUnaffectedRevision: 'board-1' });
    expect(invalidate.mock.calls.filter(([filters]) =>
      filters?.queryKey === productionScheduleQueryKeys.grindingPlanningBoardLoadAll)).toHaveLength(0);
  });

  it('保存後は別表示のキャッシュを再取得せずstaleにする', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } });
    const otherKey = productionScheduleQueryKeys.grindingPlanningBoard({ category: 'grinding', view: 'seiban' });
    const fetchOther = vi.fn().mockResolvedValue(fixture());
    await client.fetchQuery({ queryKey: otherKey, queryFn: fetchOther });
    const otherQuery = client.getQueryCache().find({ queryKey: otherKey, exact: true })!;
    expect(otherQuery.isStale()).toBe(false);
    renderComponent(<ProductionScheduleGrindingPlanningBoardPage />, {
      wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    });
    openListView();

    chooseResourceRank('部品b', 1);

    await waitFor(() => expect(mocks.refetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(otherQuery.isStale()).toBe(true));
    expect(otherQuery.state.isInvalidated).toBe(true);
    expect(fetchOther).toHaveBeenCalledTimes(1);
  });

  it('資源CD表示の個別順位は保存中に即時反映し、再取得後にserver値へ収束する', async () => {
    let current = fixture();
    let resolveRank: ((value: GrindingPlanningBoardRankResponse) => void) | undefined;
    mocks.snapshot.mockImplementation(() => ({
      data: current,
      isLoading: false,
      isError: false,
      refetch: mocks.refetch
    }));
    mocks.rank.mockImplementationOnce(
      (payload: { itemId: string; itemRevision: string; overrideVersion: number; alternateRank: number | null }) =>
        new Promise((resolve) => {
          resolveRank = resolve;
          void payload;
        })
    );

    const view = renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    const rankButton = chooseResourceRank('部品b', 1);

    expect(rankButton).toHaveTextContent('1');
    const rankedRow = screen.getByTestId('planning-board-item-b');
    const earlierRow = screen.getByTestId('planning-board-item-a');
    expect(Boolean(rankedRow.compareDocumentPosition(earlierRow) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    expect(rankButton).not.toBeDisabled();

    await act(async () => {
      resolveRank?.({ sourceRevision: 'board-1', itemId: 'b', itemRevision: 'revision-b-after-rank', overrideVersion: 3, alternateRank: 1 });
    });
    expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('1');
    expect(screen.getByRole('button', { name: '部品bの個別指定' })).not.toBeDisabled();

    current = fixture();
    const refreshedItem = current.items.find((item) => item.itemId === 'b')!;
    current.items[0]!.alternateRank = 1;
    refreshedItem.alternateRank = 2;
    refreshedItem.itemRevision = 'revision-b-after-rank';
    refreshedItem.version = 3;
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    await waitFor(() => expect(screen.getByRole('button', { name: '部品bの個別指定' })).not.toBeDisabled());
    expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('2');
  });

  it('資源CD表示の個別順位は保存失敗時に元の表示へ戻る', async () => {
    mocks.rank.mockRejectedValueOnce(new Error('rank save failed'));
    renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    const rankButton = chooseResourceRank('部品b', 1);
    expect(rankButton).toHaveTextContent('1');

    await waitFor(() => expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('-'));
    const restoredRow = screen.getByTestId('planning-board-item-a');
    const failedRow = screen.getByTestId('planning-board-item-b');
    expect(Boolean(restoredRow.compareDocumentPosition(failedRow) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  });

  it('保存成功のrevision/versionでGET未完了でも同一行・別行の次操作を送る', async () => {
    renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank('部品b', 1);
    await waitFor(() => expect(screen.getByRole('button', { name: '部品bの個別指定' })).not.toBeDisabled());

    chooseResourceRank('部品b', 2);
    await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(2));
    expect(mocks.rank.mock.calls[1]?.[0]).toMatchObject({ itemId: 'b', itemRevision: 'revision-b-after-rank-3', overrideVersion: 3, alternateRank: 2 });

    const otherRankButton = screen.getByRole('button', { name: '部品cの個別指定' });
    await waitFor(() => expect(otherRankButton).not.toBeDisabled());
    chooseResourceRank('部品c', 3);
    // Only b holds a rank, so the third position is the one after b.
    await waitFor(() => expect(mocks.resourceOrderBulk).toHaveBeenCalledTimes(1));
    const { movedIds, items } = mocks.resourceOrderBulk.mock.calls[0]![0];
    expect(movedIds).toEqual(['c']);
    expect(items.slice(0, 2)).toMatchObject([{ itemId: 'b', itemRevision: 'revision-b-after-rank-4', overrideVersion: 4 }, { itemId: 'c', itemRevision: 'revision-c', overrideVersion: 2 }]);

    expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('1');
  });

  it('確定済み順位を保持したまま次操作の保存失敗を元へ戻す', async () => {
    mocks.rank.mockImplementationOnce(async () => ({ sourceRevision: 'board-1', itemId: 'b', itemRevision: 'revision-b-after-rank-3', overrideVersion: 3, alternateRank: 1 }));
    mocks.rank.mockRejectedValueOnce(new Error('second rank save failed'));
    renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank('部品b', 1);
    await waitFor(() => expect(screen.getByRole('button', { name: '部品bの個別指定' })).not.toBeDisabled());
    chooseResourceRank('部品b', 2);
    await waitFor(() => expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('1'));
    expect(mocks.rank.mock.calls[1]?.[0]).toMatchObject({ itemId: 'b', itemRevision: 'revision-b-after-rank-3', overrideVersion: 3, alternateRank: 2 });
  });

  // 順位を選ぶ操作は、ドラッグの並べ替えと同じ保存を1回だけ送り、選んだ順位を番号としては送らない。
  it.each([
    ['番号が飛び飛び', 'a', 3, ['b', 'c', 'a', 'd'], {}],
    ['テスト加工の位置', 'a', 3, ['b', 'test', 'a', 'c', 'd'], { test: 150_000 }],
    ['番号の無い棒', 'a', 2, ['b', 'a', 'c', 'd'], { ranks: [null, 1, 2, 3] }],
    ['番号の無い棒を番号つきの直後', 'd', 4, ['a', 'b', 'c', 'd'], { ranks: [1, 2, 3, null] }]
  ] as const)('順位を選ぶと表のその位置に出る(%s)', async (_name, id, rank, order, setup: { ranks?: readonly (number | null)[]; test?: number }) => {
    const data = fixture();
    data.items.forEach((row, index) => { const slot = (setup.ranks ?? [1, 2, 3, 4])[index]; row.isCompleted = false; row.alternateRank = slot == null ? null : slot * 65_536; });
    if (setup.test) data.testBars = [{ kind: 'test' as const, itemId: 'test:00000000-0000-4000-8000-000000000305', itemRevision: 'test-r1', version: 1, sequence: 1,
      name: 'テスト1', resourceCd: '305', minutes: 30, alternateRank: setup.test, isCompleted: false, completedAt: null, deletedAt: null } as never];
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank(`部品${id}`, rank);
    order.forEach((item, index) => { if (item !== 'test') expect(screen.getByRole('button', { name: `部品${item}の個別指定` })).toHaveTextContent(String(index + 1)); });
    await waitFor(() => expect(mocks.resourceOrder.mock.calls.length + mocks.resourceOrderBulk.mock.calls.length).toBe(1));
    expect(mocks.rank).not.toHaveBeenCalled();
  });

  it('納期の区分で置けない順位を選ぶと、いちばん近い順位に置き、動かないときは知らせる', async () => {
    const data = fixture();
    data.items.forEach((row, index) => { row.isCompleted = false; row.alternateRank = (index + 1) * 65_536; if (index < 2) row.specialDue = { kind: 'today', expiresAt: '2099-01-01T00:00:00.000Z' }; });
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank('部品c', 1);
    expect(await screen.findByText('並びの決まりで1番目には置けません。')).toBeInTheDocument();
    expect(mocks.resourceOrder).not.toHaveBeenCalled();
    chooseResourceRank('部品d', 1);
    expect(screen.getByRole('button', { name: '部品dの個別指定' })).toHaveTextContent('3');
    await waitFor(() => expect(mocks.resourceOrder).toHaveBeenCalledOnce());
  });

  it('保存済み順位は古いGETやGETエラーで元へ戻さない', async () => {
    let current = fixture();
    mocks.snapshot.mockImplementation(() => ({ data: current, isLoading: false, isError: false, isPlaceholderData: false, refetch: mocks.refetch }));
    const view = renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank('部品b', 1);
    await waitFor(() => expect(screen.getByRole('button', { name: '部品bの個別指定' })).not.toBeDisabled());

    current = fixture();
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('1');

    mocks.snapshot.mockReturnValue({ data: current, isLoading: false, isError: true, isPlaceholderData: false, refetch: mocks.refetch });
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(screen.getByRole('button', { name: '部品bの個別指定' })).toHaveTextContent('1');
  });

  it('同一scopeの背景再取得中は順位を変更でき、placeholder中は変更しない', async () => {
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isFetching: true, isError: false, isPlaceholderData: false, scopeReady: false, refetch: mocks.refetch });
    const initialView = renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
    chooseResourceRank('部品b', 1);
    await waitFor(() => expect(mocks.rank).toHaveBeenCalledTimes(1));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('個別順位を保存しました'));
    mocks.rank.mockReset();
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isFetching: true, isError: false, isPlaceholderData: true, scopeReady: false, refetch: mocks.refetch });
    initialView.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getAllByRole('button', { name: '資源CD' }).at(-1)!);
    const placeholderRankButton = screen.getAllByRole('button', { name: '部品bの個別指定' }).at(-1)!;
    fireEvent.click(placeholderRankButton);
    expect(mocks.rank).not.toHaveBeenCalled();
    expect(placeholderRankButton).toHaveTextContent('1');
    expect(placeholderRankButton).toBeDisabled();
    initialView.unmount();
  });

  it('製番カード表示も同じ個別順位overlayで保存中に即時反映する', async () => {
    let resolveRank: ((value: GrindingPlanningBoardRankResponse) => void) | undefined;
    mocks.rank.mockImplementationOnce(
      (payload: { itemId: string; itemRevision: string; overrideVersion: number; alternateRank: number | null }) =>
        new Promise((resolve) => {
          resolveRank = resolve;
          void payload;
        })
    );
    renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '製番26-1041を広げる' }));
    const rankSelect = screen.getByRole('combobox', { name: '部品bの個別指定' });
    fireEvent.change(rankSelect, { target: { value: '1' } });

    expect(screen.getByRole('combobox', { name: '部品bの個別指定' })).toHaveValue('1');
    expect(screen.getByRole('combobox', { name: '部品bの個別指定' })).not.toBeDisabled();
    await act(async () => {
      resolveRank?.({ sourceRevision: 'board-1', itemId: 'b', itemRevision: 'revision-b-after-rank', overrideVersion: 3, alternateRank: 1 });
    });
    expect(screen.getByRole('combobox', { name: '部品bの個別指定' })).toHaveValue('1');
    expect(screen.getByRole('combobox', { name: '部品bの個別指定' })).not.toBeDisabled();
  });

  it('1件の選択と開閉では他の製番・行を再計算しない', () => {
    const sortSpy = vi.spyOn(planningBoardSorting, 'sortGrindingPlanningBoardItems');
    const dueSpy = vi.spyOn(planningBoardSorting, 'resolveGrindingPlanningBoardDueDate');
    const resourceSpy = vi.spyOn(planningBoardSorting, 'resolveGrindingPlanningBoardResource');
    try {
      renderSeibanBoard();
      sortSpy.mockClear();
      dueSpy.mockClear();
      resourceSpy.mockClear();

      fireEvent.click(screen.getByLabelText('部品aを選択'));

      expect(sortSpy).not.toHaveBeenCalled();
      expect(screen.getByLabelText('部品aを選択')).toBeChecked();
      expect(screen.getByText('1件')).toBeInTheDocument();
      expect(dueSpy).toHaveBeenCalledTimes(1);
      expect(dueSpy.mock.calls.every(([item]) => item.itemId === 'a')).toBe(true);
      expect(resourceSpy).toHaveBeenCalledTimes(1);
      expect(resourceSpy.mock.calls.every(([item]) => item.itemId === 'a')).toBe(true);

      sortSpy.mockClear();
      dueSpy.mockClear();
      resourceSpy.mockClear();
      fireEvent.click(screen.getByRole('button', { name: '製番26-1041の明細を閉じる' }));

      expect(sortSpy).not.toHaveBeenCalled();
      expect(dueSpy).not.toHaveBeenCalled();
      expect(resourceSpy).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
      expect(screen.getByText('対象 1件')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'キャンセル' }));
    } finally {
      sortSpy.mockRestore();
      dueSpy.mockRestore();
      resourceSpy.mockRestore();
    }
  });


  it('資源CD表示で1件を選択しても他の行を再描画しない', () => {
    const data = { ...fixture(), view: 'resource' as const };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const dueSpy = vi.spyOn(planningBoardSorting, 'resolveGrindingPlanningBoardDueDate');
    try {
      renderSeibanBoard();
      fireEvent.click(screen.getByRole('button', { name: '資源CD' }));
      dueSpy.mockClear();
      fireEvent.click(screen.getByLabelText('部品aを選択'));
      expect(screen.getByLabelText('部品aを選択')).toBeChecked();
      expect(dueSpy).toHaveBeenCalledTimes(1);
      expect(dueSpy.mock.calls[0]?.[0].itemId).toBe('a');
      expect(mocks.overrides).not.toHaveBeenCalled();
    } finally { dueSpy.mockRestore(); }
  });

  it('対象を一括変更すると開いた時点のrevisionとversionを送る', async () => {
    renderSeibanBoard();
    selectAllBoardItems();

    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));

    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
    expect(mocks.overrides.mock.calls[0]?.[0]).toMatchObject({ sourceRevision: 'board-1' });
    expect(mocks.overrides.mock.calls[0]?.[0].items).toHaveLength(4);
    expect(mocks.overrides.mock.calls[0]?.[0].items[0]).toMatchObject({ overrideVersion: 2, resourceCd: '584' });
  });

  it('左ペインの製番解除後も工程切替時の選択状態を保つ', async () => {
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getAllByRole('button', { name: /^26-1041/ })[0]!);
    expect(screen.queryByTestId('planning-board-seiban-26-1041')).not.toBeInTheDocument();

    fireEvent.click(within(drawer).getByRole('button', { name: '製番登録ペインを閉じる' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '工程', exact: true })).toBeEnabled());
    selectToolbarOption('工程', '両方');
    expect(screen.getByText('0件')).toBeInTheDocument();
  });

  it('drawerで選んだ単一製番の納期詳細を開き、picker開始時の版を送る', async () => {
    const dueRefetch = vi.fn().mockResolvedValue({ isError: false });
    const detail = {
      fseiban: '26-1041',
      machineName: '自動組立機 ＡＸ－２００',
      dueDate: '2026-09-15',
      processingTypeDueDates: [{ processingType: '研削', dueDate: '2026-09-16' }],
      parts: []
    };
    mocks.dueDetail.mockReturnValue({
      data: {
        original: { ...detail, dueDate: '2026-09-12' },
        alternate: detail,
        sourceGenerationToken: 'source-due-1',
        scopeRevision: 'scope-due-1'
      },
      isLoading: false,
      isError: false,
      refetch: dueRefetch
    });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getAllByRole('button', { name: /^26-1041/ })[0]!);
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));

    expect(screen.getByRole('complementary', { name: '製番納期アシスト' })).toBeInTheDocument();
    expect(screen.getByText('対象製番:')).toBeInTheDocument();
    const dueButton = screen.getByRole('button', { name: /納期日:/ });
    fireEvent.click(dueButton);
    fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));

    await waitFor(() => expect(mocks.dueScope).toHaveBeenCalledTimes(1));
    expect(mocks.dueScope.mock.calls[0]?.[0]).toMatchObject({
      fseiban: '26-1041',
      payload: {
        sourceGenerationToken: 'source-due-1',
        scopeRevision: 'scope-due-1',
        scope: { kind: 'seiban' }
      }
    });
  });

  it('納期変更はPUT完了前に詳細表示へ反映し、保存中は再編集を止める', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-11T00:00:00Z'));
    try {
      let resolveDue: ((value: { scopeRevision: string }) => void) | undefined;
      const detail = {
        fseiban: '26-1041',
        machineName: null,
        dueDate: '2026-09-15',
        processingTypeDueDates: [],
        parts: []
      };
      mocks.dueDetail.mockReturnValue({
        data: {
          original: detail,
          alternate: detail,
          sourceGenerationToken: 'source-due-1',
          scopeRevision: 'scope-due-1'
        },
        isLoading: false,
        isError: false,
        refetch: vi.fn()
      });
      mocks.dueScope.mockImplementationOnce(() => new Promise((resolve) => {
        resolveDue = resolve;
      }));
      renderSeibanBoard();

      fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
      const drawer = screen.getByRole('dialog', { name: '製番登録' });
      fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));
      const dueButton = screen.getByRole('button', { name: /納期日:/ });
      const before = dueButton.textContent;
      fireEvent.click(dueButton);
      fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '明日' }));

      await waitFor(() => expect(mocks.dueScope).toHaveBeenCalledTimes(1));
      expect(dueButton.textContent).not.toBe(before);
      expect(dueButton).toBeDisabled();
      resolveDue?.({ scopeRevision: 'scope-due-2' });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['board', 'detail', 'reject'] as const)('納期保存後の再取得失敗(%s)は保存成功とし、対象製番を保留して後続を保存する', async (failure) => {
    const detail = { fseiban: '26-1041', machineName: null, dueDate: '2026-09-15', processingTypeDueDates: [], parts: [] };
    const dueRefetch = vi.fn().mockResolvedValue({ isError: failure === 'detail' });
    mocks.dueDetail.mockReturnValue({ data: { original: detail, alternate: detail,
      sourceGenerationToken: 'source-due-1', scopeRevision: 'scope-due-1' },
      isLoading: false, isError: false, refetch: dueRefetch });
    if (failure === 'board') mocks.refetch.mockResolvedValue({ isError: true });
    if (failure === 'reject') mocks.refetch.mockRejectedValue(new Error('offline'));
    let resolveDue!: (value: { scopeRevision: string }) => void;
    mocks.dueScope.mockImplementationOnce(() => new Promise((resolve) => { resolveDue = resolve; }));
    let queue!: ReturnType<typeof writeQueueHook.usePlanningBoardWriteQueue>;
    const originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
    vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation((options) => { queue = originalQueue(options); return queue; });
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));
    fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));
    await waitFor(() => expect(mocks.dueScope).toHaveBeenCalledTimes(1));
    const save = vi.fn().mockResolvedValue({});
    const onFailed = vi.fn();
    act(() => { queue.enqueue({ label: '製番順', itemIds: [], seibans: [], order: true,
      apply: (display) => display, save, onFailed }); });
    await act(async () => { resolveDue({ scopeRevision: 'scope-due-2' }); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(onFailed).not.toHaveBeenCalled();
    expect(screen.queryByText(/納期を保存できませんでした/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /納期日:/ })).toBeDisabled();
    if (failure !== 'detail') {
      expect(queue.hasPendingSeiban('26-1041', true)).toBe(true);
      const refreshed = fixture();
      refreshed.sourceRevision = 'board-due-2';
      refreshed.items = refreshed.items.map((item) => ({ ...item, itemRevision: `${item.itemRevision}-due` }));
      mocks.snapshot.mockReturnValue({ data: refreshed, isLoading: false, isError: false, refetch: mocks.refetch });
      selectToolbarOption('工程', '両方');
      await waitFor(() => expect(queue.hasPendingSeiban('26-1041', true)).toBe(false));
    }
  });

  it.each(['表', 'ガント'])('%sで納期の保存中に詳細を閉じたら、詳細は読み直さず、盤面の読み直しだけで後続を保存する', async (view) => {
    const detail = { fseiban: '26-1041', machineName: null, dueDate: '2026-09-15', processingTypeDueDates: [], parts: [] };
    const dueRefetch = vi.fn(() => new Promise(() => {}));
    mocks.dueDetail.mockReturnValue({ data: { original: detail, alternate: detail,
      sourceGenerationToken: 'source-due-1', scopeRevision: 'scope-due-1' },
      isLoading: false, isError: false, refetch: dueRefetch });
    let resolveDue!: (value: { scopeRevision: string }) => void;
    mocks.dueScope.mockImplementationOnce(() => new Promise((resolve) => { resolveDue = resolve; }));
    let queue!: ReturnType<typeof writeQueueHook.usePlanningBoardWriteQueue>;
    const originalQueue = writeQueueHook.usePlanningBoardWriteQueue;
    vi.spyOn(writeQueueHook, 'usePlanningBoardWriteQueue').mockImplementation((options) => { queue = originalQueue(options); return queue; });
    if (view === '表') renderSeibanBoard(); else render(<ProductionScheduleGrindingPlanningBoardPage />);
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));
    fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));
    await waitFor(() => expect(mocks.dueScope).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }));
    if (view === 'ガント') {
      const bar = screen.getByTestId('planning-gantt-bar-a');
      expect(bar.querySelector('.animate-spin')).toBeInTheDocument();
      expect(bar).toBeEnabled();
      expect(bar).not.toHaveAttribute('data-drag-disabled', 'true');
      expect(screen.getByTestId('planning-gantt-bar-c').querySelector('.animate-spin')).toBeNull();
    }
    mocks.refetch.mockClear();
    const save = vi.fn().mockResolvedValue({});
    act(() => { queue.enqueue({ label: '製番順', itemIds: [], seibans: [], order: true, apply: (display) => display, save }); });
    await act(async () => { resolveDue({ scopeRevision: 'scope-due-2' }); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(mocks.refetch).toHaveBeenCalled();
    expect(dueRefetch).not.toHaveBeenCalled();
    if (view === 'ガント') await waitFor(() => expect(screen.getByTestId('planning-gantt-bar-a').querySelector('.animate-spin')).toBeNull());
  });

  it('納期保存が 400 で断られたらサーバーの理由を出す', async () => {
    const detail = { fseiban: '26-1041', machineName: null, dueDate: '2026-09-15', processingTypeDueDates: [], parts: [] };
    mocks.dueDetail.mockReturnValue({ data: { original: detail, alternate: detail,
      sourceGenerationToken: 'source-due-1', scopeRevision: 'scope-due-1' },
      isLoading: false, isError: false, refetch: vi.fn().mockResolvedValue({ isError: false }) });
    mocks.dueScope.mockRejectedValueOnce({ isAxiosError: true,
      response: { status: 400, data: { errorCode: 'PAST_DUE_DATE', message: '過去の日付は指定できません' } } });
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));
    fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));
    expect(await screen.findAllByText('過去の日付は指定できません')).not.toHaveLength(0);
    expect(screen.queryByText(/時間をおいて再試行/)).not.toBeInTheDocument();
  });

  it('元割当の納期詳細は参照表示にして日付変更を無効にする', () => {
    const detail = {
      fseiban: '26-1041',
      machineName: null,
      dueDate: '2026-09-12',
      processingTypeDueDates: [],
      parts: []
    };
    mocks.dueDetail.mockReturnValue({
      data: {
        original: detail,
        alternate: detail,
        sourceGenerationToken: 'source-due-1',
        scopeRevision: 'scope-due-1'
      },
      isLoading: false,
      isError: false,
      refetch: vi.fn()
    });
    renderSeibanBoard();
    fireEvent.click(screen.getByRole('button', { name: '元割当' }));
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getAllByRole('button', { name: /^26-1041/ })[0]!);
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));

    expect(screen.getByRole('button', { name: /納期日:/ })).toBeDisabled();
  });

  it('別製番へ切り替えた後の遅延納期応答で新しいpickerを閉じない', async () => {
    let resolveDue: ((value: unknown) => void) | undefined;
    const detailFor = (fseiban: string) => ({
      fseiban,
      machineName: null,
      dueDate: '2026-09-15',
      processingTypeDueDates: [],
      parts: []
    });
    mocks.dueDetail.mockImplementation((fseiban: string | null) => ({
      data: fseiban ? {
        original: detailFor(fseiban),
        alternate: detailFor(fseiban),
        sourceGenerationToken: `source-${fseiban}`,
        scopeRevision: `scope-${fseiban}`
      } : undefined,
      isLoading: false,
      isError: false,
      refetch: vi.fn()
    }));
    mocks.dueScope.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDue = resolve;
    }));

    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));
    fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));
    await waitFor(() => expect(mocks.dueScope).toHaveBeenCalledTimes(1));

    fireEvent.click(within(drawer).getByRole('button', { name: /^26-1042 / }));
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1042の納期詳細を開く' }));
    fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
    expect(screen.getByRole('dialog', { name: '納期日' })).toBeInTheDocument();

    resolveDue?.({});
    await waitFor(() => expect(screen.getByRole('complementary', { name: '製番納期アシスト' })).toHaveTextContent('対象製番: 26-1042'));
    expect(screen.getByRole('dialog', { name: '納期日' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('納期409後、納期詳細だけ取り直しに失敗してもボードを再開できる', async () => {
    const dueRefetch = vi.fn().mockResolvedValue({ isError: true });
    const detail = {
      fseiban: '26-1041',
      machineName: null,
      dueDate: '2026-09-15',
      processingTypeDueDates: [],
      parts: []
    };
    mocks.dueDetail.mockReturnValue({
      data: {
        original: detail,
        alternate: detail,
        sourceGenerationToken: 'source-due-1',
        scopeRevision: 'scope-due-1'
      },
      isLoading: false,
      isError: false,
      refetch: dueRefetch
    });
    mocks.dueScope.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_DUE_SCOPE' } } });
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getAllByRole('button', { name: /^26-1041/ })[0]!);
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1041の納期詳細を開く' }));
    fireEvent.click(screen.getByRole('button', { name: /納期日:/ }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '納期日' })).getByRole('button', { name: '今日' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ほかの変更と重なったため保存しませんでした'));
    await waitFor(() => expect(dueRefetch).toHaveBeenCalledTimes(1));
    expect(mocks.dueScope).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /納期日:/ })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
  });

  it('元割当表示では共有製番順の変更操作を無効にする', () => {
    renderSeibanBoard();

    fireEvent.click(screen.getByRole('button', { name: '元割当' }));
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    expect(within(drawer).getByRole('button', { name: '製番26-1041を上へ' })).toBeDisabled();
    expect(within(drawer).queryByRole('button', { name: /登録を解除/ })).not.toBeInTheDocument();
    expect(within(drawer).getByRole('button', { name: '登録' })).toBeDisabled();
  });

  it('登録製番を順位つきのリストで出し、端の行では動かせない向きを無効にする', () => {
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const rows = within(within(drawer).getByRole('list', { name: '登録製番' })).getAllByRole('listitem');
    expect(rows.map((row) => row.textContent?.slice(0, 9))).toEqual(['1✓26-1041', '2✓26-1042']);
    expect(within(drawer).getByText('登録製番（OR）')).toHaveTextContent('登録製番（OR）2');
    expect(within(drawer).getByRole('button', { name: '製番26-1041を上へ' })).toBeDisabled();
    expect(within(drawer).getByRole('button', { name: '製番26-1041を下へ' })).not.toBeDisabled();
    expect(within(drawer).getByRole('button', { name: '製番26-1042を上へ' })).not.toBeDisabled();
    expect(within(drawer).getByRole('button', { name: '製番26-1042を下へ' })).toBeDisabled();
  });

  it.each(['check', 'order'] as const)('テスト加工の直後も製番の%sを保存する', async (action) => {
    const revision = (boardVersion: number) => JSON.stringify({ boardVersion, orderHash: 'a'.repeat(64) });
    const data = { ...fixture(), sourceRevision: revision(4), laneRevisions: { '305': 'lane-1' } };
    mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
    const testBar = { kind: 'test', itemId: 'test:added', itemRevision: 'test:added:1', version: 1,
      resourceCd: '305', sequence: 1, name: 'テスト1', minutes: 30, alternateRank: 1, isCompleted: false, deletedAt: null };
    mocks.createTestBar.mockResolvedValueOnce({ sourceRevision: revision(5), testBar, testBars: [testBar], items: [],
      nextTestBarSequence: 2, laneRevisions: { '305': 'lane-2' } });
    const save = action === 'check' ? mocks.checks : mocks.order;
    save.mockImplementationOnce(async (payload) => {
      if (payload.sourceRevision !== revision(5)) throw { isAxiosError: true, response: { status: 409 } };
      return { ...payload, sourceRevision: revision(6), seibanOrder: payload.fseibans };
    });
    const originalGantt = pageGanttHook.usePlanningBoardPageGantt;
    let controls: ReturnType<typeof originalGantt>['gantt']['testBarControls'];
    vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt').mockImplementation((options) => {
      const model = originalGantt(options);
      controls = model.gantt.testBarControls;
      return model;
    });
    renderSeibanBoard();
    await act(async () => { expect(await controls!.create('305', 30)).toBe(true); });
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: action === 'check' ? /^26-1042 / : '製番26-1042を上へ' }));
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sourceRevision: revision(5), expectedUncheckedFseibans: []
    })));
    expect(screen.queryByText('ほかの変更と重なったため保存しませんでした')).not.toBeInTheDocument();
  });

  it('製番順409時は自動取得し、並べ替えを再開できる', async () => {
    mocks.order.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1042を上へ' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ほかの変更と重なったため保存しませんでした'));
    expect(screen.getByTestId('planning-board-seiban-26-1042')).toBeInTheDocument();
    await waitFor(() => expect(within(drawer).getByRole('button', { name: '製番26-1042を上へ' })).toBeEnabled());
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
  });

  it('製番順の保存中は並行リクエストを送らない', async () => {
    let resolveOrder: ((value: { sourceRevision: string; seibanOrder: string[] }) => void) | undefined;
    mocks.order.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOrder = resolve;
    }));
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const moveUp = within(drawer).getByRole('button', { name: '製番26-1042を上へ' });
    fireEvent.click(moveUp);
    const secondMove = within(drawer).getByRole('button', { name: '製番26-1041を上へ' });
    expect(secondMove).not.toBeDisabled();
    fireEvent.click(secondMove);

    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(1));
    expect(mocks.order).toHaveBeenCalledTimes(1);
    resolveOrder?.({ sourceRevision: 'board-2', seibanOrder: ['26-1042', '26-1041'] });
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(2));
    expect(mocks.order.mock.calls[1]?.[0]).toEqual({ process: 'grinding', sourceRevision: 'board-2', fseibans: ['26-1041', '26-1042'], movedIds: ['26-1041'] });
  });

  it('製番登録成功後に古いsnapshotで追加製番を消さない', async () => {
    const updated = fixture();
    updated.sourceRevision = 'board-2';
    updated.registeredFseibans = ['26-1043', '26-1041', '26-1042'];
    updated.seibanOrder = updated.registeredFseibans;
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.order.mockImplementationOnce(async () => {
      mocks.snapshot.mockReturnValue({ data: updated, isLoading: false, isError: false, refetch: mocks.refetch });
      return { sourceRevision: 'board-2', seibanOrder: updated.registeredFseibans };
    });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));

    await waitFor(() => expect(mocks.order).toHaveBeenCalledWith({
      process: 'grinding', sourceRevision: 'board-1',
      fseibans: ['26-1043'], addByDueDate: true
    }));
    await waitFor(() => expect(within(drawer).getAllByRole('button', { name: /26-1043/ }).length).toBeGreaterThan(0));
  });

  it('登録を即時表示し、登録中に受けた並べ替えは確定した納期順へ適用する', async () => {
    let finish!: (result: { sourceRevision: string; seibanOrder: string[] }) => void;
    mocks.order
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ sourceRevision: 'board-3', seibanOrder: ['26-1043', '26-1042', '26-1041'] });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    fireEvent.change(within(drawer).getByRole('searchbox', { name: '製番を検索' }), { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    expect(within(drawer).getByRole('button', { name: /^26-1043 / })).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: '製番26-1042を上へ' }));
    expect(mocks.order).toHaveBeenCalledTimes(1);

    await act(async () => finish({ sourceRevision: 'board-2', seibanOrder: ['26-1043', '26-1041', '26-1042'] }));
    expect(mocks.order).toHaveBeenLastCalledWith({
      process: 'grinding', sourceRevision: 'board-2', fseibans: ['26-1043', '26-1042', '26-1041'], movedIds: ['26-1042']
    });
  });

  it('登録成功レスポンスのrevisionで連続登録する', async () => {
    let current = fixture();
    mocks.snapshot.mockImplementation(() => ({ data: current, isLoading: false, isError: false, refetch: mocks.refetch }));
    mocks.order
      .mockImplementationOnce(async () => {
        current = fixture();
        current.sourceRevision = 'board-2';
        current.registeredFseibans = ['26-1043', '26-1041', '26-1042'];
        current.seibanOrder = current.registeredFseibans;
        return { sourceRevision: 'board-2', seibanOrder: current.registeredFseibans };
      })
      .mockImplementationOnce(async () => {
        current = fixture();
        current.sourceRevision = 'board-3';
        current.registeredFseibans = ['26-1044', '26-1043', '26-1041', '26-1042'];
        current.seibanOrder = current.registeredFseibans;
        return { sourceRevision: 'board-3', seibanOrder: current.registeredFseibans };
      });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(1));

    fireEvent.change(input, { target: { value: '26-1044' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(2));
    expect(mocks.order.mock.calls[1]?.[0]).toMatchObject({ sourceRevision: 'board-2', fseibans: ['26-1044'], addByDueDate: true });
  });

  it('遅い古いGETを挟んでも連続製番順保存は最新応答revisionを使う', async () => {
    const initial = fixture();
    const staleAfterFirst = fixture();
    staleAfterFirst.sourceRevision = 'board-2';
    staleAfterFirst.registeredFseibans = ['26-1043', '26-1041', '26-1042'];
    staleAfterFirst.seibanOrder = staleAfterFirst.registeredFseibans;
    const staleInitial = fixture();
    mocks.snapshot.mockImplementation(() => ({ data: initial, isLoading: false, isError: false, refetch: mocks.refetch }));
    mocks.order
      .mockResolvedValueOnce({ sourceRevision: 'board-2', seibanOrder: staleAfterFirst.seibanOrder })
      .mockResolvedValueOnce({ sourceRevision: 'board-3', seibanOrder: ['26-1044', '26-1043', '26-1041', '26-1042'] });
    const view = renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(1));

    fireEvent.change(input, { target: { value: '26-1044' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(2));
    expect(mocks.order.mock.calls[1]?.[0]).toMatchObject({ sourceRevision: 'board-2' });

    mocks.snapshot.mockReturnValue({ data: staleAfterFirst, isLoading: false, isError: false, refetch: mocks.refetch });
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(within(drawer).getAllByRole('button', { name: /26-1044/ }).length).toBeGreaterThan(0);

    mocks.snapshot.mockReturnValue({ data: staleInitial, isLoading: false, isError: false, refetch: mocks.refetch });
    view.rerender(<ProductionScheduleGrindingPlanningBoardPage />);
    expect(within(drawer).getAllByRole('button', { name: /26-1044/ }).length).toBeGreaterThan(0);
  });

  it('登録中に次の製番を入力しても成功処理で消さない', async () => {
    let resolveOrder: ((value: { sourceRevision: string; seibanOrder: string[] }) => void) | undefined;
    mocks.order.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOrder = resolve;
    }));
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(1));

    fireEvent.change(input, { target: { value: '26-1044' } });
    resolveOrder?.({ sourceRevision: 'board-2', seibanOrder: ['26-1043', '26-1041', '26-1042'] });
    await waitFor(() => expect(input).toHaveValue('26-1044'));
  });

  it('登録成功後に他端末の異なる順序を含むsnapshotを自動反映する', async () => {
    let current = fixture();
    mocks.snapshot.mockImplementation(() => ({ data: current, isLoading: false, isError: false, refetch: mocks.refetch }));
    mocks.order.mockImplementationOnce(async () => {
      current = fixture();
      current.sourceRevision = 'board-2';
      current.registeredFseibans = ['26-1043', '26-1041', '26-1042'];
      current.seibanOrder = current.registeredFseibans;
      return { sourceRevision: 'board-2', seibanOrder: current.registeredFseibans };
    });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(within(drawer).getAllByRole('button', { name: /26-1043/ }).length).toBeGreaterThan(0));

    await waitFor(() => expect(input).toHaveValue(''));
    current = fixture();
    current.sourceRevision = 'board-3';
    current.registeredFseibans = ['26-1050', '26-1041'];
    current.seibanOrder = current.registeredFseibans;
    selectToolbarOption('工程', '両方');

    await waitFor(() => expect(within(drawer).getAllByRole('button', { name: /26-1050/ }).length).toBeGreaterThan(0));
    expect(within(drawer).queryAllByRole('button', { name: /26-1043/ })).toHaveLength(0);
  });

  it('409後の最新snapshot revisionを次の登録へ使う', async () => {
    const refreshed = fixture();
    refreshed.sourceRevision = 'board-3';
    refreshed.registeredFseibans = ['26-1050', '26-1041'];
    refreshed.seibanOrder = ['26-1050', '26-1041'];
    mocks.order
      .mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_ORDER' } } })
      .mockResolvedValueOnce({ sourceRevision: 'board-4', seibanOrder: ['26-1051', '26-1050', '26-1041'] });
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isError: false, refetch: mocks.refetch });
    mocks.refetch.mockImplementationOnce(async () => {
      mocks.snapshot.mockReturnValue({ data: refreshed, isLoading: false, isError: false, refetch: mocks.refetch });
      return { data: refreshed, isError: false };
    });
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('ほかの変更と重なったため保存しませんでした'));
    await waitFor(() => expect(within(drawer).getByRole('button', { name: '登録' })).toBeEnabled());
    expect(within(drawer).queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();

    fireEvent.change(input, { target: { value: '26-1051' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));
    await waitFor(() => expect(mocks.order).toHaveBeenCalledTimes(2));
    expect(mocks.order.mock.calls[1]?.[0]).toMatchObject({ sourceRevision: 'board-3' });
  });

  it('共通数字キーは選択欄へ入力し、常設英字とハイフンは製番へ入力する', () => {
    renderSeibanBoard();
    expect(mocks.candidates.mock.calls.at(-1)?.[1]).toEqual({ enabled: false });
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    expect(mocks.candidates.mock.calls.at(-1)?.[1]).toEqual({ enabled: true });
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    expect(within(drawer).queryByRole('button', { name: 'キーボードを開く' })).not.toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: '2', exact: true }));
    expect(input).toHaveValue('');
    expect(within(drawer).getByLabelText('機種名数字検索値')).toHaveTextContent('2');
    fireEvent.focus(input);
    fireEvent.click(within(drawer).getByRole('button', { name: '6', exact: true }));
    fireEvent.click(within(drawer).getByRole('button', { name: '製番にハイフンを入力' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'A', exact: true }));
    expect(input).toHaveValue('6-A');
    fireEvent.click(within(drawer).getByRole('button', { name: '入力を1文字削除' }));
    expect(input).toHaveValue('6-');
    fireEvent.click(within(drawer).getByRole('button', { name: '機種名数字検索値' }));
    fireEvent.click(within(drawer).getByRole('button', { name: '0', exact: true }));
    expect(within(drawer).getByLabelText('機種名数字検索値')).toHaveTextContent('20');
    expect(input).toHaveValue('6-');
    fireEvent.click(within(drawer).getByRole('button', { name: '入力をリセット' }));
    expect(within(drawer).getByLabelText('機種名数字検索値')).toHaveTextContent('—');
    fireEvent.click(within(drawer).getByRole('button', { name: '製番登録ペインを閉じる' }));
    expect(mocks.candidates.mock.calls.at(-1)?.[1]).toEqual({ enabled: false });
  });

  it('検索に一致しなくても登録製番は全件表示し、選択状態と並び順を保持する', () => {
    renderSeibanBoard();
    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    const registeredCards = () => within(drawer).getAllByRole('button', { name: /^26-104[12] / });
    const initialCards = registeredCards();
    const initialSelection = initialCards.map((card) => card.getAttribute('aria-pressed'));
    expect(initialCards).toHaveLength(2);

    fireEvent.focus(input);
    fireEvent.click(within(drawer).getByRole('button', { name: '9', exact: true }));
    expect(input).toHaveValue('9');
    expect(registeredCards()).toEqual(initialCards);
    expect(registeredCards().map((card) => card.getAttribute('aria-pressed'))).toEqual(initialSelection);
    expect(within(drawer).queryByText('登録製番がありません。')).not.toBeInTheDocument();

    fireEvent.click(within(drawer).getByRole('button', { name: '機種名数字検索値' }));
    fireEvent.click(within(drawer).getByRole('button', { name: '8', exact: true }));
    expect(registeredCards()).toEqual(initialCards);
    fireEvent.click(within(drawer).getByRole('button', { name: '入力をリセット' }));
    expect(registeredCards()).toEqual(initialCards);
  });

  it('製番登録に失敗した場合は入力値と近傍エラーを保持する', async () => {
    mocks.order.mockRejectedValueOnce(new Error('registration failed'));
    renderSeibanBoard();

    fireEvent.click(screen.getAllByRole('button', { name: '製番登録ペインを開く' })[0]);
    const drawer = screen.getByRole('dialog', { name: '製番登録' });
    const input = within(drawer).getByRole('searchbox', { name: '製番を検索' });
    fireEvent.change(input, { target: { value: '26-1043' } });
    fireEvent.click(within(drawer).getByRole('button', { name: '登録' }));

    await waitFor(() => expect(within(drawer).getByRole('alert')).toHaveTextContent('製番登録を保存できませんでした'));
    expect(input).toHaveValue('26-1043');
  });

  it('列の版が古いときは再送せず自動取得し、通知だけを2.5秒表示する', async () => {
    vi.useFakeTimers();
    try {
      const data = { ...fixture(), laneRevisions: { '305': 'lane-1' } };
      const fresh = { ...data, laneRevisions: { '305': 'lane-2' } };
      mocks.snapshot.mockReturnValue({ data, isLoading: false, isError: false, refetch: mocks.refetch });
      mocks.refetch.mockResolvedValueOnce({ data: fresh, isError: false });
      mocks.rank.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode: 'STALE_PLANNING_BOARD_LANE' } } });
      renderSeibanBoard();

      fireEvent.click(screen.getByRole('button', { name: '製番26-1041を広げる' }));
      await act(async () => { fireEvent.change(screen.getAllByRole('combobox')[0]!, { target: { value: '1' } }); });
      const message = 'ほかの変更と重なったため保存しませんでした';
      expect(mocks.rank).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ laneRevisions: data.laneRevisions }));
      expect(mocks.refetch).toHaveBeenCalledTimes(1);
      expect(screen.getByText(message)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '最新状態を取得' })).not.toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(2499));
      expect(screen.getByText(message)).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(screen.queryByText(message)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['COMPLETED_ITEM', '完了済みの対象は変更できません', '完了済みの対象は変更できません'],
    ['PIECES_REQUIRE_PIECE_TARGET', '片を指定して再読み込みしてください', 'ほかの変更と重なったため保存しませんでした']
  ])('一括変更の409 (%s) は入力を保持して最新状態を取得する', async (errorCode, message, notice) => {
    mocks.overrides.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { errorCode, message } } });
    renderSeibanBoard();
    selectAllBoardItems();

    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    fireEvent.click(within(dialog).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.change(within(dialog).getByRole('spinbutton', { name: '加算日数' }), { target: { value: '3' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));

    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole('spinbutton', { name: '加算日数' })).toHaveValue(3);
    expect(mocks.overrides).toHaveBeenCalledTimes(1);
    expect(mocks.refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /最新状態を取得/ })).not.toBeInTheDocument();
  });

  it('再取得で表示データが変わっても開いた編集snapshotのrevisionを送る', async () => {
    const refreshed = fixture();
    refreshed.sourceRevision = 'board-after-refetch';
    mocks.snapshot.mockReturnValue({ data: fixture(), isLoading: false, isError: false, refetch: mocks.refetch });
    renderSeibanBoard();
    selectAllBoardItems();

    fireEvent.click(screen.getByRole('button', { name: '一括変更' }));
    const dialog = screen.getByRole('dialog', { name: '一括変更' });
    mocks.snapshot.mockReturnValue({ data: refreshed, isLoading: false, isError: false, refetch: mocks.refetch });
    selectToolbarOption('工程', '両方');
    fireEvent.click(within(dialog).getByRole('button', { name: '資源CD 584へ変更' }));
    fireEvent.click(within(dialog).getByRole('button', { name: '適用' }));

    await waitFor(() => expect(mocks.overrides).toHaveBeenCalledTimes(1));
    expect(mocks.overrides.mock.calls[0]?.[0].sourceRevision).toBe('board-1');
  });
});
