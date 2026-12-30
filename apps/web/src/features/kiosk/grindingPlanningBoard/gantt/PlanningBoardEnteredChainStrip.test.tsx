import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import { PlanningBoardNonconformitiesContext } from '../planningBoardNonconformities';

import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { usePlanningBoardGantt } from './usePlanningBoardGantt';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.mock('../../../../api/hooks/production-schedule/grinding-planning-board-test-bar-parts', () => ({ usePlanningBoardTestBarPartCandidates: () => ({ data: { parts: [] } }) }));
vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));

const fixture = productionFixture(1, 3);
const initial: GrindingPlanningBoardItem[] = [0, 1, 2].map(index => ({ ...fixture.items[0]!, itemId: `item-${index}`, kind: 'piece' as const,
  fseiban: 'BA1S1000', fhincd: index === 2 ? 'OTHER' : 'PART', processOrder: String((index + 1) * 100),
  originalResourceCd: '021', effectiveResourceCd: '021', resourceOrder: index + 1, alternateRank: index + 1,
  requiredMinutes: 60, specialDue: null, orderPinned: false, entered: true, isCompleted: false }));
const testBar = { ...initial[0]!, itemId: 'test-1', kind: 'test' as const, resourceCd: '021' };
let update: (change: (items: GrindingPlanningBoardItem[]) => GrindingPlanningBoardItem[]) => void;

let setPin: (on: boolean) => void;
let setTest: (on: boolean) => void;
let lanes = ['021', '022'];
let marks: ReadonlyMap<string, readonly never[]> = new Map();

function Board() {
  const [items, setItems] = useState(initial);
  const [pin, setPinState] = useState(false);
  const [test, setTestState] = useState(false);
  update = setItems;
  setPin = setPinState;
  setTest = setTestState;
  const gantt = usePlanningBoardGantt({ ...fixture.options, items, resources: lanes, category: 'cutting',
    enabled: true, preferenceScope: 'entered-chain', enteredOrderSupported: true });
  return <PlanningBoardNonconformitiesContext.Provider value={marks}><PlanningBoardGanttDisplay category="cutting" layout={gantt.layout} resourceLanes={lanes}
    singleResourceCd={gantt.singleResourceCd} scale={14} resourceView resourceNameMap={{}} disabled={false} dragDisabled={false}
    capacity={{ dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn() }}
    selectedItemIds={new Set()} onToggleItem={vi.fn()} onDueDrop={vi.fn()} focusedSeiban={null} onFocusedSeibanChange={vi.fn()}
    enteredOrder={gantt.enteredView && { ...gantt.enteredView, commit: vi.fn() }} minutes={{ resourceMinutesItems: items }} pinMode={pin}
    testBarControls={{ bars: [], selectedBar: test ? testBar : null, selectedId: test ? testBar.itemId : null, select: vi.fn(), disabled: false, nextSequence: 1 } as never} /></PlanningBoardNonconformitiesContext.Provider>;
}
const bar = (id: number) => screen.getAllByTestId(`planning-gantt-bar-item-${id}`)[0]!;
const strip = () => screen.queryByTestId('planning-gantt-chain-strip');

beforeEach(() => {
  localStorage.setItem('kiosk.planning-board.single-resource:entered-chain', JSON.stringify({ schemaVersion: 1, resourceCd: '021+022' }));
  localStorage.setItem('kiosk-planning-board-entered-view', JSON.stringify({ schemaVersion: 1, only: true }));
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
});
afterEach(() => { localStorage.clear(); marks = new Map(); lanes = ['021', '022']; });

it('shows the strip only while exactly one bar is selected', () => {
  expect(strip()).not.toBeInTheDocument();
  fireEvent.click(bar(0));
  expect(strip()).toHaveTextContent('100');
  expect(strip()?.querySelector('[aria-current="step"]')).toHaveAccessibleName(/工順100/);
  expect(strip()).toHaveTextContent('200');
  expect(strip()).not.toHaveTextContent('300');
  fireEvent.click(bar(2));
  expect(strip()).not.toBeInTheDocument();
  fireEvent.click(bar(0));
  expect(strip()).toHaveTextContent('300');
  fireEvent.click(screen.getByRole('button', { name: '選択を外す' }));
  expect(strip()).not.toBeInTheDocument();
});

it('closes only the strip and keeps it closed when the layout updates', () => {
  fireEvent.click(bar(0));
  fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
  act(() => update(items => items.map(item => ({ ...item, requiredMinutes: 90 }))));
  expect(strip()).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '選択を外す' })).toBeInTheDocument();
  fireEvent.click(bar(0));
  expect(screen.queryByRole('button', { name: '選択を外す' })).not.toBeInTheDocument();
  fireEvent.click(bar(0));
  expect(strip()).toBeInTheDocument();
});

it.each<[string, (items: GrindingPlanningBoardItem[]) => GrindingPlanningBoardItem[], boolean]>([
  ['completed', items => items.map(item => item.itemId === 'item-0' ? { ...item, isCompleted: true } : item), true],
  ['split into new bars', items => items.map(item => item.itemId === 'item-0' ? { ...item, itemId: 'item-9' } : item), true],
  ['returned to the shelf', items => items.map(item => item.itemId === 'item-0' ? { ...item, entered: false, alternateRank: null } : item), false]
])('handles the selected bar being %s', async (_, change, shown) => {
  fireEvent.click(bar(0));
  act(() => update(change));
  await screen.findAllByTestId('planning-gantt-bar-item-1');
  expect(Boolean(strip())).toBe(shown);
});

it('follows the selected bar to the other machine', async () => {
  fireEvent.click(bar(2));
  act(() => update(items => items.map(item => item.itemId === 'item-2' ? { ...item, effectiveResourceCd: '022' } : item)));
  await screen.findAllByTestId('planning-gantt-bar-item-2');
  expect(strip()).toHaveTextContent('300');
});

it('keeps a closed strip closed when the selected bar moves to the other machine', async () => {
  fireEvent.click(bar(2));
  fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
  act(() => update(items => items.map(item => item.itemId === 'item-2' ? { ...item, effectiveResourceCd: '022' } : item)));
  await screen.findAllByTestId('planning-gantt-bar-item-2');
  expect(strip()).not.toBeInTheDocument();
});

it.each([['pin mode', () => setPin], ['a test bar selection', () => setTest]] as const)('reopens for the selected bar after %s ends', (_, setter) => {
  fireEvent.click(bar(0));
  act(() => setter()(true));
  act(() => setter()(false));
  expect(strip()).toHaveTextContent('100');
});

it.each([['pin mode', () => setPin], ['a test bar selection', () => setTest]] as const)('keeps a closed strip closed after %s ends', (_, setter) => {
  fireEvent.click(bar(0));
  fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
  act(() => setter()(true));
  act(() => setter()(false));
  expect(strip()).not.toBeInTheDocument();
});

const nonconformity = { id: 'nc-1', discoveredOn: '2026-09-02', originDepartmentName: '三島工場製造部機械課', remarks: null, nonconformityContent: '寸法不良', dispositionContent: null, correctiveContent1: null, correctiveContent2: null, partName: null, machineName: null };

it('marks only the first open bar of a matching part and opens the content from the strip', () => {
  cleanup();
  marks = new Map([['PART', [nonconformity]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  const marked = () => screen.queryAllByTestId(/^planning-gantt-nonconformity-item-/).map(mark => mark.dataset.nonconformityMark);
  expect(marked()).toEqual(['item-0']);
  act(() => update(items => items.map(item => item.itemId === 'item-0' ? { ...item, isCompleted: true } : item)));
  expect(marked()).toEqual(['item-1']);
  act(() => update(items => items.map(item => item.itemId === 'item-0' ? { ...item, isCompleted: false } : item)));
  fireEvent.click(bar(1));
  fireEvent.click(screen.getByRole('button', { name: '不適合情報（1件）' }));
  expect(screen.getByRole('region', { name: '不適合情報' })).toHaveTextContent('寸法不良');
});

it('marks the bars while all the machines are shown from today', () => {
  cleanup();
  localStorage.removeItem('kiosk.planning-board.single-resource:entered-chain');
  marks = new Map([['PART', [nonconformity]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  expect(screen.getAllByTestId('planning-gantt-nonconformity-item-0')[0]!.style.filter).toContain('drop-shadow');
  expect(screen.queryByTestId('planning-gantt-nonconformity-item-2')).not.toBeInTheDocument();
});

it.each([[0, '切削の傷', '研削の焼け'], [1, '研削の焼け', '切削の傷']])('opens the content of the process of pressed bar %i', (index, shown, hidden) => {
  cleanup();
  localStorage.removeItem('kiosk.planning-board.single-resource:entered-chain');
  lanes = ['021', '305'];
  marks = new Map([['PART', [{ ...nonconformity, process: 'cutting', nonconformityContent: '切削の傷' }, { ...nonconformity, id: 'nc-2', process: 'grinding', nonconformityContent: '研削の焼け' }]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  act(() => update(items => items.map(item => item.itemId === 'item-1' ? { ...item, originalResourceCd: '305', effectiveResourceCd: '305' } : item)));
  fireEvent.click(bar(index));
  fireEvent.click(screen.getByRole('button', { name: '不適合情報（1件）' }));
  expect(screen.getByRole('region', { name: '不適合情報' })).toHaveTextContent(shown);
  expect(screen.getByRole('region', { name: '不適合情報' })).not.toHaveTextContent(hidden);
});

it('shows no mark and no strip button without a matching nonconformity', () => {
  expect(screen.queryByTestId('planning-gantt-nonconformity-item-0')).not.toBeInTheDocument();
  fireEvent.click(bar(0));
  expect(screen.queryByRole('button', { name: /不適合情報/ })).not.toBeInTheDocument();
});

// jsdom has no PointerEvent, and without one fireEvent drops the button and the position.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.isPrimary = init.isPrimary ?? false;
  }
}

const release = (element: Element) => fireEvent.pointerUp(element, { pointerId: 1, button: 0, isPrimary: true, clientX: 8, clientY: 8 });
const hold = (element: Element, ms = 500) => {
  fireEvent.pointerDown(element, { pointerId: 1, button: 0, isPrimary: true, clientX: 8, clientY: 8 });
  act(() => { vi.advanceTimersByTime(ms); });
};
const openWindow = () => screen.queryByRole('region', { name: '不適合情報' });

it.each(['one machine pair', 'from today'])('opens the window by holding the mark without selecting the bar (%s)', (view) => {
  cleanup();
  if (view === 'from today') localStorage.removeItem('kiosk.planning-board.single-resource:entered-chain');
  marks = new Map([['PART', [nonconformity]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  vi.useFakeTimers();
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  try {
    hold(bar(0));
    expect(openWindow()).toHaveTextContent('寸法不良');
    expect(openWindow()!.parentElement).toBe(document.body);
    release(bar(0));
    fireEvent.click(bar(0));
    expect(openWindow()).toBeInTheDocument();
    expect(bar(0)).toHaveAttribute('aria-pressed', 'false');
    expect(strip()).not.toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(300); });
    fireEvent.click(screen.getByRole('button', { name: '不適合情報を閉じる' }));
    expect(openWindow()).not.toBeInTheDocument();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('keeps a short press, a drag and a press on another part as they were', () => {
  cleanup();
  marks = new Map([['PART', [nonconformity]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  vi.useFakeTimers();
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  try {
    hold(bar(0), 499);
    release(bar(0));
    act(() => { vi.advanceTimersByTime(500); });
    expect(openWindow()).not.toBeInTheDocument();
    fireEvent.click(bar(0));
    expect(strip()).toBeInTheDocument();

    hold(bar(0), 100);
    fireEvent.pointerMove(bar(0), { pointerId: 1, clientX: 16, clientY: 8 });
    act(() => { vi.advanceTimersByTime(500); });
    expect(openWindow()).not.toBeInTheDocument();
    release(bar(0));

    hold(bar(2));
    expect(openWindow()).not.toBeInTheDocument();
    release(bar(2));

    // The mark itself opens the window even where another bar covers it.
    fireEvent.pointerDown(bar(2), { pointerId: 1, button: 0, isPrimary: true, clientX: 0, clientY: 0 });
    act(() => { vi.advanceTimersByTime(500); });
    expect(openWindow()).toBeInTheDocument();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('keeps the selection when the mark is held on the blank chart', () => {
  cleanup();
  marks = new Map([['PART', [nonconformity]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  fireEvent.click(bar(0));
  expect(strip()).toBeInTheDocument();
  vi.useFakeTimers();
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  try {
    const track = bar(0).closest('[data-gantt-track]')!;
    hold(track);
    release(track);
    expect(openWindow()).toBeInTheDocument();
    expect(strip()).toBeInTheDocument();
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});

it('opens from the triangle beside a missing-hours tag and follows the process of the held bar', () => {
  cleanup();
  localStorage.removeItem('kiosk.planning-board.single-resource:entered-chain');
  lanes = ['021', '305'];
  marks = new Map([['PART', [{ ...nonconformity, process: 'cutting', nonconformityContent: '切削の傷' }, { ...nonconformity, id: 'nc-2', process: 'grinding', nonconformityContent: '研削の焼け' }]]]) as never;
  render(<QueryClientProvider client={new QueryClient()}><Board /></QueryClientProvider>);
  act(() => update(items => items.map(item => item.itemId === 'item-1' ? { ...item, originalResourceCd: '305', effectiveResourceCd: '305', standardHoursMissing: true, requiredMinutes: null, requiredMinutesKnown: false } : item)));
  // The tag takes no presses, so its triangle is matched by position alone.
  const tag = screen.getByTestId('planning-gantt-missing-hours-item-1');
  const away = vi.spyOn(screen.getByTestId('planning-gantt-nonconformity-item-0'), 'getBoundingClientRect')
    .mockReturnValue({ left: 300, right: 316, top: 0, bottom: 16 } as DOMRect);
  vi.useFakeTimers();
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  try {
    hold(tag.closest('[data-gantt-track]')!);
    expect(openWindow()).toHaveTextContent('研削の焼け');
    expect(openWindow()).not.toHaveTextContent('切削の傷');
    release(tag);
    away.mockRestore();
    hold(bar(0));
    expect(openWindow()).toHaveTextContent('切削の傷');
    expect(openWindow()).not.toHaveTextContent('研削の焼け');
  } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
});
