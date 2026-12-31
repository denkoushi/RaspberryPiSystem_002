import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { useMemo } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { fullBlockedIds, fullChainItems, fullCompletionRows, fullPageContent, fullPartKeys, fullShelfItems } from './__tests__/legacy/planningBoardFullPass';
import { group, grouped, planningBoardItemGroups, replacePlanningBoardRows, useGroupPass, useSeibanGroups } from './planningBoardSeibanGroups';
import { usePlanningBoardChainItems } from './usePlanningBoardChainItems';
import { useBlockedCompletionIds, useCompletionRows } from './usePlanningBoardCompletion';
import { usePlanningBoardPageItems } from './usePlanningBoardPageItems';
import { usePartStableItems } from './usePlanningBoardPartItems';
import { usePlanningBoardShelfCompletion } from './usePlanningBoardShelfCompletion';

import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

/* eslint-disable @typescript-eslint/no-explicit-any */
const server = vi.hoisted(() => ({ items: [] as any[] }));
vi.mock('@tanstack/react-query', async importOriginal => {
  const data = () => ({ items: server.items });
  let cached = data();
  return { ...await importOriginal<object>(),
    useQueryClient: () => ({ getQueryState: () => undefined, getQueriesData: () => [], invalidateQueries: () => Promise.resolve() }),
    useQuery: () => {
      if (cached.items !== server.items) cached = data();
      return { data: cached, isPlaceholderData: false, isSuccess: true, refetch: () => Promise.resolve() };
    } };
});

const seibans = ['S1', 'S2', 'S3', ' S1', 'S1 ', ''];
let serial = 0;
const makeRow = (seiban: string, piece: boolean, patch: object = {}): any => {
  const n = serial++;
  return { itemId: piece ? `piece:${n}` : `row:${seiban.trim()}:${n}`, kind: piece ? 'piece' : 'row', fseiban: seiban, fhincd: `H${n % 3}`,
    productNo: `P${n % 2}`, itemRevision: 'r', isCompleted: false, quantityWarning: n % 11 === 0, machineName: n % 4 ? `M${n % 5}` : null,
    ...(piece ? { pieceId: n % 7 ? `${n}` : undefined, pieceSetVersion: 1, parentItemId: `parent:${seiban.trim()}:${n % 2}` } : {}), ...patch };
};

const op = fc.record({
  kind: fc.constantFrom('add', 'drop', 'swap', 'change', 'move', 'copy', 'complete', 'uncomplete', 'clearOverlay', 'onlyOverlay', 'mount',
    'arrival', 'clearArrival', 'locks', 'reverseGroups', 'status', 'placeholder', 'category', 'source', 'pending', 'shelf', 'active', 'select', 'none'),
  at: fc.nat(), seiban: fc.constantFrom(...seibans), flag: fc.boolean()
});

type State = {
  queuedItems: any[]; completionOverlay: Map<string, any>; mountOverlay: Map<string, any>; arrivals: Map<string, string>;
  status: string; isPlaceholderData: boolean; category: string; scheduleSource: string; pending: Set<string>; queried: any[];
  active: Set<string>; selected: Set<string>; locks: number; applyArrival: (item: any) => any; arrivalOverlayIds: Set<string>;
};

const arrivalState = (arrivals: Map<string, string>) => ({ arrivals, arrivalOverlayIds: new Set(arrivals.keys()),
  applyArrival: (item: any) => arrivals.has(item.itemId) ? { ...item, arrived: true, manualArrivalDate: arrivals.get(item.itemId) } : item });

function step(state: State, { kind, at, seiban, flag }: { kind: string; at: number; seiban: string; flag: boolean }): State {
  const items = state.queuedItems.slice();
  const i = at % (items.length || 1), item = items[i];
  const overlayFor = (source: any, isCompleted: boolean) => new Map(state.completionOverlay).set(source.itemId, {
    item: source, isCompleted, completionSource: isCompleted ? 'manual' : null, saved: flag, clearMount: flag, siteKey: at % 9 ? 'site' : 'other',
    plant: 'p', category: at % 5 ? 'g' : 'other', scheduleSource: at % 3 ? 'a' : 'b' });
  if (kind === 'add') items.splice(i, 0, makeRow(seiban, flag, { isCompleted: at % 3 === 0 }));
  else if (kind === 'onlyOverlay') return { ...state, completionOverlay: overlayFor(makeRow(seiban, at % 6 === 0), flag) };
  else if (kind === 'status') return { ...state, status: ['incomplete', 'complete', 'all'][at % 3]! };
  else if (kind === 'placeholder') return { ...state, isPlaceholderData: !state.isPlaceholderData };
  else if (kind === 'category') return { ...state, category: flag ? 'all' : 'g' };
  else if (kind === 'source') return { ...state, scheduleSource: flag ? 'both' : 'a' };
  else if (kind === 'active') return { ...state, active: new Set(seibans.filter((_, n) => (at >> n) % 2)) };
  else if (kind === 'locks') return { ...state, locks: at % 32 };
  else if (kind === 'reverseGroups') {
    // Group order differs from the item order, as it can on a real board.
    const groups = new Map([...group(items)].map(([key, list]) => [key, [...list].reverse()]));
    grouped.set(items, { parts: [groups] });
  }
  else if (!item) return state;
  else if (kind === 'drop') items.splice(i, 1);
  else if (kind === 'swap') { const j = (at * 7) % items.length; [items[i], items[j]] = [items[j], items[i]]; }
  else if (kind === 'change') return { ...state, queuedItems: replacePlanningBoardRows(state.queuedItems, new Map([[item, { ...item, isCompleted: flag, specialDue: at % 2 ? { kind: 'today' } : undefined }]])) };
  else if (kind === 'move') items[i] = { ...makeRow(seiban, item.kind === 'piece'), isCompleted: item.isCompleted };
  else if (kind === 'copy') return { ...state, queuedItems: structuredClone(items) };
  else if (kind === 'complete' || kind === 'uncomplete') return { ...state, completionOverlay: overlayFor(item, kind === 'complete') };
  else if (kind === 'clearOverlay') return { ...state, completionOverlay: new Map([...state.completionOverlay].slice(1)) };
  else if (kind === 'mount') return { ...state, mountOverlay: new Map(flag ? state.mountOverlay : []).set(item.itemId, { siteKey: 'site', itemRevision: 'r', resourceCd: '305' }) };
  else if (kind === 'arrival') return { ...state, ...arrivalState(new Map(state.arrivals).set(item.itemId, `d${at % 3}`)) };
  else if (kind === 'clearArrival') return { ...state, ...arrivalState(new Map([...state.arrivals].slice(1))) };
  else if (kind === 'pending') return { ...state, pending: new Set(flag ? [item.parentItemId ?? item.itemId, item.itemId] : []) };
  else if (kind === 'shelf') return { ...state, queried: flag ? [...state.queried, { ...item, isCompleted: at % 4 > 0, sourceRowId: 's' }] : [] };
  else if (kind === 'select') return { ...state, selected: new Set(state.selected).add(item.itemId) };
  else return state;
  return { ...state, queuedItems: items };
}

const NONE = new Set<string>();
const hasPendingItem = () => false;

function useBoard(state: State) {
  const { queuedItems, completionOverlay, mountOverlay, applyArrival, arrivalOverlayIds, status, isPlaceholderData, category, scheduleSource } = state;
  const input = { queuedItems, completionOverlay, mountOverlay, applyArrival, arrivalOverlayIds, siteKey: 'site', seibanOrder: ['S1', 'S2', ''],
    category, plant: 'p', scheduleSource, status, isPlaceholderData, scopeReady: true } as any;
  const rows = useCompletionRows(input);
  const { locks } = state;
  const one = useMemo(() => queuedItems.length ? new Set<string>([queuedItems[locks % queuedItems.length].itemId]) : NONE, [queuedItems, locks]);
  const blockedInput = { writePending: locks % 8 === 1, bulkReady: locks % 8 !== 2, exclusiveItemIds: locks & 8 ? one : NONE,
    completionPendingParentIds: state.pending, completionPendingItemIds: locks & 4 ? one : NONE, mountPendingIds: locks & 16 ? one : NONE,
    localOperationEnabled: locks % 3 === 0, hasPendingItem };
  const blocked = useBlockedCompletionIds({ queuedGroups: rows.queuedGroups, ...blockedInput });
  const params = { plant: 'p', scheduleSource, category: 'cutting', completionFilter: 'incomplete', dueSource: 'x' } as any;
  const shelf = usePlanningBoardShelfCompletion(params, rows.displayItems, rows.hiddenCompletedItems, async () => undefined, NONE, false, true);
  const chain = usePlanningBoardChainItems(params, 'S1', rows.displayItems);
  const parts = usePartStableItems(rows.displayItems, `${category}:${scheduleSource}:${isPlaceholderData}`);
  const page = usePlanningBoardPageItems({ displayItems: rows.displayItems, view: 'resource', allocation: {} as any,
    data: { machineNames: { S1: 'base', S9: 'none' } } as any, activeFseibans: state.active,
    selectedItemIdsByCategory: { [category]: state.selected } as any, category: category as any });
  return { input, rows, blocked, blockedInput, shelf, chain, parts, page };
}

const initial = fc.array(fc.record({ seiban: fc.constantFrom(...seibans), piece: fc.boolean(), done: fc.boolean() }), { maxLength: 14 });
const groupsMatch = (items: Item[]) => {
  const actual = planningBoardItemGroups(items);
  if (!actual) return;
  const expected = group(items);
  expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [key, list] of expected) expect(new Set(actual.get(key))).toEqual(new Set(list));
};

describe('seiban-by-seiban answers', () => {
  it('matches the whole-list answers over random boards and operations', () => {
    fc.assert(fc.property(initial, fc.array(op, { maxLength: 30 }), (start, ops) => {
      serial = 0;
      let state: State = { queuedItems: start.map(row => makeRow(row.seiban, row.piece, { isCompleted: row.done })), completionOverlay: new Map(),
        mountOverlay: new Map(), status: 'incomplete', isPlaceholderData: false, category: 'g', scheduleSource: 'both', pending: new Set(),
        queried: [], active: new Set(seibans), selected: new Set(), locks: 0, ...arrivalState(new Map()) };
      server.items = state.queried;
      const hook = renderHook(useBoard, { initialProps: state });
      let previousQueryParts = hook.result.current.parts.queryPartItems;
      let previousScope = '';
      let previousSelected: ReadonlySet<string> | undefined;
      for (const change of [{ kind: 'none', at: 0, seiban: 'S1', flag: false }, ...ops]) {
        state = step(state, change);
        server.items = state.queried;
        act(() => hook.rerender(state));
        const { input, rows, blocked, blockedInput, shelf, chain, parts, page } = hook.result.current;
        const expected = fullCompletionRows(input);
        expect(rows.displayItems).toEqual(expected.displayItems);
        expect(rows.hiddenCompletedItems).toEqual(expected.hiddenCompletedItems);
        groupsMatch(rows.displayItems);
        const ids = fullBlockedIds(expected.pieces, blockedInput);
        expect([...blocked.disabledCompletionItemIds].sort()).toEqual(ids.disabled);
        expect([...blocked.completionBlockedItemIds].sort()).toEqual(ids.blocked);
        expect(shelf.items).toEqual(fullShelfItems(expected.displayItems, expected.hiddenCompletedItems, state.queried, true));
        expect(chain).toEqual(fullChainItems(expected.displayItems, state.queried));
        const wanted = fullPartKeys(expected.displayItems);
        expect(fullPartKeys(parts.partItems as Item[])).toEqual(wanted);
        const queryKeys = fullPartKeys(parts.queryPartItems as Item[]);
        expect(wanted.every(key => queryKeys.includes(key))).toBe(true);
        const scope = `${state.category}:${state.scheduleSource}:${state.isPlaceholderData}`;
        if (scope !== previousScope) expect(queryKeys).toEqual(wanted);
        else if (wanted.every(key => fullPartKeys(previousQueryParts as Item[]).includes(key))) expect(parts.queryPartItems).toBe(previousQueryParts);
        else expect(queryKeys).toEqual(wanted);
        previousQueryParts = parts.queryPartItems;
        previousScope = scope;
        const content = fullPageContent(expected.displayItems, { S1: 'base', S9: 'none' }, state.active, state.selected);
        expect(page.itemsBySeiban).toEqual(content.itemsBySeiban);
        expect(page.machineNames).toEqual(content.machineNames);
        expect(page.visibleItems).toEqual(content.visibleItems);
        expect(page.specialDueCounts).toEqual(content.specialDueCounts);
        // The same set keeps its identity, so only a new set has the list order of this step.
        expect(new Set(page.selectedItemIds)).toEqual(new Set(content.selectedIds));
        if (page.selectedItemIds !== previousSelected) expect([...page.selectedItemIds]).toEqual(content.selectedIds);
        previousSelected = page.selectedItemIds;
      }
      hook.unmount();
    }), { seed: 1231, numRuns: 300 });
  }, 60_000);

  it('calculates only the changed group and keeps the other groups', () => {
    serial = 0;
    const items = ['S1', 'S2', 'S3'].flatMap(seiban => [makeRow(seiban, false), makeRow(seiban, false)]);
    const calculate = vi.fn((list: readonly Item[]) => list.length);
    const base = { completionOverlay: new Map(), mountOverlay: new Map(), ...arrivalState(new Map()), siteKey: 'site', seibanOrder: undefined,
      category: 'all', plant: 'p', scheduleSource: 'both', status: 'incomplete', isPlaceholderData: false, scopeReady: true };
    const hook = renderHook((props: any) => {
      const rows = useCompletionRows(props);
      useGroupPass(planningBoardItemGroups(rows.displayItems) ?? rows.queuedGroups, [], calculate);
      return rows;
    }, { initialProps: { ...base, queuedItems: items } });
    const before = planningBoardItemGroups(hook.result.current.displayItems)!;
    calculate.mockClear();
    hook.rerender({ ...base, queuedItems: items, completionOverlay: new Map([[items[2].itemId,
      { item: items[2], isCompleted: true, completionSource: 'manual', siteKey: 'site', plant: 'p' }]]) });
    const after = planningBoardItemGroups(hook.result.current.displayItems)!;
    expect(after.get('S1')).toBe(before.get('S1'));
    expect(after.get('S3')).toBe(before.get('S3'));
    expect(after.get('S2')).toEqual([items[3]]);
    expect(calculate).toHaveBeenCalledTimes(1);
  });

  it('keeps the blocked bars when a row that is not a piece changes', () => {
    serial = 0;
    const items = [makeRow('S1', true, { pieceId: undefined }), makeRow('S2', false)];
    const base = { writePending: false, bulkReady: true, exclusiveItemIds: NONE, completionPendingParentIds: NONE, completionPendingItemIds: NONE,
      mountPendingIds: NONE, localOperationEnabled: true, hasPendingItem };
    const hook = renderHook((list: Item[]) => useBlockedCompletionIds({ queuedGroups: useSeibanGroups(list), ...base }), { initialProps: items });
    const before = hook.result.current;
    expect([...before.disabledCompletionItemIds]).toEqual([items[0].itemId]);
    hook.rerender(replacePlanningBoardRows(items, new Map([[items[1], { ...items[1], isCompleted: true }]])));
    expect(hook.result.current.disabledCompletionItemIds).toBe(before.disabledCompletionItemIds);
    expect(hook.result.current.completionBlockedItemIds).toBe(before.completionBlockedItemIds);
  });
});
