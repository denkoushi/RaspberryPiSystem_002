import { PLANNING_BOARD_LOCAL_OPERATION_TYPES } from '@raspi-system/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import * as fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../../api/client';
import { alternatePartKey } from '../../features/kiosk/grindingPlanningBoard/gantt/planningBoardAlternateOrder';
import { changesFixture } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardChangesFixture';
import { DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineConfig';
import { usePlanningBoardOffline } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardOfflineContext';
import { PlanningBoardOfflineProvider } from '../../features/kiosk/grindingPlanningBoard/offline/PlanningBoardOfflineProvider';
import { setPlanningBoardRefreshPhaseForTest } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardRefreshPhase';
import { clearPlanningBoardLocalSnapshots } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardSnapshotStore';
import { mockSnapshotDb } from '../../features/kiosk/grindingPlanningBoard/offline/planningBoardSnapshotTestDb';
import * as pageGanttHook from '../../features/kiosk/grindingPlanningBoard/usePlanningBoardPageGantt';

import { PlanningBoardPage } from './ProductionScheduleGrindingPlanningBoardPage';

import type { AxiosResponse } from 'axios';
import type { useDeferredValue, useState } from 'react';

/** 'never' draws everything at once (the board before the split); 'stalled' never lets the later render finish. */
const deferral = vi.hoisted(() => ({ mode: 'normal' as 'never' | 'normal' | 'stalled' }));
vi.mock('react', async (original) => {
  const react = await original<{ useDeferredValue: typeof useDeferredValue; useState: typeof useState }>();
  return { ...react, useDeferredValue: <T,>(value: T) => {
    const deferred = react.useDeferredValue(value);
    const [first, setFirst] = react.useState(value);
    const held = deferral.mode === 'stalled';
    if (!held && first !== deferred) setFirst(() => deferred);
    return deferral.mode === 'never' ? value : held ? first : deferred;
  } };
});
vi.mock('../../features/kiosk/grindingPlanningBoard/offline/usePlanningBoardOfflineConfig', async original => ({ ...await original<object>(), supportsBoardPlacements: () => false }));
vi.mock('idb', () => ({ openDB: vi.fn(), deleteDB: vi.fn() }));
vi.mock('../../api/hooks/self-inspection-nonconformities', () => ({ useMachineShopNonconformities: () => ({ data: undefined }) }));

const ids = ['a', 'b', 'c', 'd'];
const resources = ['305', '581'];
const board = () => ({
  siteKey: 'site-1', category: 'grinding', view: 'resource', sourceRevision: 'revision-1', boardVersion: 1,
  registeredFseibans: ['26-1041'], uncheckedFseibans: [] as string[], seibanOrder: ['26-1041'], resources,
  laneRevisions: { '305': 'lane-1', '581': 'lane-1' }, resourceCategories: { '305': 'grinding', '581': 'grinding' },
  snapshotId: 'snapshot-1', nextCursor: null, seibanProgress: {}, alternatePartKeys: [] as string[],
  items: ids.map((itemId, index) => ({ itemId, kind: 'row', itemRevision: `item-${itemId}`, version: 1, sourceRowId: `row-${itemId}`,
    fseiban: '26-1041', fhincd: `PART-${index}`, fhinmei: `部品${itemId}`, machineName: '研削機', productNo: `P-${itemId}`, processOrder: '10',
    originalResourceCd: resources[index % 2]!, effectiveResourceCd: null as string | null, originalDueDate: `2026-11-1${index + 1}`, effectiveDueDate: null,
    originalRank: null, alternateRank: null as number | null, orderPinned: false, specialDue: null, plannedQuantity: 5, requiredMinutes: 20 + index * 10,
    requiredMinutesKnown: true, lslhSurface: false, isCompleted: false, arrived: true,
    progress: { completed: 0, total: 1, quantityKnown: false } }))
});
const response = (data: unknown) => ({ data, status: 200, headers: { date: new Date().toUTCString() } }) as AxiosResponse;
const advance = async (ms = 0) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
let control: ReturnType<typeof usePlanningBoardOffline>;
function Inspect() { control = usePlanningBoardOffline(); return null; }

let sent: unknown[] = [];
type Saved = { itemId: string; resourceCd?: string | null };
beforeEach(() => {
  setPlanningBoardRefreshPhaseForTest(0);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
});
async function stop() {
  cleanup();
  await clearPlanningBoardLocalSnapshots();
  document.getElementById('planning-board-connectivity-slot')?.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}
afterEach(async () => { await stop(); deferral.mode = 'normal'; setPlanningBoardRefreshPhaseForTest(); vi.useRealTimers(); });

async function mount(localOperationEnabled: boolean, alternating = false) {
  vi.setSystemTime(new Date('2026-11-10T03:00:00Z'));
  localStorage.clear(); sent = [];
  mockSnapshotDb();
  const current = board();
  if (alternating) current.alternatePartKeys = current.items.map(item => alternatePartKey(item as never, item.originalResourceCd));
  const slot = document.createElement('div'); slot.id = 'planning-board-connectivity-slot'; document.body.append(slot);
  vi.spyOn(api, 'get').mockImplementation(async (url, config) => {
    if (url === '/mobile-placement/client-capabilities') return response({ planningBoardOfflineEnabled: true, localOperationEnabled,
      planningBoardSiteKey: current.siteKey, planningBoardSupportedOperations: [...PLANNING_BOARD_LOCAL_OPERATION_TYPES] });
    if (url.endsWith('/resource-capacity')) return response({ dailyHoursByResource: {}, runsThroughBreaksResources: [] });
    if (url.endsWith('/resource-minutes')) return response({ values: [], ownSourceResourceCds: [] });
    if (url.endsWith('/same-model-resource-groups')) return response({ siteKey: current.siteKey, groups: [], resources: [], settingsVersion: 0 });
    if (url.endsWith('/d-schedule-minutes')) return response({ rows: [] });
    if (url.endsWith('/resource-uptime')) return response({ endDate: null, days: 30, resources: [] });
    if (url.endsWith('/resources')) return response({ resources, resourceNameMap: {} });
    if (url.endsWith('/load')) return response({ load: [], unknownRequiredMinutesCount: 0 });
    if (url.endsWith('/arrival-revision')) return response({ revision: '0' });
    if (url.endsWith('/grinding-planning-board')) return response({ ...current, view: config?.params.view });
    throw new Error(`Unexpected GET: ${url}`);
  });
  vi.spyOn(api, 'post').mockImplementation(async (url, body) => url.endsWith('/changes')
    ? response(changesFixture(current, body as object)) : response({ chipsByPartKey: {} }));
  vi.spyOn(api, 'put').mockImplementation(async (url, body) => {
    const request = body as { isCompleted?: boolean; move?: Saved; items?: Saved[] };
    sent.push([url, body]);
    const id = ids.find(itemId => url.includes(`/${itemId}`)) ?? (body as { itemId?: string }).itemId;
    const item = current.items.find(entry => entry.itemId === id);
    if (item) { item.isCompleted = request.isCompleted ?? item.isCompleted; item.version++; item.itemRevision = `item-${id}-${item.version}`; }
    if (request.items || request.move) {
      const moved = new Map<string, Saved>();
      for (const change of [...request.move ? [request.move] : [], ...request.items ?? []]) moved.set(change.itemId, { ...moved.get(change.itemId), ...change });
      const ranked = /resource-(move|order)/.test(url) ? request.items ?? [] : [];
      const items = [...moved.values()].map(change => {
        const saved = current.items.find(entry => entry.itemId === change.itemId)!;
        if (change.resourceCd !== undefined) saved.effectiveResourceCd = change.resourceCd;
        const rank = ranked.findIndex(entry => entry.itemId === change.itemId);
        if (rank >= 0) saved.alternateRank = rank + 1;
        saved.version++; saved.itemRevision = `item-${saved.itemId}-${saved.version}`;
        return structuredClone(saved);
      });
      return response({ sourceRevision: 'revision-1', laneRevisions: current.laneRevisions, items });
    }
    return response({ sourceRevision: 'revision-1', laneRevisions: current.laneRevisions, itemId: id, itemRevision: item?.itemRevision,
      overrideVersion: item?.version, isCompleted: item?.isCompleted, items: item ? [item] : [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><PlanningBoardOfflineProvider config={{ ...DEFAULT_PLANNING_BOARD_OFFLINE_CONFIG, enabled: true, localOperationEnabled }}><Inspect /><PlanningBoardPage /></PlanningBoardOfflineProvider></QueryClientProvider>);
  await advance(); await advance(5000);
  if (control.outbox && localOperationEnabled) {
    const enqueue = control.outbox.enqueue.bind(control.outbox);
    vi.spyOn(control.outbox, 'enqueue').mockImplementation((...args) => {
      const { operationType, targetIds, payload } = args[0] as unknown as Record<string, unknown>;
      sent.push({ operationType, targetIds, payload });
      return enqueue(...args);
    });
  }
}

const tile = (id: string) => screen.queryByTestId(`planning-shelf-tile-${id}`);
const bar = (id: string) => document.querySelector(`[data-gantt-track] [data-gantt-bar-item="${id}"]`);
const early = () => screen.queryByTestId('planning-board-early-completion')?.textContent ?? '';
const tiles = () => [...document.querySelectorAll('[data-testid^="planning-shelf-tile-"]')].map(element => element.outerHTML);
const picture = () => ({ tiles: tiles(), early: early(),
  bars: [...document.querySelectorAll('[data-gantt-track] [data-gantt-bar-item]')].map(element => element.outerHTML) });
// jsdom has no PointerEvent, and the shelf reads the button and the primary flag.
class Pointer extends MouseEvent { readonly pointerId = 1; readonly isPrimary = true; }
async function longPress(id: string) {
  vi.stubGlobal('PointerEvent', Pointer);
  const target = tile(id);
  if (!target) return;
  fireEvent.pointerDown(target, { button: 0, clientX: 10, clientY: 10 });
  await advance(1000);
  fireEvent.pointerUp(target, { button: 0, clientX: 10, clientY: 10 });
  await advance();
}

type Press = { id: string; undo: boolean };
async function play(localOperationEnabled: boolean, mode: 'never' | 'stalled', presses: Press[]) {
  deferral.mode = 'never';
  await mount(localOperationEnabled);
  deferral.mode = mode;
  for (const press of presses) {
    await longPress(press.id);
    const undo = press.undo && screen.queryAllByRole('button', { name: /戻す/ }).filter(button => !button.matches(':disabled')).at(-1);
    if (undo) fireEvent.click(undo);
    await advance();
  }
  deferral.mode = mode === 'never' ? 'never' : 'normal';
  await advance(60_000);
  const result = { picture: picture(), sent: JSON.parse(JSON.stringify(sent, (key, value) =>
    /requestId|operationId|occurredAt|At$/.test(key) ? undefined : value)) };
  await stop();
  return result;
}

const sequences = fc.sample(fc.array(fc.record({ id: fc.constantFrom(...ids), undo: fc.boolean() }), { minLength: 2, maxLength: 5 }),
  { numRuns: 4, seed: 20270101 });

describe.each([['normal', false], ['local', true]] as const)('paint first on the %s board', (_name, local) => {
  it.each(sequences.map((presses, index) => [index, presses] as const))('ends like the unsplit board (sequence %i)', async (_index, presses) => {
    const expected = await play(local, 'never', presses);
    const actual = await play(local, 'stalled', presses);
    expect(expected.sent.length).toBeGreaterThan(0);
    expect(actual).toEqual(expected);
  });

  it('draws the pressed card and hides its bar before the rest, and leaves nothing behind', async () => {
    await mount(local);
    expect(bar('b')).not.toBeNull();
    deferral.mode = 'stalled';
    await longPress('b');
    const drawnFirst = tiles();
    expect(bar('b')).not.toBeNull();
    expect(early()).toContain('[data-gantt-bar-item="b"]');
    deferral.mode = 'normal';
    await advance(60_000);
    expect(bar('b')).toBeNull();
    expect(drawnFirst).toEqual(tiles());
    expect(screen.queryByTestId('planning-board-early-completion')).toBeNull();
  });
});

type Gantt = ReturnType<typeof pageGanttHook.usePlanningBoardPageGantt>;
type Drag = { kind: 'move' | 'reorder' | 'undo'; id: string; target: string; placement: 'before' | 'after' };
const lanesOf = (id: string) => new Set([...document.querySelectorAll(`[data-gantt-track] [data-gantt-bar-item="${id}"]`)]
  .map(element => element.closest('[data-gantt-lane]')?.getAttribute('data-resource-code')));

async function drag(localOperationEnabled: boolean, mode: 'never' | 'stalled', twoMachines: boolean, alternating: boolean, steps: Drag[]) {
  deferral.mode = 'never';
  let gantt!: Gantt, options!: Parameters<typeof pageGanttHook.usePlanningBoardPageGantt>[0];
  const original = pageGanttHook.usePlanningBoardPageGantt;
  vi.spyOn(pageGanttHook, 'usePlanningBoardPageGantt').mockImplementation(next => { options = next; return gantt = original(next); });
  await mount(localOperationEnabled, alternating);
  if (twoMachines) { act(() => gantt.gantt.changeSingleResource('305+581')); await advance(); }
  deferral.mode = mode;
  let behind = 0;
  for (const step of steps) {
    // Like the screen, hand over the items as they are drawn.
    const drawn = (id: string) => options.ganttItems.find(item => item.itemId === id)!;
    const latest = (id: string) => options.currentItemsRef.current.find(item => item.itemId === id)!;
    const resource = (id: string) => latest(id).effectiveResourceCd ?? latest(id).originalResourceCd!;
    await act(async () => {
      if (step.kind === 'undo') gantt.undoResourceOrder();
      else if (step.id === step.target) return;
      else if (step.kind === 'move') gantt.moveResourceInGantt(drawn(step.id), resources.find(code => code !== resource(step.id))!, null, 'after');
      else gantt.gantt.testBarControls.reorder!(drawn(step.id), drawn(step.target), step.placement);
    });
    if (!options.shown!.settled) behind++;
    for (const id of ids) expect(lanesOf(id).size).toBeLessThanOrEqual(1);
    await advance();
  }
  deferral.mode = mode === 'never' ? 'never' : 'normal';
  await advance(60_000);
  const result = { bars: picture().bars, tiles: tiles(), items: options.currentItemsRef.current.map(item => [item.itemId, item.effectiveResourceCd, item.alternateRank]),
    sent: JSON.parse(JSON.stringify(sent, (key, value) => /requestId|operationId|moveKey|occurredAt|At$/.test(key) ? undefined : value)) };
  await stop();
  return { result, behind };
}

const drags = fc.sample(fc.array(fc.record<Drag>({ kind: fc.constantFrom('move', 'move', 'reorder', 'undo'), id: fc.constantFrom(...ids),
  target: fc.constantFrom(...ids), placement: fc.constantFrom('before', 'after') }), { minLength: 3, maxLength: 6 }), { numRuns: 4, seed: 20270102 });

describe.each([['normal', false], ['local', true]] as const)('dragging on the %s board', (_name, local) => {
  it.each([[false, false], [false, true], [true, false], [true, true]])('ends like the unsplit board (two machines: %s, alternating parts: %s)', async (twoMachines, alternating) => {
    let behind = 0, saved = 0;
    for (const steps of drags) {
      const expected = await drag(local, 'never', twoMachines, alternating, steps);
      const actual = await drag(local, 'stalled', twoMachines, alternating, steps);
      expect(actual.result).toEqual(expected.result);
      behind += actual.behind; saved += actual.result.sent.length;
    }
    expect(behind).toBeGreaterThan(0);
    expect(saved).toBeGreaterThan(0);
  // Each case mounts the page eight times, which can pass the default 5 s on a slow CI runner.
  }, 30_000);
});
