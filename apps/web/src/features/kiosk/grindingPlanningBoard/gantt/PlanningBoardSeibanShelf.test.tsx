import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { Profiler, createRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setPlanningBoardRefreshPhaseForTest } from '../offline/planningBoardRefreshPhase';
import { PlanningBoardShelfCompletionContext } from '../usePlanningBoardShelfCompletion';

import { buildPlanningBoardGanttLayout } from './planningBoardGanttLayout';
import { planningBoardGanttReads } from './planningBoardGanttReads';
import { PlanningBoardSeibanShelf } from './PlanningBoardSeibanShelf';
import { buildPlanningBoardSeibanShelf } from './planningBoardSeibanShelfData';
import { SEIBAN_SHELF_STORAGE_KEY, usePersistedPlanningBoardShelf } from './usePersistedPlanningBoardShelf';
import { ShelfReads, usePlanningBoardSeibanShelf } from './usePlanningBoardSeibanShelf';
import { SHELF_COLUMN_STRIDE } from './usePlanningBoardShelfWindow';

import type { GanttBar, GanttLayout } from './planningBoardGanttLayout';
import type { SeibanShelfHandle } from './usePlanningBoardShelfInteraction';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ComponentProps } from 'react';

vi.setConfig({ testTimeout: 60_000 });

const columnRenders = vi.hoisted(() => [] as string[]);
vi.mock('./PlanningBoardSeibanShelfColumn', async importOriginal => {
  const actual = await importOriginal<typeof import('./PlanningBoardSeibanShelfColumn')>();
  const { memo } = await import('react');
  return { PlanningBoardSeibanShelfColumn: memo(function CountedColumn(props: ComponentProps<typeof actual.PlanningBoardSeibanShelfColumn>) {
    columnRenders.push(props.column.seiban);
    return <actual.PlanningBoardSeibanShelfColumn {...props} />;
  }) };
});

const items = ['a', 'b', 'c'].map((itemId, index) => ({ itemId, kind: 'piece', fseiban: 'S1', fhincd: 'P1',
  fhinmei: 'フランジ', machineName: 'MX-520', productNo: '1', processOrder: '10', parentPlannedQuantity: 2,
  pieceId: index < 2 ? 'u1' : 'u2', piecePosition: index < 2 ? 1 : 2,
  opRange: index < 2 ? { fromOpNo: index + 1, toOpNo: index + 1 } : null,
  originalResourceCd: index === 0 ? '021' : index === 1 ? '503' : null, effectiveResourceCd: null,
  originalDueDate: '2026-11-13', effectiveDueDate: null
} as GrindingPlanningBoardItem));
const colors = new Map([['S1', 'bg-sky-400']]);
const columns = buildPlanningBoardSeibanShelf(items, [{ item: items[1], tone: 'late' }] as GanttBar[], ['021'], colors);
const props = { columns, seibanColors: colors, focusedSeiban: null, highlightedItemId: null,
  onFocusedSeibanChange: vi.fn(), onFocusSeiban: vi.fn() };
const searchableItems = [
  ...items,
  { ...items[0]!, itemId: 'd', fseiban: 'S21', machineName: 'MX-12' },
  { ...items[2]!, itemId: 'e', fseiban: 'S30', machineName: 'ＭＸ－１Ａ２' }
];
const searchableColors = new Map(searchableItems.map(item => [item.fseiban, 'bg-sky-400']));
const searchProps = { ...props, seibanColors: searchableColors,
  columns: buildPlanningBoardSeibanShelf(searchableItems, [], ['021'], searchableColors) };
const pressShelfDigits = (...digits: string[]) => {
  const tenkey = within(screen.getByRole('group', { name: '数字テンキー' }));
  for (const digit of digits) fireEvent.click(tenkey.getByRole('button', { name: digit, exact: true }));
};
beforeEach(() => { setPlanningBoardRefreshPhaseForTest(0); localStorage.clear(); vi.clearAllMocks(); columnRenders.length = 0; });
afterEach(() => { setPlanningBoardRefreshPhaseForTest(); vi.restoreAllMocks(); });

it('renders model, due, counts, linked operation tiles, resources, and lateness', () => {
  render(<PlanningBoardSeibanShelf {...props} />);
  expect(screen.getByRole('button', { name: 'S1' })).toHaveTextContent('S11/3MX-52011/13');
  expect(screen.getByText('×2')).toBeInTheDocument();
  const first = screen.getByTestId('planning-shelf-tile-a');
  const last = screen.getByTestId('planning-shelf-tile-b');
  expect(first.parentElement).toBe(last.parentElement);
  expect(first).toHaveStyle({ background: '#38bdf8', color: '#020617' });
  expect(last).toHaveClass('border-dashed');
  expect(last).toHaveStyle({ color: '#fb7185' });
  expect(screen.getByTestId('planning-shelf-tile-c')).toHaveTextContent('—');
});

it('shows an entered count and dashed remaining tiles, then places the whole part selection at once', () => {
  const place = vi.fn().mockReturnValue(true);
  const enteredItems = items.map((item, index) => ({ ...item, originalResourceCd: '021', entered: index === 0 }));
  render(<PlanningBoardSeibanShelf {...props}
    columns={buildPlanningBoardSeibanShelf(enteredItems, [], ['021', '022'], colors, 'cutting', true)}
    entered={{ only: true, place, selectedBars: new Set(), clearBars: vi.fn(), again: vi.fn() }}
    resources={['021', '022']} actions={{ canMove: () => true, move: vi.fn(), reorder: vi.fn() }} />);
  expect(screen.getByRole('button', { name: 'S1' })).toHaveTextContent('1/3');
  expect(screen.getByTestId('planning-shelf-tile-a')).toHaveStyle({ background: '#38bdf8' });
  expect(screen.getByTestId('planning-shelf-tile-b')).toHaveClass('border-dashed');
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(screen.queryByTestId('planning-shelf-tile-a')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'フランジ P1 ×2' }));
  expect(screen.getByText('2件')).toBeVisible();
  expect(screen.queryByTestId('planning-shelf-place-button')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '022', exact: true }));
  expect(place).toHaveBeenCalledExactlyOnceWith(['b', 'c'], { resource: '022', bar: null, placement: 'after', left: 0 });
});

it('selects only the first unplaced tile from a part header, then deselects it, and keeps placed tiles under 残り', () => {
  render(<PlanningBoardSeibanShelf {...props} />);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  fireEvent.click(screen.getByRole('button', { name: 'フランジ P1 ×2' }));
  expect(screen.getByText('1件')).toBeInTheDocument();
  expect(screen.getByTestId('planning-shelf-tile-a')).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: 'フランジ P1 ×2' }));
  expect(screen.queryByText('1件')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'フランジ P1 ×2' }));
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(screen.getByTestId('planning-shelf-tile-a')).toBeVisible();
  expect(screen.getByTestId('planning-shelf-tile-b')).toBeVisible();
  expect(screen.getByText('1件')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '選択を外す' }));
  expect(screen.queryByText('1件')).not.toBeInTheDocument();
});

it('filters by a substring of the seiban and retains a hidden selection', () => {
  render(<PlanningBoardSeibanShelf {...searchProps} />);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-e'));
  expect(screen.getByRole('button', { name: '製番', exact: true })).toHaveAttribute('aria-pressed', 'true');
  pressShelfDigits('1');
  expect(screen.getByRole('button', { name: 'S1', exact: true })).toBeVisible();
  expect(screen.getByRole('button', { name: 'S21', exact: true })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'S30', exact: true })).not.toBeInTheDocument();
  expect(screen.getByText('1件')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '↺' }));
  expect(screen.getByTestId('planning-shelf-tile-e')).toHaveAttribute('aria-pressed', 'true');
});

it.each([[false, 0], [true, 1]])('redraws the board only when the entered-only shelf starts searching (entered only: %s)', (only, boardRenders) => {
  let renders = 0;
  let shelfCommitsBeforeBoard = 0;
  function Board() {
    const [searching, setSearching] = useState(false);
    renders += 1;
    return <><span data-testid="board-searching">{String(searching)}</span>
      <Profiler id="shelf" onRender={() => { if (renders === 1) shelfCommitsBeforeBoard += 1; }}>
        <PlanningBoardSeibanShelf {...searchProps} onSearchingChange={setSearching}
          entered={only ? { only: true, place: vi.fn(), selectedBars: new Set(), clearBars: vi.fn(), again: vi.fn() } : undefined} />
      </Profiler></>;
  }
  render(<Board />);
  shelfCommitsBeforeBoard = 0;
  pressShelfDigits('1');
  expect(renders - 1).toBe(boardRenders);
  expect(screen.getByTestId('board-searching')).toHaveTextContent(String(only));
  // The board is told from the key press, so the shelf is never drawn with the search before the board knows of it.
  if (only) expect(shelfCommitsBeforeBoard).toBe(0);
});

it('tells the board when the entered-only view turns on or off during a search, and on unmount', () => {
  const told: boolean[] = [];
  const onSearchingChange = (value: boolean) => { told.push(value); };
  const entered = (only: boolean) => ({ only, place: vi.fn(), selectedBars: new Set<string>(), clearBars: vi.fn(), again: vi.fn() });
  const view = render(<PlanningBoardSeibanShelf {...searchProps} onSearchingChange={onSearchingChange} entered={entered(false)} />);
  pressShelfDigits('1', '2');
  expect(told).toEqual([]);
  view.rerender(<PlanningBoardSeibanShelf {...searchProps} onSearchingChange={onSearchingChange} entered={entered(true)} />);
  expect(told).toEqual([true]);
  pressShelfDigits('3');
  expect(told).toEqual([true]);
  view.rerender(<PlanningBoardSeibanShelf {...searchProps} onSearchingChange={onSearchingChange} entered={entered(false)} />);
  expect(told).toEqual([true, false]);
  view.rerender(<PlanningBoardSeibanShelf {...searchProps} onSearchingChange={onSearchingChange} entered={entered(true)} />);
  view.unmount();
  expect(told).toEqual([true, false, true, false]);
});

it('matches only the digits from the normalized model name', () => {
  render(<PlanningBoardSeibanShelf {...searchProps} />);
  fireEvent.click(screen.getByRole('button', { name: '機種名', exact: true }));
  pressShelfDigits('1', '2');
  expect(screen.getByRole('button', { name: 'S21', exact: true })).toBeVisible();
  expect(screen.getByRole('button', { name: 'S30', exact: true })).toHaveTextContent('MX-1A2');
  expect(screen.queryByRole('button', { name: 'S1', exact: true })).not.toBeInTheDocument();
});

it('matches digits beyond the displayed model name length', () => {
  const longItems = [{ ...items[0]!, itemId: 'long', fseiban: 'S40', machineName: `${'Ａ'.repeat(40)}９８７` }];
  const longColors = new Map([['S40', 'bg-sky-400']]);
  render(<PlanningBoardSeibanShelf {...props} seibanColors={longColors} columns={buildPlanningBoardSeibanShelf(longItems, [], ['021'], longColors)} />);
  fireEvent.click(screen.getByRole('button', { name: '機種名', exact: true }));
  pressShelfDigits('9', '8', '7');
  expect(screen.getByRole('button', { name: 'S40', exact: true })).toBeVisible();
});

it('keeps the entered digits when switching the search mode in either direction', () => {
  render(<PlanningBoardSeibanShelf {...searchProps} />);
  pressShelfDigits('2', '1');
  expect(screen.getByRole('button', { name: 'S21', exact: true })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '機種名', exact: true }));
  expect(screen.getByText('21', { exact: true })).toBeVisible();
  expect(screen.getByRole('group', { name: '製番の棚' })).toBeEmptyDOMElement();
  fireEvent.click(screen.getByRole('button', { name: '製番', exact: true }));
  expect(screen.getByText('21', { exact: true })).toBeVisible();
  expect(screen.getByRole('button', { name: 'S21', exact: true })).toBeVisible();
});

it('deletes the last digit and resets the search', () => {
  render(<PlanningBoardSeibanShelf {...searchProps} />);
  const backspace = screen.getByRole('button', { name: '1文字消す' });
  const reset = screen.getByRole('button', { name: '↺' });
  pressShelfDigits('1', '2');
  expect(screen.getByRole('group', { name: '製番の棚' })).toBeEmptyDOMElement();
  fireEvent.click(backspace);
  expect(screen.getByRole('button', { name: 'S1', exact: true })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'S30', exact: true })).not.toBeInTheDocument();
  fireEvent.click(reset);
  expect(backspace).toBeDisabled();
  expect(reset).toBeDisabled();
  expect(screen.getByRole('button', { name: 'S30', exact: true })).toBeVisible();
});

it('shows only columns that match both the search and the remaining filter, hiding only fully completed columns', () => {
  const completedOthers = searchableItems.map(item => item.fseiban === 'S1' ? item : { ...item, isCompleted: true });
  render(<PlanningBoardSeibanShelf {...searchProps} columns={buildPlanningBoardSeibanShelf(completedOthers, [], ['021'], searchableColors)} />);
  pressShelfDigits('1');
  expect(screen.getByRole('button', { name: 'S21', exact: true })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(screen.getByRole('button', { name: 'S1', exact: true })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'S21', exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'S30', exact: true })).not.toBeInTheDocument();
});

it('keeps a column whose tiles are all placed but not completed under 残り', () => {
  render(<PlanningBoardSeibanShelf {...searchProps} />);
  expect(screen.getByRole('button', { name: 'S21', exact: true })).toHaveTextContent('1/1');
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(screen.getByTestId('planning-shelf-tile-d')).toBeVisible();
});

it('hides only the completed tile of a partly completed column under 残り', () => {
  const partly = items.map(item => item.itemId === 'c' ? { ...item, isCompleted: true } : item);
  render(<PlanningBoardSeibanShelf {...props} columns={buildPlanningBoardSeibanShelf(partly, [], ['021'], colors)} />);
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(screen.getByRole('button', { name: 'S1', exact: true })).toBeVisible();
  expect(screen.getByTestId('planning-shelf-tile-a')).toBeVisible();
  expect(screen.getByTestId('planning-shelf-tile-b')).toBeVisible();
  expect(screen.queryByTestId('planning-shelf-tile-c')).not.toBeInTheDocument();
});

it('keeps only one tile selected: a second tile replaces the first and a pressed tile deselects', () => {
  render(<PlanningBoardSeibanShelf {...props} />);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
  expect(screen.getByTestId('planning-shelf-tile-a')).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('1件')).toBeInTheDocument();
  fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
  expect(screen.queryByText('1件')).not.toBeInTheDocument();
});

it('uses the legend focus behavior and highlights only the selected bar item', () => {
  const { rerender } = render(<PlanningBoardSeibanShelf {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'S1' }));
  expect(props.onFocusSeiban).toHaveBeenCalledWith('S1');
  rerender(<PlanningBoardSeibanShelf {...props} focusedSeiban="S1" highlightedItemId="b" />);
  fireEvent.click(screen.getByRole('button', { name: 'S1' }));
  expect(props.onFocusedSeibanChange).toHaveBeenCalledWith(null);
  expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('data-highlighted');
  expect(screen.getByTestId('planning-shelf-tile-a')).not.toHaveAttribute('data-highlighted');
});

it('collapses to the unchanged legend and persists across remounts, then opens', () => {
  const view = render(<PlanningBoardSeibanShelf {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '製番の棚を畳む' }));
  expect(screen.queryByRole('group', { name: '製番の棚' })).not.toBeInTheDocument();
  expect(within(screen.getByRole('group', { name: '製番の色分け凡例' })).getByRole('button', { name: 'S1' })).toBeInTheDocument();
  expect(JSON.parse(localStorage.getItem(SEIBAN_SHELF_STORAGE_KEY)!)).toEqual({ schemaVersion: 1, open: false });
  view.unmount(); render(<PlanningBoardSeibanShelf {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '製番の棚を開く' }));
  expect(screen.getByRole('group', { name: '製番の棚' })).toBeVisible();
});

it('puts the open and collapse buttons at the left end of the shelf', () => {
  const view = render(<PlanningBoardSeibanShelf {...props} />);
  const collapse = screen.getByRole('button', { name: '製番の棚を畳む' });
  expect(collapse.parentElement!.firstElementChild).toBe(collapse);
  fireEvent.click(collapse);
  const open = screen.getByRole('button', { name: '製番の棚を開く' });
  expect(open.parentElement!.firstElementChild).toBe(open);
  view.unmount();
});

it.each(['{', 'null', '{"schemaVersion":2,"open":false}', '{"schemaVersion":1,"open":"false"}'])('opens on invalid saved state: %s', saved => {
  localStorage.setItem(SEIBAN_SHELF_STORAGE_KEY, saved);
  expect(renderHook(usePersistedPlanningBoardShelf).result.current.open).toBe(true);
});

it('keeps working when storage reads and writes fail', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  const { result } = renderHook(usePersistedPlanningBoardShelf);
  expect(result.current.open).toBe(true);
  act(() => result.current.changeOpen(false));
  expect(result.current.open).toBe(false);
});

it.each([false, true])('waits for the existing write queue and retains unsaved selection on failure (failed=%s)', failed => {
  const interactionRef = createRef<SeibanShelfHandle>();
  const move = vi.fn();
  const actions = { move, reorder: vi.fn(), canMove: () => true };
  const getDrop = () => ({ resource: '021', bar: { item: items[0] } as GanttBar, placement: 'before' as const, left: 0 });
  const draw = (members: GrindingPlanningBoardItem[], writePending = false) => <PlanningBoardSeibanShelf {...props}
    columns={buildPlanningBoardSeibanShelf(members, [], ['021'], colors)} interactionRef={interactionRef} getDrop={getDrop}
    actions={actions} resources={['021']} writePending={writePending} />;
  const { rerender } = render(draw(items));
  fireEvent.click(screen.getByRole('button', { name: 'フランジ P1 ×2' }));
  act(() => { expect(interactionRef.current!.placeAt(10, 10)).toBe(true); });
  expect(move).toHaveBeenCalledTimes(1);
  // An optimistic resource/rank change is not a save acknowledgement.
  const optimistic = items.map(item => item.itemId === 'b' ? { ...item, effectiveResourceCd: '021', alternateRank: 1 } : item);
  rerender(draw(optimistic, true));
  expect(move).toHaveBeenCalledTimes(1);
  expect(screen.getByText('1件')).toBeInTheDocument();
  const saved = items.map(item => item.itemId === 'b' ? { ...item, effectiveResourceCd: '021', itemRevision: 'saved', version: 2 } : item);
  rerender(draw(failed ? items : saved));
  expect(move).toHaveBeenCalledTimes(1);
  if (failed) {
    expect(screen.getByText('1件')).toBeInTheDocument();
    act(() => { expect(interactionRef.current!.placeAt(10, 10)).toBe(true); });
    expect(move).toHaveBeenCalledTimes(2);
  }
});

it('checks the committed arrival state on press even if the shelf props did not change', () => {
  const interactionRef = createRef<SeibanShelfHandle>();
  const getDrop = vi.fn((_x: number, _y: number, bar: GanttBar, allowed: ReadonlySet<string>) => {
    expect(bar.arrivalPending).toBe(true);
    expect(allowed.size).toBe(0);
    return null;
  });
  const resources = ['021'];
  const draw = (arrived: boolean) => {
    const layout = buildPlanningBoardGanttLayout({ items: [{ ...items[0]!, arrived, requiredMinutes: 30, isCompleted: false }],
      resources, seibanOrder: ['S1'], allocation: 'alternate', view: 'resource', arrivalFilterEnabled: true,
      dailyHoursByResource: {}, today: '2026-11-05', scale: 2, mode: 'forward', now: new Date('2026-11-05T08:00:00+09:00') });
    return <ShelfReads.Provider value={planningBoardGanttReads(layout)}><PlanningBoardSeibanShelf {...props}
      interactionRef={interactionRef} resources={resources} getDrop={getDrop} /></ShelfReads.Provider>;
  };
  const view = render(draw(true));
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  view.rerender(draw(false));
  act(() => { interactionRef.current!.placeAt(10, 10); });
  expect(getDrop).toHaveBeenCalledTimes(1);
});

it('dispatches two selected tiles in shelf order through rank-only commits', () => {
  const interactionRef = createRef<SeibanShelfHandle>();
  const members = items.map((item, i) => ({ ...item, originalResourceCd: '021', alternateRank: i + 1, itemRevision: 'r1',
    version: 1, requiredMinutes: 30, requiredMinutesKnown: true, isCompleted: false }));
  const resources = ['021'];
  const columns = buildPlanningBoardSeibanShelf(members, [], resources, colors, 'cutting', true);
  const actions = { move: vi.fn(), reorder: vi.fn(), canMove: () => true };
  const entered = { only: true, place: () => false, selectedBars: new Set<string>(), clearBars: vi.fn(), again: vi.fn() };
  const getDrop = () => ({ resource: '021', bar: { item: members[2] } as GanttBar, placement: 'before' as const, left: 0 });
  const layout = buildPlanningBoardGanttLayout({ items: members, resources, seibanOrder: ['S1'], allocation: 'alternate',
    view: 'resource', dailyHoursByResource: {}, today: '2026-11-05', scale: 2, mode: 'forward', now: new Date('2026-11-05T08:00:00+09:00') });
  const draw = (order: string, writePending = false) => {
    const reads = planningBoardGanttReads({ ...layout, groups: layout.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
      ...row, bars: row.bars.map(bar => ({ ...bar, alternateIndex: order.indexOf(bar.item.itemId) }))
    })) })) });
    return <ShelfReads.Provider value={reads}><PlanningBoardSeibanShelf {...props} columns={columns} resources={resources}
      entered={entered} actions={actions} interactionRef={interactionRef} getDrop={getDrop} writePending={writePending} /></ShelfReads.Provider>;
  };
  const { rerender } = render(draw('bac'));
  for (const id of ['b', 'a']) fireEvent.click(screen.getByTestId('planning-shelf-tile-' + id));
  rerender(draw('abc'));
  act(() => { expect(interactionRef.current!.placeAt(10, 10)).toBe(true); });
  const sent = () => actions.reorder.mock.calls.map(([item]) => item.itemId);
  expect(sent()).toEqual(['a']);
  rerender(draw('abc', true));
  rerender(draw('bac', true));
  expect(sent()).toEqual(['a']);
  rerender(draw('bac'));
  expect(sent()).toEqual(['a', 'b']);
  rerender(draw('abc', true));
  rerender(draw('abc'));
  expect(screen.queryByText('1件')).toBeNull();
  expect(sent()).toEqual(['a', 'b']);
});

it.each([false, true])('settles rank-only reorders on the pending falling edge without losing failed selections (failed=%s)', async failed => {
  const interactionRef = createRef<SeibanShelfHandle>();
  const members = items.map((item, index) => ({ ...item, originalResourceCd: '021', alternateRank: index + 1, itemRevision: 'r1', version: 1 }));
  const reorder = vi.fn();
  const actions = { move: vi.fn(), reorder, canMove: () => true };
  const getDrop = () => ({ resource: '021', bar: { item: members[2] } as GanttBar, placement: 'after' as const, left: 0 });
  const draw = (order: string[], writePending = false) => <PlanningBoardSeibanShelf {...props}
    columns={buildPlanningBoardSeibanShelf(members.map(item => ({ ...item, alternateRank: order.indexOf(item.itemId) + 1 })), [], ['021'], colors)}
    interactionRef={interactionRef} getDrop={getDrop} actions={actions} resources={['021']} writePending={writePending} />;
  const { rerender } = render(draw(['a', 'b', 'c']));
  fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
  act(() => { expect(interactionRef.current!.placeAt(10, 10)).toBe(true); });
  expect(reorder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'b' }), expect.objectContaining({ itemId: 'c' }), 'after');
  rerender(draw(['a', 'c', 'b'], true));
  await nextFrame();
  expect(reorder).toHaveBeenCalledTimes(1);
  expect(screen.getByText('1件')).toBeInTheDocument();
  rerender(draw(failed ? ['a', 'b', 'c'] : ['a', 'c', 'b']));
  expect(reorder).toHaveBeenCalledTimes(1);
  if (failed) {
    expect(screen.getByText('1件')).toBeInTheDocument();
    act(() => { expect(interactionRef.current!.placeAt(10, 10)).toBe(true); });
    expect(reorder).toHaveBeenCalledTimes(2);
  } else {
    expect(screen.queryByText('1件')).not.toBeInTheDocument();
  }
});

const manyItems = Array.from({ length: 12 }, (_, index) => ({ ...items[0]!, itemId: `item-${index}`, fseiban: `S${index}`, originalResourceCd: null }));
const manyColors = new Map(manyItems.map(item => [item.fseiban, 'bg-sky-400']));
const manyColumns = buildPlanningBoardSeibanShelf(manyItems, [], ['021'], manyColors);
const manyProps = { ...props, columns: manyColumns, seibanColors: manyColors };
const nextFrame = () => act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
const measureShelf = () => vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
  return this.getAttribute('aria-label') === '製番の棚' ? 464 : 0;
});

it('scrolls by a page, updates the virtual window, and disables arrows at the edges', async () => {
  const width = measureShelf();
  const contentWidth = manyColumns.length * SHELF_COLUMN_STRIDE + 4;
  const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(contentWidth);
  render(<PlanningBoardSeibanShelf {...manyProps} />);
  const strip = screen.getByRole('group', { name: '製番の棚' });
  const scrollBy = vi.fn(({ left }: ScrollToOptions) => {
    strip.scrollLeft = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, strip.scrollLeft + (left ?? 0)));
    fireEvent.scroll(strip);
  });
  Object.defineProperty(strip, 'scrollBy', { value: scrollBy });
  const left = screen.getByRole('button', { name: '製番の棚を左へ送る' });
  const right = screen.getByRole('button', { name: '製番の棚を右へ送る' });
  expect(left).toBeDisabled();
  expect(right).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'S5', exact: true })).not.toBeInTheDocument();
  fireEvent.click(right);
  expect(scrollBy).toHaveBeenLastCalledWith({ left: 2 * SHELF_COLUMN_STRIDE, behavior: 'smooth' });
  await nextFrame();
  expect(screen.getByRole('button', { name: 'S5', exact: true })).toBeVisible();
  expect(left).toBeEnabled();

  strip.scrollLeft = contentWidth - strip.clientWidth;
  fireEvent.scroll(strip);
  await nextFrame();
  expect(right).toBeDisabled();
  fireEvent.click(left);
  expect(scrollBy).toHaveBeenLastCalledWith({ left: -2 * SHELF_COLUMN_STRIDE, behavior: 'smooth' });
  await nextFrame();
  expect(right).toBeEnabled();

  width.mockReturnValue(contentWidth);
  fireEvent(window, new Event('resize'));
  await nextFrame();
  expect(left).toBeDisabled();
  expect(right).toBeDisabled();

  width.mockReturnValue(464);
  fireEvent(window, new Event('resize'));
  await nextFrame();
  expect(right).toBeEnabled();
  scrollWidth.mockReturnValue(3 * SHELF_COLUMN_STRIDE + 4);
  pressShelfDigits('1');
  scrollWidth.mockReturnValue(SHELF_COLUMN_STRIDE + 4);
  pressShelfDigits('1');
  expect(screen.getByRole('button', { name: 'S11', exact: true })).toBeVisible();
  expect(left).toBeDisabled();
  expect(right).toBeDisabled();
});

it('mounts only visible columns plus two on each side and batches passive scroll events in one frame', async () => {
  measureShelf();
  const addListener = vi.spyOn(HTMLElement.prototype, 'addEventListener');
  render(<PlanningBoardSeibanShelf {...manyProps} />);
  expect(addListener).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });
  expect(columnRenders.slice(-4)).toEqual(['S0', 'S1', 'S2', 'S3']);
  expect(screen.queryByRole('button', { name: 'S4', exact: true })).not.toBeInTheDocument();
  const strip = screen.getByRole('group', { name: '製番の棚' });
  const raf = vi.spyOn(window, 'requestAnimationFrame');
  // The previous column ends exactly here; its trailing gap is not a visible column.
  strip.scrollLeft = 5 * 232;
  fireEvent.scroll(strip);
  fireEvent.scroll(strip);
  expect(raf).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId('planning-shelf-tile-item-5')).not.toBeInTheDocument();
  await nextFrame();
  expect(screen.queryByTestId('planning-shelf-tile-item-2')).not.toBeInTheDocument();
  expect(screen.getByTestId('planning-shelf-tile-item-3')).toBeInTheDocument();
  expect(screen.getByTestId('planning-shelf-tile-item-8')).toBeInTheDocument();
  expect(screen.queryByTestId('planning-shelf-tile-item-9')).not.toBeInTheDocument();
  expect(strip.firstElementChild).toHaveStyle({ width: `${3 * 232 - 4}px` });
  expect(strip.lastElementChild).toHaveStyle({ width: `${3 * 232 - 4}px` });
});

it('reveals an offscreen focused seiban or highlighted bar, and leaves manual scrolling alone', async () => {
  measureShelf();
  const { rerender } = render(<PlanningBoardSeibanShelf {...manyProps} />);
  const strip = screen.getByRole('group', { name: '製番の棚' });
  rerender(<PlanningBoardSeibanShelf {...manyProps} focusedSeiban="S10" />);
  expect(strip.scrollLeft).toBeGreaterThan(0);
  expect(screen.getByRole('button', { name: 'S10', exact: true })).toHaveAttribute('aria-pressed', 'true');
  strip.scrollLeft = 0;
  fireEvent.scroll(strip);
  await nextFrame();
  expect(strip.scrollLeft).toBe(0);
  expect(screen.queryByRole('button', { name: 'S10', exact: true })).not.toBeInTheDocument();
  rerender(<PlanningBoardSeibanShelf {...manyProps} focusedSeiban="S10" highlightedItemId="item-11" />);
  expect(strip.scrollLeft).toBeGreaterThan(0);
  expect(screen.getByTestId('planning-shelf-tile-item-11')).toHaveAttribute('data-highlighted');
  rerender(<PlanningBoardSeibanShelf {...manyProps} highlightedItemId="item-0" />);
  expect(strip.scrollLeft).toBe(0);
  expect(screen.getByTestId('planning-shelf-tile-item-0')).toHaveAttribute('data-highlighted');
});

it.each([
  { focusedSeiban: 'S10', highlightedItemId: null, shorten: false },
  { focusedSeiban: 'S10', highlightedItemId: null, shorten: true },
  { focusedSeiban: null, highlightedItemId: 'item-10', shorten: false },
  { focusedSeiban: null, highlightedItemId: 'item-10', shorten: true }
])('preserves manual horizontal scroll across column refreshes ($focusedSeiban, $highlightedItemId, shorten=$shorten)', async ({ shorten, ...focus }) => {
  measureShelf();
  const { rerender } = render(<PlanningBoardSeibanShelf {...manyProps} {...focus} />);
  const strip = screen.getByRole('group', { name: '製番の棚' });
  expect(strip.scrollLeft).toBeGreaterThan(232);
  strip.scrollLeft = 232;
  fireEvent.scroll(strip);
  await nextFrame();
  const refreshed = (shorten ? manyItems.slice(0, -1) : manyItems).map(item => ({ ...item }));
  rerender(<PlanningBoardSeibanShelf {...manyProps} {...focus} columns={buildPlanningBoardSeibanShelf(refreshed, [], ['021'], manyColors)} />);
  expect(strip.scrollLeft).toBe(232);
  expect(screen.getByTestId('planning-shelf-tile-item-1')).toBeInTheDocument();
});

it('rerenders only columns whose local selection, bar highlight or focus changes', () => {
  measureShelf();
  const { rerender } = render(<PlanningBoardSeibanShelf {...manyProps} />);
  columnRenders.length = 0;
  fireEvent.click(screen.getByTestId('planning-shelf-tile-item-0'));
  expect(columnRenders).toEqual(['S0']);
  columnRenders.length = 0;
  fireEvent.click(screen.getByTestId('planning-shelf-tile-item-1'));
  expect(columnRenders).toEqual(['S0', 'S1']);
  columnRenders.length = 0;
  rerender(<PlanningBoardSeibanShelf {...manyProps} highlightedItemId="item-0" />);
  expect(columnRenders).toEqual(['S0']);
  columnRenders.length = 0;
  rerender(<PlanningBoardSeibanShelf {...manyProps} highlightedItemId="item-1" />);
  expect(columnRenders).toEqual(['S0', 'S1']);
  columnRenders.length = 0;
  rerender(<PlanningBoardSeibanShelf {...manyProps} highlightedItemId="item-1" focusedSeiban="S1" />);
  expect(columnRenders).toEqual(['S1']);
  columnRenders.length = 0;
  fireEvent.click(screen.getByRole('button', { name: '選択を外す' }));
  expect(columnRenders).toEqual(['S1']);
});

it('retains offscreen tile selections across window unmounts and reopening', async () => {
  measureShelf();
  render(<PlanningBoardSeibanShelf {...manyProps} />);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-item-0'));
  const strip = screen.getByRole('group', { name: '製番の棚' });
  strip.scrollLeft = 8 + 8 * 232;
  fireEvent.scroll(strip);
  await nextFrame();
  expect(screen.queryByTestId('planning-shelf-tile-item-0')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '製番の棚を畳む' }));
  fireEvent.click(screen.getByRole('button', { name: '製番の棚を開く' }));
  expect(screen.getByTestId('planning-shelf-tile-item-0')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('1件')).toBeInTheDocument();
});

it('reveals a pressed overscan header and adjusts the window on resize and filtering near the end', async () => {
  const width = measureShelf();
  const partlyCompleted = manyItems.map((item, index) => index < 10 ? { ...item, isCompleted: true } : item);
  const columns = buildPlanningBoardSeibanShelf(partlyCompleted, [], ['021'], manyColors);
  render(<PlanningBoardSeibanShelf {...manyProps} columns={columns} />);
  const strip = screen.getByRole('group', { name: '製番の棚' });
  fireEvent.click(screen.getByRole('button', { name: 'S3', exact: true }));
  expect(props.onFocusSeiban).toHaveBeenCalledWith('S3');
  expect(strip.scrollLeft).toBeGreaterThan(0);
  strip.scrollLeft = 4 + 10 * 232;
  fireEvent.scroll(strip);
  await nextFrame();
  expect(screen.queryByTestId('planning-shelf-tile-item-0')).not.toBeInTheDocument();
  width.mockImplementation(function (this: HTMLElement) { return this === strip ? 12 * 232 + 4 : 0; });
  fireEvent(window, new Event('resize'));
  await nextFrame();
  expect(strip.scrollLeft).toBe(0);
  expect(screen.getByTestId('planning-shelf-tile-item-0')).toBeInTheDocument();
  width.mockImplementation(function (this: HTMLElement) { return this === strip ? 464 : 0; });
  strip.scrollLeft = 4 + 10 * 232;
  fireEvent.scroll(strip);
  await nextFrame();
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(strip.scrollLeft).toBe(4);
  expect(screen.getByTestId('planning-shelf-tile-item-10')).toBeInTheDocument();
  expect(screen.getByTestId('planning-shelf-tile-item-11')).toBeInTheDocument();
  expect(screen.queryByTestId('planning-shelf-tile-item-0')).not.toBeInTheDocument();
});

it('places the next piece while the previous one is being saved only when showing entered pieces', () => {
  const place = vi.fn().mockReturnValue(true);
  const members = items.map(item => ({ ...item, originalResourceCd: '021', entered: false }));
  const draw = (only: boolean) => <PlanningBoardSeibanShelf {...props} writePending
    columns={buildPlanningBoardSeibanShelf(members, [], ['021'], colors, 'cutting', true)}
    entered={{ only, place, selectedBars: new Set(), clearBars: vi.fn(), again: vi.fn() }}
    resources={['021']} actions={{ canMove: () => true, move: vi.fn(), reorder: vi.fn() }} />;
  const { rerender } = render(draw(true));
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  fireEvent.click(screen.getByRole('button', { name: '021', exact: true }));
  expect(place).toHaveBeenCalledOnce();
  rerender(draw(false));
  for (const button of screen.queryAllByRole('button', { name: '021', exact: true })) fireEvent.click(button);
  expect(place).toHaveBeenCalledOnce();
});

it('completes the selected pieces from the head without placing them, and clears the selection', () => {
  const place = vi.fn().mockReturnValue(true);
  const onComplete = vi.fn().mockResolvedValue(undefined);
  const members = items.map(item => ({ ...item, originalResourceCd: '021', entered: false }));
  const value = { items: [], onToggle: vi.fn(), onComplete, pendingIds: new Set<string>(), disabled: false, refresh: vi.fn() };
  render(<PlanningBoardShelfCompletionContext.Provider value={value}><PlanningBoardSeibanShelf {...props}
    columns={buildPlanningBoardSeibanShelf(members, [], ['021', '022'], colors, 'cutting', true)}
    entered={{ only: true, place, selectedBars: new Set(), clearBars: vi.fn(), again: vi.fn() }}
    resources={['021', '022']} actions={{ canMove: () => true, move: vi.fn(), reorder: vi.fn() }} /></PlanningBoardShelfCompletionContext.Provider>);
  expect(screen.queryByRole('button', { name: '選んだ片を完了にする' })).toBeNull();
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  fireEvent.click(screen.getByRole('button', { name: '選んだ片を完了にする' }));
  expect(onComplete).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ itemId: 'a' })]);
  expect(place).not.toHaveBeenCalled();
  expect(screen.queryByText('1件')).toBeNull();
});

it('selects a completed tile to undo it, without counting it or joining the part selection', () => {
  const done = { ...items[2]!, itemId: 'done', isCompleted: true, completionSource: 'manual' } as GrindingPlanningBoardItem;
  const imported = { ...done, itemId: 'imp', completionSource: 'import' } as GrindingPlanningBoardItem;
  const completedColumns = buildPlanningBoardSeibanShelf(items, [], ['021'], colors, undefined, false, [done, imported]);
  const onToggle = vi.fn(); const refresh = vi.fn();
  const value = { items: [done, imported], onToggle, pendingIds: new Set<string>(), disabled: false, refresh };
  render(<PlanningBoardShelfCompletionContext.Provider value={value}><PlanningBoardSeibanShelf {...props} columns={completedColumns} /></PlanningBoardShelfCompletionContext.Provider>);
  expect(screen.queryByRole('button', { name: '未完了に戻す' })).toBeNull();
  fireEvent.click(screen.getByTestId('planning-shelf-tile-done'));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.getByTestId('planning-shelf-tile-done')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByText('1件')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '未完了に戻す' }));
  expect(onToggle).toHaveBeenCalledWith(done);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-imp'));
  expect(screen.getByTestId('planning-shelf-tile-imp')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByRole('button', { name: '取込で完了' })).toBeNull();
  expect(screen.queryByRole('button', { name: '未完了に戻す' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'すべて' }).nextElementSibling!);
  expect(screen.queryByTestId('planning-shelf-tile-done')).toBeNull();
  fireEvent.click(screen.getByText('フランジ'));
  expect(screen.queryByText('1件')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '取込で完了' })).toBeNull();
});

it('keeps the column after the last bar on the shown machine is completed by hand', () => {
  const onMachine = (completionSource: string) => ({ ...items[2]!, itemId: 'done', isCompleted: true, completionSource, originalResourceCd: '021', effectiveResourceCd: '021' }) as GrindingPlanningBoardItem;
  const layout = { groups: [], forwardQueue: [] } as unknown as GanttLayout;
  const columnsFor = (item: GrindingPlanningBoardItem, resource = '021') => renderHook(
    () => usePlanningBoardSeibanShelf(layout, items, [resource], [], new Set(), true),
    { wrapper: ({ children }) => <PlanningBoardShelfCompletionContext.Provider value={{ items: [item], onToggle: vi.fn(), pendingIds: new Set(), disabled: false, refresh: vi.fn() }}>{children}</PlanningBoardShelfCompletionContext.Provider> }
  ).result.current.map(column => column.seiban);
  expect(columnsFor(onMachine('manual'))).toEqual([items[2]!.fseiban]);
  expect(columnsFor(onMachine('import'))).toEqual([]);
  expect(columnsFor(onMachine('manual'), '588')).toEqual([]);
});

it('moves blinking columns and parts forward in order and keeps them there after dismissal', () => {
  const members = [
    { ...items[0]!, fseiban: 'S1' },
    { ...items[1]!, fseiban: 'S2' },
    { ...items[2]!, fseiban: 'S3' }
  ];
  const finished = [
    { ...members[1]!, itemId: 'done2', fhincd: 'P2', fhinmei: '部品2', isCompleted: true },
    { ...members[2]!, itemId: 'done3', fhincd: 'P3', fhinmei: '部品3', isCompleted: true }
  ];
  const colors = new Map(members.map(item => [item.fseiban, 'bg-sky-400']));
  const project = (ids: string[], promoted: string[] = []) => buildPlanningBoardSeibanShelf(members, [], ['021'], colors, 'cutting', false, finished, new Set(ids), promoted);
  const sorted = project(['done3', 'done2']);
  expect(sorted.map(column => column.seiban)).toEqual(['S2', 'S3', 'S1']);
  expect(sorted[0]?.parts.map(part => part.code)).toEqual(['P2', 'P1']);
  expect(sorted[1]?.parts.map(part => part.code)).toEqual(['P3', 'P1']);
  const kept = project([], ['done3', 'done2']);
  expect(kept.map(column => column.seiban)).toEqual(['S3', 'S2', 'S1']);
  expect(kept[0]?.parts.map(part => part.code)).toEqual(['P3', 'P1']);
  expect(kept.every(column => !column.blinking)).toBe(true);
  expect(project(['done2'], ['done3']).map(column => column.seiban)).toEqual(['S2', 'S3', 'S1']);
  expect(project([]).map(column => column.seiban)).toEqual(['S1', 'S2', 'S3']);
  const undone = buildPlanningBoardSeibanShelf([...members, { ...finished[1]!, isCompleted: false }], [], ['021'], colors, 'cutting', false, [finished[0]!], new Set(), ['done3', 'done2']);
  expect(undone.map(column => column.seiban)).toEqual(['S2', 'S1', 'S3']);
});

it('keeps an imported completion-only column in remaining view while it blinks', () => {
  const done = { ...items[0]!, isCompleted: true, completionSource: 'import' } as const;
  const layout = { groups: [], forwardQueue: [] } as unknown as GanttLayout;
  function Shelf() {
    const columns = usePlanningBoardSeibanShelf(layout, [], ['021'], [], new Set(), true);
    return <PlanningBoardSeibanShelf {...props} columns={columns} />;
  }
  const value = { items: [done], onToggle: vi.fn(), pendingIds: new Set<string>(), disabled: false, refresh: vi.fn(),
    beacons: { ids: new Set([done.itemId]), dismiss: vi.fn(), dismissAll: vi.fn() } };
  render(<PlanningBoardShelfCompletionContext.Provider value={value}><Shelf /></PlanningBoardShelfCompletionContext.Provider>);
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  expect(screen.getByRole('button', { name: 'S1' })).toBeVisible();
  expect(screen.getByTestId('planning-shelf-tile-a')).toHaveClass('motion-safe:before:animate-day-goal-beacon');
});

it('dismisses the frame on the first click and selects the completion on the second click', () => {
  const done = { ...items[0]!, isCompleted: true, completionSource: 'manual' } as const;
  const refresh = vi.fn();
  function Shelf() {
    const [ids, setIds] = useState(new Set([done.itemId]));
    const value = { items: [done], onToggle: vi.fn(), pendingIds: new Set<string>(), disabled: false, refresh,
      beacons: { ids, dismiss: () => setIds(new Set()), dismissAll: vi.fn() } };
    const columns = buildPlanningBoardSeibanShelf([done], [], ['021'], colors, 'cutting', false, [], ids);
    return <PlanningBoardShelfCompletionContext.Provider value={value}><PlanningBoardSeibanShelf {...props} columns={columns} /></PlanningBoardShelfCompletionContext.Provider>;
  }
  render(<Shelf />);
  const tile = screen.getByTestId('planning-shelf-tile-a');
  expect(tile).toHaveClass('before:border-[#22c55e]');
  fireEvent.click(tile);
  expect(tile).not.toHaveClass('before:border-[#22c55e]');
  expect(tile).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByRole('button', { name: '未完了に戻す' })).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  fireEvent.click(tile);
  expect(tile).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '未完了に戻す' })).toBeVisible();
});

it('stops every blink from the shelf head and dims the button when none are left', () => {
  const done = [{ ...items[0]!, isCompleted: true, completionSource: 'manual' }, { ...items[1]!, isCompleted: true, completionSource: 'manual' }] as const;
  function Shelf() {
    const [ids, setIds] = useState(new Set(done.map(item => item.itemId)));
    const value = { items: [...done], onToggle: vi.fn(), pendingIds: new Set<string>(), disabled: false, refresh: vi.fn(),
      beacons: { ids, dismiss: vi.fn(), dismissAll: () => setIds(new Set()) } };
    const columns = buildPlanningBoardSeibanShelf([...done], [], ['021'], colors, 'cutting', false, [], ids);
    return <PlanningBoardShelfCompletionContext.Provider value={value}><PlanningBoardSeibanShelf {...props} columns={columns} /></PlanningBoardShelfCompletionContext.Provider>;
  }
  render(<Shelf />);
  const stop = screen.getByRole('button', { name: '点滅 2 ✕' });
  expect(stop).toBeEnabled();
  fireEvent.click(stop);
  expect(screen.getByRole('button', { name: '点滅 0 ✕' })).toBeDisabled();
  expect(screen.getByTestId('planning-shelf-tile-a')).not.toHaveClass('before:border-[#22c55e]');
});

it('shows only the JST completion time on hover when there is a timestamp', () => {
  const done = { ...items[0]!, isCompleted: true, completedAt: '2026-12-02T15:05:00Z' };
  const undated = { ...items[1]!, isCompleted: true, completedAt: null };
  render(<PlanningBoardSeibanShelf {...props} columns={buildPlanningBoardSeibanShelf([done, undated], [], ['021'], colors)} />);
  const tile = screen.getByTestId('planning-shelf-tile-a');
  expect(tile).not.toHaveAttribute('title');
  fireEvent.pointerOver(tile);
  expect(screen.getByRole('tooltip').textContent).toBe('2026/12/03 00:05');
  fireEvent.pointerOut(tile);
  fireEvent.pointerOver(screen.getByTestId('planning-shelf-tile-b'));
  expect(screen.queryByRole('tooltip')).toBeNull();
});

it('underlines the seiban in the title only while one of its shown tiles has the white frame', () => {
  const title = (seiban: string) => within(screen.getByRole('button', { name: seiban })).getByText(seiban);
  const { rerender } = render(<PlanningBoardSeibanShelf {...searchProps} />);
  const expectUnderlined = (...expected: string[]) =>
    expect(['S1', 'S21', 'S30'].filter(seiban => title(seiban).classList.contains('z-[2]'))).toEqual(expected);
  expectUnderlined();
  // Tapping a bar: the frame and the underline move together, then go away.
  rerender(<PlanningBoardSeibanShelf {...searchProps} highlightedItemId="a" />);
  expectUnderlined('S1');
  rerender(<PlanningBoardSeibanShelf {...searchProps} highlightedItemId="d" />);
  expectUnderlined('S21');
  fireEvent.click(screen.getByRole('button', { name: '機種名' }));
  expectUnderlined('S21');
  // 残り hides the completed tile, so nothing in S1 has the frame any more.
  const completedA = { ...searchProps, columns: buildPlanningBoardSeibanShelf(searchableItems.map(item => item.itemId === 'a' ? { ...item, isCompleted: true } : item), [], ['021'], searchableColors) };
  rerender(<PlanningBoardSeibanShelf {...completedA} highlightedItemId="a" />);
  expect(title('S1')).toHaveClass('z-[2]', 'motion-safe:animate-seiban-float-blink');
  fireEvent.click(screen.getByRole('button', { name: '残り' }));
  expect(screen.queryByTestId('planning-shelf-tile-a')).toBeNull();
  expect(title('S1')).not.toHaveClass('z-[2]');
  fireEvent.click(screen.getByRole('button', { name: 'すべて' }));
  expectUnderlined('S1');
  rerender(<PlanningBoardSeibanShelf {...completedA} highlightedItemId={null} />);
  expectUnderlined();
});

it('underlines the seiban of a tile pressed in the pane or selected as an entered bar, in two-operation, hatched and entered views', () => {
  const only = { only: true, place: vi.fn(), selectedBars: new Set<string>(), clearBars: vi.fn(), again: vi.fn() };
  const enteredColumns = buildPlanningBoardSeibanShelf(items.map(item => ({ ...item, entered: true })), [], ['021'], colors, 'cutting', true,
    [{ ...items[2]!, itemId: 'done', isCompleted: true, completionSource: 'import' } as GrindingPlanningBoardItem]);
  const bars = { columns: enteredColumns, entered: only, resources: ['021'],
    actions: { canMove: () => true, move: vi.fn(), reorder: vi.fn() } };
  const title = () => within(screen.getByRole('button', { name: 'S1' })).getByText('S1');
  const { rerender } = render(<PlanningBoardSeibanShelf {...props} {...bars} />);
  expect(title()).not.toHaveClass('z-[2]');
  for (const id of ['b', 'done']) {
    rerender(<PlanningBoardSeibanShelf {...props} {...bars} entered={{ ...only, selectedBars: new Set([id]) }} />);
    expect(screen.getByTestId(`planning-shelf-tile-${id}`)).toHaveClass('ring-white');
    expect(title()).toHaveClass('z-[2]');
  }
  rerender(<PlanningBoardSeibanShelf {...props} {...bars} />);
  expect(title()).not.toHaveClass('z-[2]');
  rerender(<PlanningBoardSeibanShelf {...props} {...bars} columns={columns} entered={undefined} />);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
  expect(title().classList.contains('z-[2]')).toBe(screen.getByTestId('planning-shelf-tile-b').classList.contains('ring-white'));
  expect(title()).toHaveClass('z-[2]');
  fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
  expect(title()).not.toHaveClass('z-[2]');
});

it('steps the Gantt text size from 11 and keeps it per terminal', () => {
  render(<PlanningBoardSeibanShelf {...props} />);
  fireEvent.click(screen.getByRole('button', { name: 'ガントの文字を大きく' }));
  expect(JSON.parse(localStorage.getItem('kiosk-planning-board-gantt-font')!)).toEqual({ schemaVersion: 1, step: 12 });
  localStorage.setItem('kiosk-planning-board-gantt-font', JSON.stringify({ schemaVersion: 1, step: 10 }));
  fireEvent(window, new StorageEvent('storage', { key: 'kiosk-planning-board-gantt-font' }));
  expect(screen.getByRole('button', { name: 'ガントの文字を小さく' })).toBeDisabled();
  localStorage.setItem('kiosk-planning-board-gantt-font', JSON.stringify({ schemaVersion: 1, step: 22 }));
  fireEvent(window, new StorageEvent('storage', { key: 'kiosk-planning-board-gantt-font' }));
  expect(screen.getByRole('button', { name: 'ガントの文字を大きく' })).toBeDisabled();
});

it('scrolls the gantt to a placed tile when it is selected, but not when deselected or unplaced', () => {
  const onRevealItem = vi.fn();
  render(<PlanningBoardSeibanShelf {...props} onRevealItem={onRevealItem} />);
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  expect(onRevealItem).toHaveBeenCalledExactlyOnceWith('a');
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
  expect(onRevealItem).toHaveBeenCalledOnce();
  expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('aria-pressed', 'true');
});

it('caps the default shelf height with the drag ceiling, so dragging up from it never shrinks the shelf', () => {
  vi.stubGlobal('PointerEvent', MouseEvent);
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768);
  render(<PlanningBoardSeibanShelf {...props} />);
  const viewport = screen.getByRole('group', { name: '製番の棚' });
  // 768 - 360 (header and the gantt minimum) - 36 (toolbar and border)
  expect(viewport.style.height).toContain('372px');
  vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ height: 372 } as DOMRect);
  const handle = screen.getByRole('separator', { name: '製番の棚の高さ' });
  fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 400 });
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 390 });
  expect(viewport.style.height).toBe('372px');
  fireEvent.pointerMove(handle, { pointerId: 1, clientY: 450 });
  expect(viewport.style.height).toBe('322px');
  vi.unstubAllGlobals();
});

function renderHoldable(overrides: Partial<ComponentProps<typeof PlanningBoardSeibanShelf>> = {}, completion: Record<string, unknown> = {}, members: GrindingPlanningBoardItem[] = items) {
  const onComplete = vi.fn().mockResolvedValue(undefined);
  const onDragPreview = vi.fn();
  const value = { items: [], onToggle: vi.fn(), onComplete, pendingIds: new Set<string>(), disabled: false, refresh: vi.fn(), ...completion };
  render(<PlanningBoardShelfCompletionContext.Provider value={value}><PlanningBoardSeibanShelf {...props}
    columns={buildPlanningBoardSeibanShelf(members, [], ['021', '503'], colors)}
    resources={['021', '503']} actions={{ canMove: () => true, move: vi.fn(), reorder: vi.fn() }}
    getDrop={() => null} onDragPreview={onDragPreview} {...overrides} /></PlanningBoardShelfCompletionContext.Provider>);
  return { onComplete, onDragPreview };
}
const press = { button: 0, pointerId: 1, isPrimary: true, clientX: 10, clientY: 10 };

describe('holding a chip', () => {
  // jsdom has no PointerEvent, so button, position and isPrimary would be dropped.
  class TestPointerEvent extends MouseEvent {
    readonly pointerId: number;
    readonly isPrimary: boolean;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.isPrimary = init.isPrimary ?? true;
    }
  }
  beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal('PointerEvent', TestPointerEvent); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it.each([499, 500, 600])('uses a %dms hold when pointerdown is processed 600ms late', duration => {
    const { onComplete } = renderHoldable();
    const chip = screen.getByTestId('planning-shelf-tile-a');
    act(() => { vi.advanceTimersByTime(700); });
    const start = performance.now() - 600;
    const send = (type: string, timeStamp: number) => fireEvent(chip, Object.defineProperty(
      new TestPointerEvent(type, { ...press, bubbles: true }), 'timeStamp', { value: timeStamp }));
    send('pointerdown', start);
    send('pointerup', start + duration);
    fireEvent.click(chip);
    act(() => { vi.advanceTimersByTime(500); });
    expect(onComplete).toHaveBeenCalledTimes(duration >= 500 ? 1 : 0);
    expect(chip).toHaveAttribute('aria-pressed', String(duration < 500));
  });

  it('does not count a short press released while the screen was busy', () => {
    const { onComplete } = renderHoldable();
    const chip = screen.getByTestId('planning-shelf-tile-a');
    act(() => { vi.advanceTimersByTime(700); });
    const start = performance.now() - 600;
    const send = (type: string, timeStamp: number) => fireEvent(chip, Object.defineProperty(
      new TestPointerEvent(type, { ...press, bubbles: true }), 'timeStamp', { value: timeStamp }));
    send('pointerdown', start);
    act(() => { vi.advanceTimersByTime(30); });
    send('pointerup', start + 100);
    act(() => { vi.advanceTimersByTime(500); });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('counts the delay before pointerdown toward the hold timer', () => {
    const { onComplete } = renderHoldable();
    act(() => { vi.advanceTimersByTime(300); });
    fireEvent(screen.getByTestId('planning-shelf-tile-a'), Object.defineProperty(
      new TestPointerEvent('pointerdown', { ...press, bubbles: true }), 'timeStamp', { value: performance.now() - 200 }));
    act(() => { vi.advanceTimersByTime(299); });
    expect(onComplete).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onComplete).toHaveBeenCalledOnce();
  });

  it('completes that chip once at 500ms, and the release does not select it', () => {
    const { onComplete } = renderHoldable();
    const chip = screen.getByTestId('planning-shelf-tile-a');
    fireEvent.pointerDown(chip, press);
    act(() => { vi.advanceTimersByTime(499); });
    expect(onComplete).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(onComplete).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ itemId: 'a' })]);
    fireEvent.pointerUp(chip, press);
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onComplete).toHaveBeenCalledOnce();
    fireEvent.pointerDown(chip, press);
    fireEvent.pointerUp(chip, press);
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['pointer', () => fireEvent.pointerDown(document.body, press)],
    ['key', () => fireEvent.keyDown(document.body, { key: 'Enter' })]
  ])('does not swallow the next %s press when the hold ended without a click', (_name, next) => {
    renderHoldable();
    const chip = screen.getByTestId('planning-shelf-tile-a');
    fireEvent.pointerDown(chip, press);
    act(() => { vi.advanceTimersByTime(500); });
    fireEvent.pointerUp(chip, press);
    next();
    fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
    expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('aria-pressed', 'true');
  });

  it('completes only the held chip of a larger selection and leaves the others selected', () => {
    const { onComplete } = renderHoldable({ entered: { only: true, place: vi.fn(), selectedBars: new Set(), clearBars: vi.fn(), again: vi.fn() } });
    fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
    fireEvent.click(screen.getByTestId('planning-shelf-tile-b'));
    fireEvent.pointerDown(screen.getByTestId('planning-shelf-tile-a'), press);
    act(() => { vi.advanceTimersByTime(500); });
    expect(onComplete).toHaveBeenCalledExactlyOnceWith([expect.objectContaining({ itemId: 'a' })]);
    expect(screen.getByTestId('planning-shelf-tile-a')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('aria-pressed', 'true');
  });

  it.each([
    ['released early', (chip: HTMLElement) => fireEvent.pointerUp(chip, press)],
    ['dragged 8px', (chip: HTMLElement) => fireEvent.pointerMove(chip, { ...press, clientX: 18 })],
    ['cancelled', (chip: HTMLElement) => fireEvent.pointerCancel(chip, press)],
    ['window blurred', () => fireEvent.blur(window)]
  ])('does not complete when %s', (_name, interrupt) => {
    const { onComplete } = renderHoldable();
    const chip = screen.getByTestId('planning-shelf-tile-a');
    fireEvent.pointerDown(chip, press);
    act(() => { vi.advanceTimersByTime(300); });
    interrupt(chip);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('does not complete from a second finger or from the part heading', () => {
    const { onComplete } = renderHoldable({ entered: { only: true, place: vi.fn(), selectedBars: new Set(), clearBars: vi.fn(), again: vi.fn() } });
    fireEvent.pointerDown(screen.getByTestId('planning-shelf-tile-a'), { ...press, isPrimary: false });
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.pointerDown(screen.getByRole('button', { name: /フランジ.*P1/ }), press);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it.each<[string, Parameters<typeof renderHoldable>]>([
    ['the shelf is disabled', [{ disabled: true }]],
    ['completion is disabled', [{}, { disabled: true }]],
    ['the chip is being saved', [{}, { pendingIds: new Set(['a']) }]],
    ['the chip is already completed', [{}, {}, items.map(item => ({ ...item, isCompleted: true }))]],
    ['the standard hours are missing', [{}, {}, items.map(item => ({ ...item, standardHoursMissing: true }))]]
  ])('does not complete when %s', (_name, args) => {
    const { onComplete } = renderHoldable(...args);
    fireEvent.pointerDown(screen.getByTestId('planning-shelf-tile-a'), press);
    act(() => { vi.advanceTimersByTime(1000); });
    expect(onComplete).not.toHaveBeenCalled();
  });
});
