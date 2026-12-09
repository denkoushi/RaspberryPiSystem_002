import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import { planningBoardEnteredOrderActions } from '../planningBoardEnteredOrderActions';

import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { usePlanningBoardGantt } from './usePlanningBoardGantt';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));
vi.mock('../../../../api/hooks', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../api/hooks')>(),
  useKioskGrindingPlanningBoardResourceMinutes: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({ mutate: vi.fn(), isPending: false, isError: false }),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({ data: undefined }),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({ mutate: vi.fn(), isPending: false, isError: false })
}));

const SCOPE = 'entered-search-test';
let hit: Element[] = [];
let originalHit: PropertyDescriptor | undefined;
beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(`kiosk.planning-board.single-resource:${SCOPE}`, JSON.stringify({ schemaVersion: 1, resourceCd: '021+022' }));
  class TestPointerEvent extends MouseEvent { readonly pointerId = 1; readonly pointerType = 'mouse'; }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  originalHit = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => hit });
});
afterEach(() => {
  if (originalHit) Object.defineProperty(document, 'elementsFromPoint', originalHit); else Reflect.deleteProperty(document, 'elementsFromPoint');
  vi.unstubAllGlobals();
  localStorage.clear();
});

const fixture = productionFixture(3, 1);
const piece = (id: string, fseiban: string, resource: string, extra: Partial<GrindingPlanningBoardItem> = {}) => ({
  ...fixture.items[0]!, itemId: id, sourceRowId: id, kind: 'piece', pieceId: id, fseiban, fhincd: `P-${id}`,
  originalResourceCd: resource, effectiveResourceCd: null, requiredMinutes: 60, specialDue: null, machineName: 'MX-520',
  alternateRank: null, orderPinned: false, entered: false, isCompleted: false, standardHoursMissing: false, ...extra
} as GrindingPlanningBoardItem);
const items = [
  piece('up', 'S1', '021', { entered: true, alternateRank: 1 }), piece('down', 'S1', '022', { entered: true, alternateRank: 1 }),
  piece('away', 'S1', '023'), piece('only', 'S777', '024'), piece('done', 'S777', '024', { isCompleted: true }),
  piece('op1', 'S888', '021', { pieceId: 'split', opRange: { fromOpNo: 1, toOpNo: 1 } as never, fhincd: 'P-split', machineName: 'ＺＸ－９９' }),
  piece('op2', 'S888', '024', { pieceId: 'split', opRange: { fromOpNo: 2, toOpNo: 2 } as never, fhincd: 'P-split', machineName: 'ＺＸ－９９' }),
  piece('model', 'S888', '024', { machineName: 'ＺＸ－９９' })
];

function setup({ only = true }: { only?: boolean } = {}) {
  localStorage.setItem('kiosk-planning-board-entered-view', JSON.stringify({ schemaVersion: 1, only }));
  const saved = vi.fn();
  const actions = planningBoardEnteredOrderActions({ only, disabled: false, tests: { bars: [] } as never, savedTests: new Map(),
    currentItems: () => items, enqueue: ((write: { save: (view: unknown) => unknown }) => {
      write.save({ item: (item: unknown) => item, sourceRevision: 'r', laneGuard: () => ({}) });
      return true;
    }) as never, save: saved, seibanOrder: ['S1', 'S777', 'S888'], canMoveResource: () => true, hasPendingSeiban: () => false, remember: vi.fn(), notify: vi.fn() });
  const values = { resourceLanes: ['021', '022', '023', '024'], scale: 14,
    capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() },
    resourceNameMap: {}, onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false, selectedItemIds: new Set<string>(),
    resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn() };
  function Board() {
    const gantt = usePlanningBoardGantt({ ...fixture.options, items, resources: ['021', '022', '023', '024'], seibanOrder: ['S1', 'S777', 'S888'],
      category: 'cutting', enabled: true, preferenceScope: SCOPE, enteredOrderSupported: true });
    return <PlanningBoardGanttDisplay {...values} category="cutting" layout={gantt.layout} singleResourceCd={gantt.singleResourceCd}
      unitSplitEnabledByResource={{ '021': true, '022': true, '023': true, '024': true }}
      resourceMove={{ canMoveResource: () => true, onResourceMove: vi.fn(), onResourceReorder: vi.fn() }}
      colorBySeiban enteredOrder={gantt.enteredView && { ...gantt.enteredView, commit: actions.commit }} minutes={{ resourceMinutesItems: items }} />;
  }
  render(<Board />, { wrapper: ({ children }) => <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider> });
  return saved;
}
const shelf = () => screen.getByTestId('planning-seiban-shelf');
const tile = (id: string) => screen.queryByTestId(`planning-shelf-tile-${id}`);
const type = (digits: string) => { for (const digit of digits) fireEvent.click(within(shelf()).getByRole('button', { name: digit })); };

it('finds pieces on every resource while searching by 製番, and goes back when the search is cleared', () => {
  setup();
  expect(tile('up')).toBeInTheDocument();
  expect(tile('op1')).toBeInTheDocument();
  for (const id of ['away', 'only', 'op2', 'model']) expect(tile(id)).not.toBeInTheDocument();
  type('777');
  expect(tile('only')).toBeInTheDocument();
  expect(tile('done')).not.toBeInTheDocument();
  fireEvent.click(tile('only')!);
  expect(within(shelf()).getByText('1件')).toBeInTheDocument();
  fireEvent.click(within(shelf()).getByRole('button', { name: '↺' }));
  for (const id of ['away', 'only', 'op2', 'model']) expect(tile(id)).not.toBeInTheDocument();
  expect(within(shelf()).queryByText('1件')).not.toBeInTheDocument();
  type('777');
  expect(tile('only')).toBeInTheDocument();
  expect(within(shelf()).queryByText('1件')).not.toBeInTheDocument();
});

it('finds them by 機種名 and shows both operations of a piece split over two resources', () => {
  setup();
  fireEvent.click(within(shelf()).getByRole('button', { name: '機種名' }));
  type('99');
  for (const id of ['op1', 'op2', 'model']) expect(tile(id)).toBeInTheDocument();
  expect(tile('up')).not.toBeInTheDocument();
});

it.each([['021', 'up', 'only', '777'], ['022', 'down', 'only', '777'], ['022', 'down', 'op2', '888']])('drops a found piece of another resource on %s as an entered one (%s, %s)', (resource, anchor, id, digits) => {
  const saved = setup();
  type(digits);
  const source = tile(id)!;
  const lane = within(screen.getByRole('region', { name: resource })).getByTestId(`planning-gantt-bar-${anchor}`).closest('[data-gantt-lane]')!;
  hit = [lane.querySelector('[data-gantt-track]')!, lane];
  fireEvent.pointerDown(source, { button: 0, clientX: 100, clientY: 400 });
  fireEvent.pointerMove(source, { clientX: 10000, clientY: 10 });
  fireEvent.pointerUp(source, { button: 0, clientX: 10000, clientY: 10 });
  expect(saved).toHaveBeenCalledTimes(1);
  expect(saved.mock.calls[0]![0]).toMatchObject({ entryOrder: true, items: [{ itemId: id, entered: true, resourceCd: resource, alternateRank: 2 }] });
});

it('keeps the pane of 全部 as it was', () => {
  setup({ only: false });
  const before = [...shelf().querySelectorAll('[data-testid^="planning-shelf-tile-"]')].map(node => node.getAttribute('data-testid')).filter(id => id !== null);
  expect(before).not.toContain('planning-shelf-tile-only');
  type('777');
  expect(tile('only')).not.toBeInTheDocument();
});

it('highlights the shelf tile of the most recently tapped bar in the entered-only view', () => {
  setup();
  expect(tile('down')).not.toHaveAttribute('data-highlighted');
  fireEvent.click(screen.getByTestId('planning-gantt-bar-down'));
  expect(tile('down')).toHaveAttribute('data-highlighted');
  fireEvent.click(screen.getByTestId('planning-gantt-bar-up'));
  expect(tile('up')).toHaveAttribute('data-highlighted');
  expect(tile('down')).not.toHaveAttribute('data-highlighted');
});
