import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { PlanningBoardPlacementContext, PlanningBoardProcessChipsContext } from '../planningBoardProcessChips';

import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { buildPlanningBoardGanttLayout, planningBoardPartKey } from './planningBoardGanttLayout';
import * as ganttReads from './planningBoardGanttReads';
import { PlanningBoardGanttView } from './PlanningBoardGanttView';
import { PlanningBoardWaiting } from './PlanningBoardWaiting';
import { usePlanningBoardBarLocations } from './usePlanningBoardBarLocations';
import { usePlanningBoardEnteredGantt } from './usePlanningBoardEnteredGantt';
import { usePlanningBoardSendOut } from './usePlanningBoardSendOut';
import { usePlanningBoardDragPreview } from './usePlanningBoardSharedDrag';
import { useMachineRows } from './useSharedFoldedRows';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import type { ComponentProps, ReactNode } from 'react';

vi.setConfig({ testTimeout: 60_000 });

const uptimeQuery = vi.hoisted(() => vi.fn(() => ({ data: { resources: [{ resourceCd: '305', medianRunSeconds: 28080 }] } })));
vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: uptimeQuery }));

const shelfRenders = vi.hoisted(() => [] as number[]);
vi.mock('./PlanningBoardSeibanShelf', async importOriginal => {
  const actual = await importOriginal<typeof import('./PlanningBoardSeibanShelf')>();
  const { memo, forwardRef } = await import('react');
  return { ...actual, PlanningBoardSeibanShelf: memo(forwardRef<HTMLDivElement, ComponentProps<typeof actual.PlanningBoardSeibanShelf>>(function CountedShelf(props, ref) {
    shelfRenders.push(1);
    return <actual.PlanningBoardSeibanShelf {...props} ref={ref} />;
  })) };
});

const shelfColumnRenders = vi.hoisted(() => [] as string[]);
vi.mock('./PlanningBoardSeibanShelfColumn', async importOriginal => {
  const actual = await importOriginal<typeof import('./PlanningBoardSeibanShelfColumn')>();
  const { memo } = await import('react');
  return { ...actual, PlanningBoardSeibanShelfColumn: memo(function CountedColumn(props: ComponentProps<typeof actual.PlanningBoardSeibanShelfColumn>) {
    shelfColumnRenders.push(props.column.seiban);
    return <actual.PlanningBoardSeibanShelfColumn {...props} />;
  }) };
});

const shelfBuilds = vi.hoisted(() => vi.fn());
vi.mock('./planningBoardSeibanShelfData', async importOriginal => {
  const actual = await importOriginal<typeof import('./planningBoardSeibanShelfData')>();
  return { ...actual, buildPlanningBoardSeibanShelf: (...args: Parameters<typeof actual.buildPlanningBoardSeibanShelf>) => {
    shelfBuilds(args[2]);
    return actual.buildPlanningBoardSeibanShelf(...args);
  } };
});

// The parent renders this child for each bar. Context updates only render the mark inside it.
const barRenders = vi.hoisted(() => [] as string[]);
vi.mock('./PlanningBoardWaiting', async importOriginal => {
  const actual = await importOriginal<typeof import('./PlanningBoardWaiting')>();
  return { ...actual, DueWaitingMark(props: ComponentProps<typeof actual.DueWaitingMark>) {
    barRenders.push(props.fseiban);
    return <actual.DueWaitingMark {...props} />;
  } };
});

const renders = vi.hoisted(() => [] as string[]);
vi.mock('./PlanningBoardForwardGanttRow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./PlanningBoardForwardGanttRow')>();
  const { memo } = await import('react');
  return { ...actual, PlanningBoardForwardGanttRow: memo(function CountedRow(props: ComponentProps<typeof actual.PlanningBoardForwardGanttRow>) {
    renders.push(props.row.key);
    return <actual.PlanningBoardForwardGanttRow {...props} />;
  }) };
});
const backwardRenders = vi.hoisted(() => [] as string[]);
vi.mock('./PlanningBoardGanttRow', async importOriginal => {
  const actual = await importOriginal<typeof import('./PlanningBoardGanttRow')>();
  const { memo } = await import('react');
  type Props = ComponentProps<typeof actual.PlanningBoardGanttRow>;
  // 行の本体の中で数える(Context による描き直しも入る)。memo の比較は本物を使う。
  const row = actual.PlanningBoardGanttRow as unknown as { type: (props: Props) => ReactNode; compare: ((a: Props, b: Props) => boolean) | null };
  return { ...actual, PlanningBoardGanttRow: memo(function CountedBackwardRow(props: Props) {
    backwardRenders.push(props.row.key);
    return row.type(props);
  }, row.compare ?? undefined) };
});

const item = (itemId: string, resource: string): GrindingPlanningBoardItem => ({
  itemId, kind: 'row', itemRevision: 'r1', version: 1, sourceRowId: itemId,
  fseiban: '26-1001', fhincd: itemId, fhinmei: itemId, machineName: '機種', productNo: itemId, processOrder: '10',
  originalResourceCd: resource, effectiveResourceCd: null, originalDueDate: '2026-11-10', effectiveDueDate: null,
  originalRank: 1, alternateRank: 1, plannedQuantity: 1, requiredMinutes: 60, lslhSurface: false, requiredMinutesKnown: true,
  isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }
});

it('skips acknowledged rows with fresh equal contexts and uses the latest callback and item revisions', async () => {
  const items = [item('a', '305'), item('b', '306')];
  const props = { scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    selectedItemIds: new Set<string>(), resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: true, pinMode: true };
  const draw = (items: GrindingPlanningBoardItem[], toggle: ReturnType<typeof vi.fn>, selectedItemIds = new Set<string>()) => <PlanningBoardProcessChipsContext.Provider
    value={new Map([[planningBoardPartKey(items[0]!), [{ rowId: 'a', resourceCd: '305', isCompleted: false }]]])}>
    <PlanningBoardPlacementContext.Provider value={new Map([[planningBoardPartKey(items[0]!), { shelves: [{ shelfCodeRaw: 'A', label: '棚A', placedAt: '2026-11-01' }] }]])}>
      <PlanningBoardGanttView {...props} selectedItemIds={selectedItemIds} onTogglePin={toggle} layout={buildPlanningBoardGanttLayout({ items, resources: ['305', '306'],
        allocation: 'alternate', view: 'resource', dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05',
        now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' })} />
    </PlanningBoardPlacementContext.Provider>
  </PlanningBoardProcessChipsContext.Provider>;
  const oldToggle = vi.fn();
  const newToggle = vi.fn();
  const { rerender } = render(draw(items, oldToggle));
  renders.length = 0;
  const viewport = screen.getByLabelText('ガントの日付と工程');
  await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
  renders.length = 0;
  viewport.scrollLeft = 1000;
  fireEvent.scroll(viewport);
  fireEvent.scroll(viewport);
  await act(async () => { await new Promise<void>((resolve) => requestAnimationFrame(() => resolve())); });
  expect(renders).toEqual([]);
  const saved = items.map((item) => ({ ...item, version: 2, itemRevision: 'r2' }));
  rerender(draw(saved, newToggle));
  expect(renders).toEqual([]);
  fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
  expect(oldToggle).not.toHaveBeenCalled();
  expect(newToggle).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'a', version: 2, itemRevision: 'r2' }));
  const changed = saved.map((item) => item.itemId === 'a' ? { ...item, fhinmei: '変更後', orderPinned: true } : item);
  rerender(draw(changed, newToggle));
  expect(renders).toEqual(['305']);
  renders.length = 0;
  uptimeQuery.mockReturnValue({ data: { resources: [{ resourceCd: '305', medianRunSeconds: 28080 }] } });
  rerender(draw(changed, newToggle));
  expect(renders).toEqual([]);
  rerender(draw(changed, newToggle, new Set(['a'])));
  expect(renders).toEqual(['305']);
  expect(screen.getByTestId('planning-gantt-bar-a')).toHaveClass('outline-emerald-300');
  expect(screen.getByTestId('planning-gantt-due-a')).toHaveTextContent('▲');
  renders.length = 0;
  rerender(draw(changed, newToggle, new Set(['a', 'outside-this-board'])));
  expect(renders).toEqual([]);
  uptimeQuery.mockReturnValue({ data: { resources: [{ resourceCd: '305', medianRunSeconds: 14400 }] } });
  rerender(draw(changed, newToggle, new Set(['a'])));
  expect(screen.getByText('4.0h')).toBeInTheDocument();
  expect(screen.getByTestId('planning-gantt-bar-a')).toHaveAttribute('aria-label', expect.stringContaining('変更後'));
});

it('batches hit tests without rendering target rows, and uses the release position before the next frame', async () => {
  class TestPointerEvent extends MouseEvent {
    readonly pointerId = 1;
  }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  let hit: Element[] = [];
  const hitTest = vi.fn(() => hit);
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: hitTest });
  try {
    const items = [item('a', '305'), item('b', '306'), item('c', '307')];
    const onResourceMove = vi.fn();
    const capacity = { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() };
    render(<PlanningBoardGanttView layout={buildPlanningBoardGanttLayout({ items, resources: ['305', '306', '307'],
      allocation: 'alternate', view: 'resource', dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05',
      now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' })}
      scale={2} capacity={capacity} resourceNameMap={{}}
      onToggleItem={vi.fn()} onDueDrop={vi.fn()} disabled={false} dragDisabled={false}
      selectedItemIds={new Set()} resourceView focusedSeiban={null} onFocusedSeibanChange={vi.fn()} resourceMove={{ canMoveResource: () => true, onResourceMove }} />);
    const source = screen.getByTestId('planning-gantt-bar-a');
    hit = [screen.getByTestId('planning-gantt-bar-b')];
    renders.length = 0;
    fireEvent.pointerDown(source, { button: 0, clientX: 100, clientY: 10 });
    fireEvent.pointerMove(source, { clientX: 120, clientY: 30 });
    expect(renders).toEqual(['305']);
    expect(source).toHaveStyle({ outline: '3px dashed rgb(251 191 36)', zIndex: '9' });
    renders.length = 0;
    expect(screen.getByTestId('planning-gantt-drag-ghost').style.maxWidth).toBe('');
    hitTest.mockClear();
    for (let i = 0; i < 20; i++) fireEvent.pointerMove(source, { clientX: 121 + i, clientY: 31 + i });
    expect(hitTest).not.toHaveBeenCalled();
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(hitTest).toHaveBeenCalledExactlyOnceWith(140, 50);
    expect(renders).toEqual([]);
    expect(screen.getByTestId('planning-gantt-drag-ghost').style.transform).toBe('translate3d(152px, 62px, 0) scale(1.05)');
    expect(screen.getByTestId('planning-gantt-drag-ghost').style.maxWidth).toBe('');
    hit = [screen.getByTestId('planning-gantt-bar-c')];
    fireEvent.pointerMove(source, { clientX: 122, clientY: 32 });
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(renders).toEqual([]);
    expect(screen.getAllByTestId('planning-gantt-insertion')).toHaveLength(1);
    expect(screen.getByTestId('planning-forward-lane-307')).toContainElement(screen.getByTestId('planning-gantt-insertion'));
    renders.length = 0;
    fireEvent.pointerCancel(source);
    expect(renders).toEqual(['305']);
    expect(source.style.opacity).toBe('');
    expect(screen.queryByTestId('planning-gantt-insertion')).not.toBeInTheDocument();
    fireEvent.pointerDown(source, { button: 0, clientX: 100, clientY: 10 });
    fireEvent.pointerMove(source, { clientX: 120, clientY: 30 });
    fireEvent.pointerMove(source, { clientX: 128, clientY: 40 });
    hit = [screen.getByTestId('planning-gantt-bar-b')];
    hitTest.mockClear();
    fireEvent.pointerUp(source, { clientX: 132, clientY: 43 });
    expect(hitTest).toHaveBeenCalledExactlyOnceWith(132, 43);
    expect(onResourceMove).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'a' }), '306',
      expect.objectContaining({ itemId: 'b' }), expect.any(String), undefined, expect.anything());
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(hitTest).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('planning-gantt-insertion')).not.toBeInTheDocument();
  } finally {
    vi.unstubAllGlobals();
    if (originalHitTest) Object.defineProperty(document, 'elementsFromPoint', originalHitTest);
    else Reflect.deleteProperty(document, 'elementsFromPoint');
  }
});


it('uses only queries for folded rendering, scrolling, selection and drag, keeping visible rows mounted', () => {
  const items = Array.from({ length: 96 }, (_, i) => ({ ...item(String(i), '305'), alternateRank: i, requiredMinutes: 90 }));
  const plain = buildPlanningBoardGanttLayout({ items, resources: ['305'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 1, mode: 'forward' });
  const reads = ganttReads.planningBoardGanttReads(plain)!;
  const access = vi.fn();
  const layout = { ...plain, groups: plain.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
    ...row, get bars() { access(); return row.bars; }
  })) })) };
  const mock = vi.spyOn(ganttReads, 'planningBoardGanttReads').mockReturnValue(reads);
  const query = vi.spyOn(reads, 'markedWindow');
  const hit = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  let notify!: (entries: { target: Element; isIntersecting: boolean }[]) => void;
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: typeof notify) { notify = callback; }
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1; });
  try {
    const props = { scale: 1, layout, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() },
      resourceNameMap: {}, onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false, resourceView: true,
      singleResourceCd: '305', focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: false };
    const draw = (selectedItemIds: Set<string>) => <PlanningBoardGanttView {...props} selectedItemIds={selectedItemIds} />;
    const view = render(draw(new Set()));
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-gantt-window-row]')];
    expect(rows.length).toBeGreaterThan(12);
    expect(rows[9]!.querySelector('[data-gantt-bar-item]')).toBeNull();
    expect(access).not.toHaveBeenCalled();
    const retained = rows[2]!.dataset.ganttWindowRow!;
    renders.length = 0;
    const viewport = screen.getByLabelText('ガントの日付と工程');
    viewport.scrollTop = 200;
    fireEvent.scroll(viewport);
    act(() => notify(rows.map((target, i) => ({ target, isIntersecting: i > 0 && i <= 7 }))));
    expect(renders).toContain(rows[7]!.dataset.ganttWindowRow);
    expect(renders).not.toContain(retained);
    expect(access).not.toHaveBeenCalled();
    expect(query.mock.calls.filter(([, , to]) => to === Infinity)).toHaveLength(1);
    query.mockClear();
    const source = rows[3]!.querySelector<HTMLElement>('[data-gantt-bar-item]')!;
    view.rerender(draw(new Set([source.dataset.ganttBarItem!])));
    expect(source).toHaveAttribute('aria-pressed', 'true');
    expect(renders).not.toContain(retained);
    expect(access).not.toHaveBeenCalled();
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [rows[5]!] });
    fireEvent.pointerDown(source, { button: 0, clientX: 100, clientY: 10 });
    fireEvent.pointerMove(source, { clientX: 125, clientY: 110 });
    expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
    fireEvent.pointerCancel(source);
    expect(access).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    if (hit) Object.defineProperty(document, 'elementsFromPoint', hit);
    else Reflect.deleteProperty(document, 'elementsFromPoint');
    mock.mockRestore();
    query.mockRestore();
    vi.unstubAllGlobals();
  }
});

function allMachines() {
  const items = Array.from({ length: 48 }, (_, i) => ({ ...item(String(i), i % 2 ? '306' : '305'), alternateRank: i, requiredMinutes: 90 }));
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  return { scale: 2, layout, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() },
    resourceNameMap: {}, onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false, resourceView: true,
    focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: false, selectedItemIds: new Set<string>() };
}

it('keeps the untouched lane across head shifts', () => {
  const { layout } = allMachines();
  const reads = ganttReads.planningBoardGanttReads(layout)!;
  const bars = ganttReads.laneBars(reads, '306');
  for (const delta of [-1, 0.25, 2]) {
    const preview = ganttReads.shiftGanttReads(reads, '305', delta, layout.today);
    expect(ganttReads.laneBars(preview, '306')).toBe(bars);
    expect(ganttReads.laneWindow(preview, '306')).toBe(ganttReads.laneWindow(reads, '306'));
  }
});

it('keeps link locations in row order and resolves every other machine bar on demand', () => {
  const { layout } = allMachines();
  const group = layout.groups[0]!, row = group.rows[0]!;
  const groups: typeof layout.groups = [[], [true, true], [false, false, false, false], [false, true, false, true]].map((pieces, i) => {
    const resource = 'M' + i;
    const bars = pieces.map((piece, j) => ({ ...row.bars[j]!, resource,
      item: { ...item(resource + j, resource), kind: piece ? 'piece' : 'row' } as GrindingPlanningBoardItem }));
    return { ...group, resource, key: resource, rows: [{ ...row, key: 'row' + i, bars }] };
  });
  const reads = ganttReads.planningBoardGanttReads({ ...layout, groups })!;
  const linkBars = [groups[3]!.rows[0]!.bars[2]!, groups[2]!.rows[0]!.bars[3]!, groups[2]!.rows[0]!.bars[1]!];
  const hook = renderHook(() => {
    const machines = useMachineRows(groups, reads)!;
    const options = { groups, foldedRows: new Map(), layoutStart: layout.start, dayWidth: 80, linkBars, pieceLinks: true, needAllLocations: false };
    return { old: usePlanningBoardBarLocations(options),
      next: usePlanningBoardBarLocations({ ...options, groups: machines.groups, machines, reads }) };
  });
  const { old, next } = hook.result.current;
  const representatives = new Set(groups.map(g => g.rows[0]!.bars[0]));
  expect([...next.barLocations]).toStrictEqual([...old.barLocations].filter(([, { first: { bar } }]) =>
    representatives.has(bar) || bar.item.kind === 'piece' || linkBars.includes(bar)));
  for (const id of [...old.barLocations.keys(), 'missing']) {
    expect(next.firstLocation(id)).toStrictEqual(old.firstLocation(id));
    expect(next.barRows.get(id)).toBe(old.barRows.get(id));
    expect(next.barRows.has(id)).toBe(old.barRows.has(id));
  }
  hook.unmount();
});

it('keeps the dated bars passed to unaffected machine rows', () => {
  const { layout, resourceNameMap } = allMachines();
  const rows = new Map([['26-1001', { fseiban: '26-1001', memo: null, outsourceMarks: [],
    surfaceSendOutDates: [{ date: '2026-11-05', note: null }] }]]);
  const hook = renderHook(board => usePlanningBoardSendOut(board, resourceNameMap, ganttReads.planningBoardGanttReads(board)), {
    initialProps: layout, wrapper: ({ children }) => <DScheduleMinutesContext.Provider value={{ dueSource: 'excel', rows }}>{children}</DScheduleMinutesContext.Provider>
  });
  const before = hook.result.current.stars;
  expect(before.get('306')?.length).toBeGreaterThan(0);
  const changed = structuredClone(layout);
  changed.groups.find(g => g.resource === '305')!.rows[0]!.bars[0]!.start! += 1;
  hook.rerender(changed);
  expect(hook.result.current.stars.get('306')).toBe(before.get('306'));
  expect(hook.result.current.stars.get('305')).not.toBe(before.get('305'));
  hook.unmount();
});

it('skips shelf item reads only while the shared layout stays identical', () => {
  const props = { ...allMachines(), category: 'grinding' as const, colorBySeiban: true };
  const query = (layout: typeof props.layout) => vi.spyOn(ganttReads.planningBoardGanttReads(layout)!, 'shelfItems');
  const original = query(props.layout);
  const view = render(<PlanningBoardGanttView {...props} />);
  expect(original).toHaveBeenCalled();
  original.mockClear();
  const copy = structuredClone(props.layout), same = query(copy);
  view.rerender(<PlanningBoardGanttView {...props} layout={copy} />);
  expect(original).not.toHaveBeenCalled();
  expect(same).not.toHaveBeenCalled();
  const changed = { ...copy, now: copy.now! + 1 / 1440 }, fresh = query(changed);
  view.rerender(<PlanningBoardGanttView {...props} layout={changed} />);
  expect(fresh).toHaveBeenCalled();
});

it('uses only queries across machine rows during horizontal scrolling, selection and drag', async () => {
  const props = allMachines();
  const reads = ganttReads.planningBoardGanttReads(props.layout)!;
  const access = vi.fn();
  const layout = { ...props.layout, groups: props.layout.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
    ...row, get bars() { access(); return row.bars; }
  })) })) };
  const mock = vi.spyOn(ganttReads, 'planningBoardGanttReads').mockReturnValue(reads);
  const query = vi.spyOn(reads, 'markedWindow');
  const hit = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1; });
  try {
    const view = render(<PlanningBoardGanttView {...props} layout={layout} />);
    expect(access).not.toHaveBeenCalled();
    const viewport = screen.getByLabelText('ガントの日付と工程');
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 650 });
    query.mockClear();
    viewport.scrollLeft = 2400;
    fireEvent.scroll(viewport);
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(query.mock.calls.some(([, from, to]) => from > layout.start && Number.isFinite(to))).toBe(true);
    expect(screen.queryByTestId('planning-gantt-bar-0')).toBeNull();
    expect(access).not.toHaveBeenCalled();
    view.rerender(<PlanningBoardGanttView {...props} layout={layout} selectedItemIds={new Set(['0'])} />);
    const source = screen.getByTestId('planning-gantt-bar-0');
    expect(source).toHaveAttribute('aria-pressed', 'true');
    expect(access).not.toHaveBeenCalled();
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [source] });
    fireEvent.pointerDown(source, { button: 0, clientX: 100, clientY: 10 });
    fireEvent.pointerMove(source, { clientX: 125, clientY: 110 });
    expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
    fireEvent.pointerCancel(source);
    expect(access).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    if (hit) Object.defineProperty(document, 'elementsFromPoint', hit);
    else Reflect.deleteProperty(document, 'elementsFromPoint');
    mock.mockRestore();
    query.mockRestore();
    vi.unstubAllGlobals();
  }
});

function countedHeadLayout() {
  const items = [{ ...item('head', '305'), mountedResourceCd: '305', countingStartedAt: '2026-11-05T08:30:00+09:00' },
    { ...item('next', '305'), alternateRank: 2 }, item('other', '306')];
  const resources = ['305', '306'];
  const plain = buildPlanningBoardGanttLayout({ items, resources, allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:30:00+09:00'), scale: 2, mode: 'forward' });
  const access = vi.fn();
  const layout = { ...plain, groups: plain.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
    ...row, get bars() { access(); return row.bars; }
  })) })) };
  const reads = ganttReads.planningBoardGanttReads(plain)!;
  const panes = new Map(plain.groups.map(group => [group.resource, ganttReads.planningBoardGanttReads({ ...plain, groups: [group] })!]));
  const mock = vi.spyOn(ganttReads, 'planningBoardGanttReads').mockImplementation(board =>
    board.groups.length === 1 ? panes.get(board.groups[0]!.resource) : reads);
  return { layout, access, mock, reads, resources };
}

it.each([undefined, '305'])('uses queries during head preview, insertion and entered selection (machine=%s)', singleResourceCd => {
  const { layout, access, mock, reads, resources } = countedHeadLayout();
  const entry = { only: true, change: vi.fn(), commit: vi.fn() };
  const query = vi.spyOn(reads, 'markedWindow');
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1; });
  try {
    const props = { ...allMachines(), layout, singleResourceCd, category: 'cutting' as const,
      mount: { disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead: vi.fn() } };
    const view = render(<PlanningBoardGanttView {...props} />);
    const head = () => screen.getByTestId('planning-gantt-bar-head');
    const left = () => parseFloat(head().style.left);
    const before = left();
    fireEvent.pointerDown(head(), { clientX: 100, button: 2, buttons: 2 });
    renders.length = 0;
    fireEvent.pointerMove(head(), { clientX: 110, buttons: 2 });
    expect(left()).toBeGreaterThan(before);
    expect(renders.length).toBeGreaterThan(0);
    expect(renders.every(key => key === '305' || key.startsWith('305:single:'))).toBe(true);
    expect(access).not.toHaveBeenCalled();
    fireEvent.pointerCancel(head());
    expect(left()).toBe(before);
    view.rerender(<PlanningBoardGanttView {...props} testBarInsertionMarkers={{ resources, choose: vi.fn() }} />);
    expect(screen.getAllByLabelText('ここに差し込む').length).toBeGreaterThan(0);
    expect(access).not.toHaveBeenCalled();
    const hook = renderHook(() => usePlanningBoardEnteredGantt({ enteredOrder: entry }, [], null, vi.fn(), reads,
      singleResourceCd ? [singleResourceCd] : resources));
    query.mockClear();
    act(() => hook.result.current.toggle('next'));
    expect(query).not.toHaveBeenCalled();
    view.rerender(<PlanningBoardGanttView {...props} selectedItemIds={hook.result.current.highlightedIds} />);
    expect(screen.getByTestId('planning-gantt-bar-next')).toHaveAttribute('aria-pressed', 'true');
    expect(access).not.toHaveBeenCalled();
    hook.unmount();
    view.unmount();
  } finally {
    mock.mockRestore();
    query.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('selects entered bars through the two-machine display without reading layout rows including the shelf', () => {
  const { layout, access, mock, resources } = countedHeadLayout();
  localStorage.clear();
  try {
    const view = render(<PlanningBoardGanttDisplay {...allMachines()} layout={layout} singleResourceCd="305+306"
      resourceLanes={resources} enteredOrder={{ only: true, change: vi.fn(), commit: vi.fn() }} />);
    expect(screen.getByTestId('planning-shelf-tile-next')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('planning-gantt-bar-next'));
    expect(screen.getByTestId('planning-gantt-bar-next')).toHaveAttribute('aria-pressed', 'true');
    expect(access).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    mock.mockRestore();
  }
});

it.each([false, true])('reads only mounted shelf columns across ticks, moves and lateness (pair=%s)', pair => {
  localStorage.clear();
  const resources = ['305', '306'];
  const items = Array.from({ length: 10 }, (_, i) => ({ ...item(String(i), i ? '306' : '305'),
    fseiban: 'S' + i, alternateRank: i, arrived: true }));
  const props = { ...allMachines(), resourceLanes: resources, singleResourceCd: pair ? '305+306' : null,
    minutes: { resourceMinutesItems: items }, category: 'grinding' as const, colorBySeiban: true,
    enteredOrder: pair ? { only: false, change: vi.fn(), commit: vi.fn() } : undefined };
  const initial = buildPlanningBoardGanttLayout({ items, resources, allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const access = vi.fn();
  const groups = initial.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
    ...row, get bars() { access(); return row.bars; }
  })) }));
  const original = ganttReads.planningBoardGanttReads;
  const mock = vi.spyOn(ganttReads, 'planningBoardGanttReads');
  const asked = vi.fn();
  const draw = (tick: number) => {
    const now = initial.now! + tick / 1440;
    const plain = { ...initial, now, groups: initial.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
      ...row, bars: row.bars.map(bar => {
        const shift = tick >= 2 && bar.item.itemId === '9' ? 1 / 1440 : 0;
        return { ...bar, start: bar.start! + shift, end: bar.end! + shift,
          tone: tick >= 3 && bar.item.itemId === '0' ? 'late' as const : bar.tone };
      })
    })) })) };
    const reads = original(plain)!;
    const panes = new Map(plain.groups.map(group => [group.resource, original({ ...plain, groups: [group] })!]));
    const query = reads.seiban;
    reads.seiban = key => { asked(key); return query(key); };
    mock.mockImplementation(board => board.groups.length === 1 ? panes.get(board.groups[0]!.resource) : reads);
    return <PlanningBoardGanttDisplay {...props} layout={{ ...initial, groups: groups.slice(), now }} />;
  };
  try {
    const view = render(draw(0));
    expect(screen.getByTestId('planning-shelf-tile-0')).toBeVisible();
    shelfRenders.length = shelfColumnRenders.length = 0;
    asked.mockClear();
    view.rerender(draw(1));
    expect(asked).toHaveBeenCalledWith('S0');
    expect(asked).not.toHaveBeenCalledWith('S9');
    expect(shelfRenders).toEqual([]);
    expect(shelfColumnRenders).toEqual([]);
    view.rerender(draw(2));
    expect(shelfColumnRenders).toEqual([]);
    view.rerender(draw(3));
    expect(shelfRenders).toEqual([]);
    expect(shelfColumnRenders).toEqual(['S0']);
    expect(screen.getByTestId('planning-shelf-tile-0')).toHaveStyle({ background: '#fb7185' });
    fireEvent.click(screen.getByLabelText('製番の棚を畳む'));
    asked.mockClear();
    view.rerender(draw(4));
    expect(asked).not.toHaveBeenCalled();
    expect(access).not.toHaveBeenCalled();
  } finally { mock.mockRestore(); }
});

it('keeps unchanged machine rows memoized across versions', () => {
  const props = allMachines();
  const { layout } = props;
  const next = (change: (id: string) => object) => ({ ...layout, groups: layout.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
    ...row, bars: row.bars.map(bar => ({ ...bar, item: { ...bar.item, ...change(bar.item.itemId) } })) })) })) }) as typeof layout;
  const view = render(<PlanningBoardGanttView {...props} />);
  renders.length = 0;
  view.rerender(<PlanningBoardGanttView {...props} layout={next(() => ({ itemRevision: 'new' }))} />);
  expect(renders).toEqual([]);
  view.rerender(<PlanningBoardGanttView {...props} layout={next(id => id === '47' ? { fhinmei: 'renamed' } : {})} />);
  expect(renders).toEqual(['306']);
});

it('keeps unchanged folded rows memoized across versions, including rows outside the viewport', () => {
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  try {
    const items = Array.from({ length: 96 }, (_, i) => ({ ...item(String(i), '305'), alternateRank: i, requiredMinutes: 90 }));
    const layout = buildPlanningBoardGanttLayout({ items, resources: ['305'], allocation: 'alternate', view: 'resource',
      dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 1, mode: 'forward' });
    const props = { scale: 1, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() },
      resourceNameMap: {}, onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false, resourceView: true,
      singleResourceCd: '305', focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: false, selectedItemIds: new Set<string>() };
    const next = (change: (id: string) => object) => ({ ...layout, groups: layout.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
      ...row, bars: row.bars.map(bar => ({ ...bar, item: { ...bar.item, ...change(bar.item.itemId) } })) })) })) }) as typeof layout;
    const { container, rerender } = render(<PlanningBoardGanttView {...props} layout={layout} />);
    const rows = [...container.querySelectorAll<HTMLElement>('[data-gantt-window-row]')];
    expect(rows.length).toBeGreaterThan(12);
    expect(rows.at(-1)!.querySelector('[data-gantt-bar-item]')).toBeNull();
    renders.length = 0;
    rerender(<PlanningBoardGanttView {...props} layout={next(() => ({ itemRevision: 'new' }))} />);
    expect(renders).toEqual([]);
    rerender(<PlanningBoardGanttView {...props} layout={next(id => id === '95' ? { fhinmei: 'renamed' } : {})} />);
    expect(renders.length).toBeGreaterThan(0);
    expect(renders.length).toBeLessThanOrEqual(2);
    expect(renders).not.toContain(rows[0]!.dataset.ganttWindowRow);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps folded rows without the selected item memoized, including equal refreshes', () => {
  const items = [item('first', '305'), { ...item('later', '305'), requiredMinutes: 6000 }];
  const props = { scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: true, singleResourceCd: '305' };
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const draw = (selectedItemIds: ReadonlySet<string>, currentLayout = layout) => <PlanningBoardGanttView {...props} layout={currentLayout} selectedItemIds={selectedItemIds} />;
  const { rerender } = render(draw(new Set()));
  renders.length = 0;
  rerender(draw(new Set(['first'])));
  expect(renders).toHaveLength(1);
  expect(screen.getByTestId('planning-gantt-bar-first')).toHaveAttribute('aria-pressed', 'true');
  expect(renders[0]).toContain(':single:');
  renders.length = 0;
  rerender(draw(new Set(['first', 'elsewhere'])));
  expect(renders).toEqual([]);
  rerender(draw(new Set(['first']), { ...layout, groups: layout.groups.map(group => ({ ...group, rows: group.rows.map(row => ({ ...row, bars: row.bars.map(bar => ({ ...bar, item: { ...bar.item, itemRevision: 'new' } })) })) })) }));
  expect(renders).toEqual([]);
  rerender(draw(new Set()));
  expect(renders).toHaveLength(1);
  const firstRow = renders[0]!;
  renders.length = 0;
  // A refresh changes a continuation window without changing the first window.
  const refreshed = { ...layout, groups: layout.groups.map(group => ({ ...group, rows: group.rows.map(row => ({
    ...row, bars: row.bars.map(bar => bar.item.itemId === 'later' && bar.segments ? {
      ...bar, segments: bar.segments.map((segment) => segment.start < layout.now! + 2 ? segment : { ...segment, start: segment.start + 1 / 1440 })
    } : bar)
  })) })) };
  rerender(draw(new Set(), refreshed));
  expect(renders.length).toBeGreaterThan(0);
  expect(renders).not.toContain(firstRow);
});


it.each([false, true])('only rerenders rows containing the legend seiban (folded=%s)', folded => {
  const items = [item('a', '305'), { ...item('b', '306'), fseiban: '26-1002' }];
  const props = { scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    resourceView: true, onFocusedSeibanChange: vi.fn(), colorBySeiban: true, selectedItemIds: new Set<string>(),
    singleResourceCd: folded ? '305' : null };
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const draw = (focusedSeiban: string | null) => <PlanningBoardGanttView {...props} layout={layout} focusedSeiban={focusedSeiban} />;
  const { rerender } = render(draw(null));
  renders.length = 0;
  rerender(draw('26-1001'));
  expect(renders).toHaveLength(1);
  expect(renders[0]).toContain('305');
  expect(screen.getByTestId('planning-gantt-bar-a')).toHaveClass('ring-[3px]', 'ring-white');
  expect(screen.getByTestId('planning-board-gantt')).toHaveAttribute('data-seiban-focus');
  if (!folded) expect(screen.getByTestId('planning-gantt-bar-b')).toHaveAttribute('data-seiban-unfocused', 'bar');
  renders.length = 0;
  rerender(draw('outside-this-board'));
  expect(renders).toHaveLength(1);
  expect(renders[0]).toContain('305');
  renders.length = 0;
  rerender(draw(null));
  expect(renders).toEqual([]);
  expect(screen.getByTestId('planning-board-gantt')).not.toHaveAttribute('data-seiban-focus');
});


it('keeps the partner pane and unrelated date rows memoized on selection and equal refresh', () => {
  const items = [item('a', '305'), { ...item('b', '306'), fseiban: '26-1002' }];
  const props = { scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: true,
    singleResourceCd: '305+306', resourceLanes: ['305', '306'], unitSplitEnabledByResource: { '305': true, '306': true } };
  const build = (items: GrindingPlanningBoardItem[]) => buildPlanningBoardGanttLayout({ items, resources: ['305', '306'],
    allocation: 'alternate', view: 'resource', dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05',
    now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const layout = build(items);
  const draw = (selectedItemIds: ReadonlySet<string>, currentLayout = layout, focusedSeiban: string | null = null) => <PlanningBoardGanttDisplay {...props} layout={currentLayout} selectedItemIds={selectedItemIds} focusedSeiban={focusedSeiban} />;
  const { rerender } = render(draw(new Set()));
  renders.length = 0;
  rerender(draw(new Set(['a'])));
  expect(renders).toHaveLength(1);
  expect(renders[0]).toContain('305:single:');
  renders.length = 0;
  const acknowledged = build(items.map(item => ({ ...item, itemRevision: 'r2', version: 2 })));
  rerender(draw(new Set(['a']), acknowledged));
  expect(renders).toEqual([]);
  rerender(draw(new Set(['a']), acknowledged, '26-1001'));
  expect(renders).toHaveLength(1);
  expect(renders[0]).toContain('305:single:');
  renders.length = 0;
  rerender(draw(new Set(['a']), acknowledged));
  expect(renders).toHaveLength(1);
  expect(renders[0]).toContain('305:single:');
});

it('publishes drop changes to the affected insertion rows and replacement bars', async () => {
  const layout = buildPlanningBoardGanttLayout({ items: [item('a', '305'), item('b', '306')], resources: ['305', '306'],
    allocation: 'alternate', view: 'resource', dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', scale: 2, mode: 'forward' });
  const bar = layout.groups[0]!.rows[0]!.bars[0]!;
  const target = layout.groups[1]!.rows[0]!.bars[0]!;
  let renderCount = 0;
  const hook = renderHook(() => { renderCount++; return usePlanningBoardDragPreview(); });
  const { setPreview, store } = hook.result.current;
  const dropChanged = vi.fn();
  const originChanged = vi.fn();
  const insertionChanged = vi.fn();
  const otherRowChanged = vi.fn();
  const replacementChanged = vi.fn();
  const otherBarChanged = vi.fn();
  store.subscribe(dropChanged);
  store.subscribeOrigin(originChanged);
  store.subscribeTarget({ resource: '306', rowKey: 'destination' }, insertionChanged);
  store.subscribeTarget({ resource: '306', rowKey: 'other' }, otherRowChanged);
  store.subscribeTarget({ itemId: 'b' }, replacementChanged);
  store.subscribeTarget({ itemId: 'a' }, otherBarChanged);
  const preview = { bar, x: 100, y: 100, allowed: new Set(['305', '306']),
    drop: { resource: '306', rowKey: 'destination', bar: target, placement: 'before' as const, left: 10 } };
  act(() => setPreview(preview));
  // Starting a drag also suppresses any shelf selection fallback.
  for (const listener of [dropChanged, originChanged, insertionChanged, otherRowChanged, replacementChanged, otherBarChanged]) listener.mockClear();
  const started = renderCount;
  for (let i = 0; i < 20; i++) act(() => setPreview({ ...preview, x: i, y: i }));
  expect(dropChanged).not.toHaveBeenCalled();
  expect(insertionChanged).not.toHaveBeenCalled();
  expect(renderCount).toBe(started);
  for (let i = 0; i < 20; i++) act(() => setPreview({ ...preview, drop: { ...preview.drop, left: 20 + i } }));
  expect(renderCount).toBe(started);
  await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
  // A changed drop target reaches rows through the store; the host never re-renders for it.
  expect(renderCount).toBe(started);
  expect(store.get()?.drop?.left).toBe(39);
  expect(dropChanged).toHaveBeenCalledTimes(20);
  expect(insertionChanged).toHaveBeenCalledTimes(20);
  expect(replacementChanged).not.toHaveBeenCalled();
  act(() => setPreview({ ...preview, drop: { ...preview.drop, replace: true } }));
  expect(replacementChanged).toHaveBeenCalledTimes(1);
  expect(insertionChanged).toHaveBeenCalledTimes(21);
  act(() => setPreview({ ...preview, drop: { ...preview.drop, rowKey: 'other' } }));
  expect(replacementChanged).toHaveBeenCalledTimes(2);
  expect(insertionChanged).toHaveBeenCalledTimes(21);
  expect(otherRowChanged).toHaveBeenCalledTimes(1);
  expect(otherBarChanged).not.toHaveBeenCalled();
  expect(originChanged).not.toHaveBeenCalled();
  act(() => setPreview(null));
  expect(store.origin()).toBeNull();
  expect(originChanged).toHaveBeenCalledTimes(1);
});


it.each([false, true])('updates only the affected Gantt row for shelf selection and clear (pair=%s)', pair => {
  localStorage.clear();
  const items = [item('a', '305'), item('b', '306')];
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const toggle = vi.fn();
  const capacity = { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() };
  render(<PlanningBoardGanttDisplay layout={layout} minutes={{ resourceMinutesItems: items }} scale={2} capacity={capacity} resourceNameMap={{}}
    onToggleItem={toggle} onDueDrop={vi.fn()}
    disabled={false} dragDisabled={false} selectedItemIds={new Set()} resourceView focusedSeiban={null} onFocusedSeibanChange={vi.fn()}
    colorBySeiban singleResourceCd={pair ? '305+306' : '305'} resourceLanes={['305', '306']} unitSplitEnabledByResource={{ '305': true, '306': true }} />);
  renders.length = 0;
  const row = screen.getByTestId('planning-gantt-bar-a').closest<HTMLElement>('[data-gantt-window-row]')!;
  fireEvent.click(screen.getByTestId('planning-shelf-tile-a'));
  expect(renders).toEqual([row.dataset.ganttWindowRow]);
  expect(screen.getByText('1件')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '残り', exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'すべて', exact: true }));
  expect(renders).toEqual([row.dataset.ganttWindowRow]);
  fireEvent.click(screen.getByRole('button', { name: '選択を外す' }));
  expect(renders).toEqual([row.dataset.ganttWindowRow, row.dataset.ganttWindowRow]);
  expect(toggle).not.toHaveBeenCalled();
});

it.each([false, true])('does not render the shelf when drag previews change (pair=%s)', async pair => {
  localStorage.clear();
  class TestPointerEvent extends MouseEvent { readonly pointerId = 1; }
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  const original = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
  let hit: Element[] = [];
  Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => hit });
  try {
    const items = [item('a', '305'), item('b', '306')];
    const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
      dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
    const capacity = { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() };
    render(<PlanningBoardGanttDisplay layout={layout} minutes={{ resourceMinutesItems: items }} scale={2} capacity={capacity} resourceNameMap={{}}
      onToggleItem={vi.fn()} onDueDrop={vi.fn()}
      disabled={false} dragDisabled={false} selectedItemIds={new Set()} resourceView focusedSeiban={null} onFocusedSeibanChange={vi.fn()}
      colorBySeiban resourceMove={{ canMoveResource: () => true }} singleResourceCd={pair ? '305+306' : '305'} resourceLanes={['305', '306']}
      unitSplitEnabledByResource={{ '305': true, '306': true }} />);
    const source = screen.getByTestId('planning-gantt-bar-a');
    hit = [pair ? screen.getByTestId('planning-gantt-bar-b') : source];
    shelfRenders.length = 0;
    shelfColumnRenders.length = 0;
    shelfBuilds.mockClear();
    fireEvent.pointerDown(source, { button: 0, clientX: 100, clientY: 10 });
    fireEvent.pointerMove(source, { clientX: 120, clientY: 30 });
    expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
    expect(shelfRenders).toEqual([]);
    expect(shelfColumnRenders).toEqual([]);
    expect(shelfBuilds).not.toHaveBeenCalled();
    hit = [source];
    for (let i = 0; i < 20; i++) fireEvent.pointerMove(source, { clientX: 121 + i, clientY: 31 + i });
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(shelfRenders).toEqual([]);
    expect(shelfColumnRenders).toEqual([]);
    expect(shelfBuilds).not.toHaveBeenCalled();
    fireEvent.pointerCancel(source);
    expect(shelfRenders).toEqual([]);
    expect(shelfColumnRenders).toEqual([]);
    expect(shelfBuilds).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(document, 'elementsFromPoint', original); else Reflect.deleteProperty(document, 'elementsFromPoint');
    vi.unstubAllGlobals();
  }
});

it.each([false, true])('rerenders only the affected shelf columns for Gantt bar selection (pair=%s)', pair => {
  localStorage.clear();
  const items = [item('a', '305'), { ...item('b', '306'), fseiban: '26-1002' }, { ...item('c', '305'), fseiban: '26-1003' }, { ...item('d', '305'), fseiban: '26-1002' }];
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const props = { layout, minutes: { resourceMinutesItems: items }, scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(),
    disabled: false, dragDisabled: false, resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(), colorBySeiban: true,
    singleResourceCd: pair ? '305+306' : '305', resourceLanes: ['305', '306'], unitSplitEnabledByResource: { '305': true, '306': true } };
  const draw = (ids: string[]) => <PlanningBoardGanttDisplay {...props} selectedItemIds={new Set(ids)} />;
  const { rerender } = render(draw([]));
  shelfColumnRenders.length = 0;
  shelfBuilds.mockClear();
  rerender(draw(['a']));
  expect(shelfColumnRenders).toEqual(['26-1001']);
  expect(screen.getByTestId('planning-shelf-tile-a')).toHaveAttribute('data-highlighted');
  expect(shelfBuilds).not.toHaveBeenCalled();
  shelfColumnRenders.length = 0;
  rerender(draw(['a', 'b']));
  expect(shelfColumnRenders).toEqual(['26-1001', '26-1002']);
  expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('data-highlighted');
  expect(screen.getByTestId('planning-shelf-tile-a')).not.toHaveAttribute('data-highlighted');
  shelfColumnRenders.length = 0;
  rerender(draw(['a', 'b', 'outside']));
  expect(shelfColumnRenders).toEqual(['26-1002']);
  shelfColumnRenders.length = 0;
  rerender(draw(['a', 'b', 'another-outside']));
  expect(shelfColumnRenders).toEqual([]);
  expect(shelfBuilds).not.toHaveBeenCalled();
});

it('builds one shelf projection per machine mode, without building unused pane shelves', () => {
  localStorage.clear();
  const items = [item('a', '305'), item('b', '306')];
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode: 'forward' });
  const props = { layout, minutes: { resourceMinutesItems: items }, scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(),
    disabled: false, dragDisabled: false, resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(),
    resourceLanes: ['305', '306'], unitSplitEnabledByResource: { '305': true, '306': true }, selectedItemIds: new Set<string>() };
  const draw = (singleResourceCd: string, colorBySeiban: boolean | undefined = true) => <PlanningBoardGanttDisplay {...props}
    singleResourceCd={singleResourceCd} colorBySeiban={colorBySeiban} />;
  shelfBuilds.mockClear();
  const { rerender } = render(draw('305'));
  expect(shelfBuilds.mock.calls).toEqual([[['305']]]);
  shelfBuilds.mockClear();
  rerender(draw('305+306'));
  expect(shelfBuilds.mock.calls).toEqual([[['305', '306']]]);
  shelfBuilds.mockClear();
  rerender(draw('305'));
  expect(shelfBuilds.mock.calls).toEqual([[['305']]]);
  shelfBuilds.mockClear();
  rerender(<PlanningBoardGanttDisplay {...props} singleResourceCd="305+306" />);
  expect(shelfBuilds).not.toHaveBeenCalled();
});

it.each(['forward', 'backward'] as const)('updates only due marks without rendering %s rows or bars', mode => {
  const items = [item('a', '305'), { ...item('b', '306'), fseiban: '26-1002' }];
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', now: new Date('2026-11-05T08:00:00+09:00'), scale: 2, mode });
  const props = { layout, scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() },
    resourceNameMap: {}, selectedItemIds: new Set<string>(), onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false,
    dragDisabled: false, resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn() };
  const draw = (pendingDue: Set<string>, refreshRequired = false) => <PlanningBoardWaiting pendingDue={pendingDue} refreshRequired={refreshRequired} switching={false} readError={false} nowMs={0}>
    <PlanningBoardGanttView {...props} />
  </PlanningBoardWaiting>;
  const { rerender } = render(draw(new Set()));
  const rows = mode === 'forward' ? renders : backwardRenders;
  rows.length = barRenders.length = 0;
  const bar = screen.getByTestId('planning-gantt-bar-a');
  const other = screen.getByTestId('planning-gantt-bar-b');
  rerender(draw(new Set(['26-1001'])));
  expect(bar.querySelector('.animate-spin')).toHaveAttribute('aria-hidden', 'true');
  expect(other.querySelector('.animate-spin')).toBeNull();
  expect(bar).toBeEnabled();
  expect(bar).not.toHaveAttribute('data-drag-disabled', 'true');
  rerender(draw(new Set()));
  expect(bar.querySelector('.animate-spin')).toBeNull();
  expect(rows).toEqual([]);
  expect(barRenders).toEqual([]);
  rerender(draw(new Set(), true));
  for (const resource of ['305', '306']) {
    const machine = screen.getByRole('button', { name: `資源CD ${resource}の行を並べ替え` });
    expect(machine.querySelectorAll('.animate-spin')).toHaveLength(1);
  }
});

it('fixes backward row render counts for unrelated props and selection in another row', () => {
  const items = [item('a', '305'), { ...item('b', '306'), fseiban: '26-1002' }];
  const layout = buildPlanningBoardGanttLayout({ items, resources: ['305', '306'], allocation: 'alternate', view: 'resource',
    dailyHoursByResource: {}, seibanOrder: [], today: '2026-11-05', scale: 2, mode: 'backward' });
  const props = { layout, scale: 2, capacity: { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    resourceView: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn() };
  const empty = new Set<string>();
  const selected = new Set(['a']);
  const rowKeys = layout.groups.flatMap(group => group.rows.map(row => row.key));
  const pendingCapacity = { ...props.capacity, capacityPending: true };
  const draw = (ids: ReadonlySet<string>, capacityPending = false) => <PlanningBoardGanttView {...props} selectedItemIds={ids} capacity={capacityPending ? pendingCapacity : props.capacity} />;
  backwardRenders.length = 0;
  const { rerender } = render(draw(empty));
  expect(backwardRenders).toEqual(expect.arrayContaining(rowKeys));
  backwardRenders.length = 0;
  rerender(draw(empty, true));
  expect(backwardRenders).toEqual([]);
  rerender(draw(selected, true));
  // 今の回数を固定：別の行を含め両行が1回ずつ再描画される。
  expect(backwardRenders).toEqual(rowKeys);
  expect(screen.getByTestId('planning-gantt-bar-a')).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByTestId('planning-gantt-bar-b')).toHaveAttribute('aria-pressed', 'false');
  backwardRenders.length = 0;
  rerender(draw(new Set(['a', 'outside-this-board']), true));
  expect(backwardRenders).toEqual(rowKeys);
});
