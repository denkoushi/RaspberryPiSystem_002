import v8 from 'node:v8';
import vm from 'node:vm';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, renderHook } from '@testing-library/react';
import { Suspense } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';
import { group } from '../planningBoardSeibanGroups';

import * as changes from './planningBoardForwardChanges';
import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { buildPlanningBoardGanttLayout } from './planningBoardGanttLayout';
import { planningBoardGanttReads, planningBoardLateCount } from './planningBoardGanttReads';
import { indexedLayouts, sharePlanningBoardGanttLayout } from './planningBoardGanttSharing';
import { planningBoardIndexedLayout } from './planningBoardIndexedLayout';
import * as marks from './planningBoardMissingHoursMarks';
import { usePlanningBoardGantt } from './usePlanningBoardGantt';

import type { GanttLayout, GanttLayoutOptions } from './planningBoardGanttLayout';

vi.setConfig({ testTimeout: 60_000 });
vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));
vi.mock('../../../../api/hooks', async original => ({
  ...await original<typeof import('../../../../api/hooks')>(),
  useKioskGrindingPlanningBoardResourceMinutes: () => ({}),
  useUpdateKioskGrindingPlanningBoardResourceMinutesSource: () => ({}),
  useKioskGrindingPlanningBoardResourceCapacity: () => ({}),
  useUpdateKioskGrindingPlanningBoardResourceCapacity: () => ({})
}));

const scope = 'indexed';
const resources = ['021', '022', '305'];
const fixture = productionFixture(12, 3);
const items = fixture.items.map((item, i) => ({ ...item, originalResourceCd: resources[i % 3]!, specialDue: null,
  productNo: item.itemId, entered: i % 2 === 0, arrived: i !== 5 }));
const initial = { ...fixture.options, items, resources, arrivalFilterEnabled: true, category: 'cutting' as const };
const select = (resourceCd: string) => localStorage.setItem('kiosk.planning-board.single-resource:' + scope,
  JSON.stringify({ schemaVersion: 1, resourceCd }));
const input = (options: GanttLayoutOptions) => ({ ...options, enabled: true, preferenceScope: scope, enteredOrderSupported: true });

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

it.each(['021', '021+022', null])('does not run the old layout or touch lazy arrays on the page (%s)', selection => {
  if (selection) select(selection);
  const old = vi.spyOn(changes, 'planningBoardLayoutState');
  const place = vi.spyOn(marks, 'placeMissingHoursMarks');
  const accesses = vi.fn();
  function watch(target: object, key: string) {
    const descriptor = Object.getOwnPropertyDescriptor(target, key)!;
    expect(descriptor.get).toBeDefined();
    Object.defineProperty(target, key, { ...descriptor, get() { accesses(key); return descriptor.get!.call(target); } });
  }
  const register = indexedLayouts.set.bind(indexedLayouts);
  const registrations = vi.spyOn(indexedLayouts, 'set').mockImplementation((layout, entry) => {
    watch(layout, 'forwardQueue');
    for (const group of layout.groups) for (const row of group.rows) {
      watch(row, 'bars');
      watch(row, 'connectors');
    }
    return register(layout, entry);
  });
  const frames = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.set(++sequence, cb); return sequence; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  const client = new QueryClient();
  const values = { resourceNameMap: {}, onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    resourceView: true, colorBySeiban: true, focusedSeiban: null, onFocusedSeibanChange: vi.fn(), category: initial.category,
    seibanOrder: initial.seibanOrder, unitSplitEnabledByResource: { '021': true, '022': true } };
  function Page({ options, selected }: { options: GanttLayoutOptions; selected: ReadonlySet<string> }) {
    const gantt = usePlanningBoardGantt(input(options));
    const { layout, singleResourceCd, scale, singleResourceLanes, dailyHoursByResource } = gantt;
    expect(singleResourceCd).toBe(selection);
    planningBoardLateCount(layout, planningBoardGanttReads(layout), singleResourceCd, singleResourceLanes);
    return <PlanningBoardGanttDisplay {...values} layout={layout} scale={scale} selectedItemIds={selected}
      resourceLanes={singleResourceLanes} singleResourceCd={singleResourceCd} minutes={{ resourceMinutesItems: options.items }}
      capacity={{ dailyHoursByResource, capacityPending: false, capacityError: false, onCapacityChange: gantt.changeCapacity }} />;
  }
  const draw = (options: GanttLayoutOptions, selected = new Set<string>()) =>
    <QueryClientProvider client={client}><Page options={options} selected={selected} /></QueryClientProvider>;
  const check = () => {
    expect(registrations).toHaveBeenCalled();
    expect(old).not.toHaveBeenCalled();
    expect(place).not.toHaveBeenCalled();
    expect(accesses).not.toHaveBeenCalled();
  };
  const view = render(draw(initial));
  check();
  const options = { ...initial, now: new Date(initial.now!.getTime() + 60_000) };
  view.rerender(draw(options));
  check();
  for (const patch of [{ alternateRank: 0 }, { effectiveResourceCd: '022' }, { isCompleted: true }]) {
    options.items = options.items.map((item, i) => i === 6 ? { ...item, ...patch } : item);
    view.rerender(draw({ ...options }));
    check();
  }
  const panes = view.container.querySelectorAll<HTMLElement>('[data-gantt-viewport]');
  expect(panes).toHaveLength(selection === '021+022' ? 2 : 1);
  for (const pane of panes) {
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 900 });
    fireEvent.scroll(pane, { target: { scrollLeft: 1800, scrollTop: 240 } });
  }
  act(() => { const callbacks = [...frames.values()]; frames.clear(); callbacks.forEach(cb => cb(16)); });
  check();
  view.rerender(draw({ ...options }, new Set([items[0]!.itemId])));
  check();
});

it('uses the legacy path only during a proposal or unsupported mode and recovers after suspension', () => {
  const old = vi.spyOn(changes, 'planningBoardLayoutState');
  const pending = new Promise<void>(() => {});
  let discarded: GanttLayout | undefined;
  const hook = renderHook((options: GanttLayoutOptions) => {
    const { layout } = usePlanningBoardGantt(input(options));
    if (options.scale === 99) { discarded = layout; throw pending; }
    return layout;
  }, { initialProps: initial as GanttLayoutOptions, wrapper: ({ children }) => <Suspense fallback={null}>{children}</Suspense> });
  const base = hook.result.current;
  expect(indexedLayouts.has(base)).toBe(true);
  const draft = { ...initial, scale: 99, items: items.slice(3) };
  hook.rerender(draft);
  expect(discarded).toBeDefined();
  hook.rerender(initial);
  expect(hook.result.current).toBe(base);
  expect(old).not.toHaveBeenCalled();
  const preview = { ...initial, laneOrder: { '021': [items[3]!.itemId, items[0]!.itemId] } };
  for (const options of [preview, { ...initial, allocation: 'original' as const }, { ...initial, view: 'seiban' as const }]) {
    hook.rerender(options);
    expect(indexedLayouts.has(hook.result.current)).toBe(false);
    expect(old).toHaveBeenCalled();
    old.mockClear();
    hook.rerender(initial);
    expect(hook.result.current).toStrictEqual(base);
    expect(indexedLayouts.has(hook.result.current)).toBe(true);
    expect(old).not.toHaveBeenCalled();
  }
});

it('filters entered work on the pair and keeps the latest acknowledgement separate from display rows', () => {
  select('021+022');
  localStorage.setItem('kiosk-planning-board-entered-view', JSON.stringify({ schemaVersion: 1, only: true }));
  const hook = renderHook((options: GanttLayoutOptions) => usePlanningBoardGantt(input(options)),
    { initialProps: initial as GanttLayoutOptions });
  const first = hook.result.current.layout;
  const expected = items.filter(item => item.entered && item.originalResourceCd !== '305');
  expect(first).toStrictEqual(buildPlanningBoardGanttLayout({ ...initial, items: expected, arrivalFilterEnabled: false, scale: hook.result.current.scale }));
  const updated = items.map(item => ({ ...item, version: 7, itemRevision: 'confirmed' }));
  hook.rerender({ ...initial, items: updated });
  const current = hook.result.current.layout;
  expect(sharePlanningBoardGanttLayout(first, current)).toBe(first);
  expect(planningBoardGanttReads(current)!.item(items[0]!.itemId).bar!.item.version).toBe(7);
  expect(planningBoardGanttReads(first)!.item(items[0]!.itemId).bar!.item.version).toBe(1);
});

it.each([false, true])('keeps no older board behind an unchanged machine (test bars: %s)', async withTests => {
  v8.setFlagsFromString('--expose_gc');
  const collect = vm.runInNewContext('gc') as () => void;
  const testBars = withTests ? [{ itemId: 'test:a', kind: 'test' as const, resourceCd: '021', alternateRank: 3, itemRevision: '1', version: 1,
    sequence: 1, name: 'テスト', partName: null, minutes: 30, completedAt: null, isCompleted: false, deletedAt: null }] : undefined;
  const boards: WeakRef<object>[] = [], lanes: WeakRef<object>[] = [];
  let rows = items, current: ReturnType<typeof planningBoardIndexedLayout> | undefined;
  for (let round = 0; round < 8; round++) {
    const next = round ? rows.map(item => item === rows[0] ? { ...item, requiredMinutes: 40 + round } : item) : rows.slice();
    current = planningBoardIndexedLayout({ ...initial, items: next, testBars }, group(next), current);
    for (const lane of current.layout.groups) for (const row of lane.rows) expect(row.bars.length).toBeGreaterThan(0);
    boards.push(new WeakRef(next));
    lanes.push(new WeakRef(current.index.lane('021')!));
    rows = next;
  }
  for (let pass = 0; pass < 3; pass++) { await new Promise(resolve => setTimeout(resolve, 0)); collect(); }
  const alive = (refs: WeakRef<object>[]) => refs.flatMap((ref, i) => ref.deref() ? [i] : []);
  expect(alive(boards)).toEqual([7]);
  expect(alive(lanes)).toEqual([7]);
  expect(current!.layout.groups).toHaveLength(3);
});
