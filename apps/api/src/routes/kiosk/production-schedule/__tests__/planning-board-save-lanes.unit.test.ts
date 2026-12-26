import Fastify from 'fastify';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { registerProductionScheduleCompleteRoute } from '../complete.js';
import * as board from '../../../../services/production-schedule/grinding-planning-board/board-transaction.js';
import * as lanes from '../../../../services/production-schedule/grinding-planning-board/test-bars.js';
import * as state from '../../../../services/production-schedule/grinding-planning-board/state.js';
import * as source from '../../../../services/production-schedule/grinding-planning-board/source.js';
import * as write from '../../../../services/production-schedule/grinding-planning-board/write.js';
import * as policy from '../../../../services/production-schedule/policies/resource-category-policy.service.js';
import * as keys from '../../../../services/production-schedule/sessaku-pieces/piece-key.js';
import { savedPlanningLaneRevisions } from '../../../../services/production-schedule/grinding-planning-board/lane-revisions.js';
import { capturePieceRevisions } from '../../../../services/production-schedule/sessaku-pieces/piece-operation-ledger.js';
import type { CurrentProjection } from '../../../../services/production-schedule/grinding-planning-board/shared.js';

const { rewarm } = vi.hoisted(() => ({ rewarm: vi.fn() }));
vi.mock('../../../../services/production-schedule/grinding-planning-board.service.js', () => ({ scheduleGrindingPlanningBoardRewarm: rewarm }));
vi.mock('../../../../services/production-schedule/grinding-planning-board/source-row-lock.js', () => ({ lockPlanningSourceRows: vi.fn() }));
vi.mock('../../../../services/production-schedule/schedule-row-presence.service.js', () => ({ readScheduleRowPresence: async () => ({}) }));
vi.mock('../../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js', () => ({ alignPlanningBoardMountTiming: vi.fn() }));
vi.mock('../../../../services/production-schedule/production-schedule-command.service.js', () => ({
  setProductionScheduleRowCompletionIntent: async ({ boardWrite }: { boardWrite?: { verify: () => Promise<void> } }) => {
    await boardWrite?.verify();
    bars = saved;
    return { success: true };
  }
}));

const rowId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const tx = {} as Prisma.TransactionClient;
const order = { seibanOrder: ['S'], uncheckedFseibans: [] };
const snapshot = { ...order, version: 7, processStates: { grinding: order, cutting: order } } as CurrentProjection['state'];
const rules = { grindingResourceCds: [], cuttingExcludedResourceCds: [] } as CurrentProjection['policy'];
const winner = (id: string, cd = '761') => ({ id, updatedAt: new Date(),
  rowData: { FSEIBAN: 'S', FHINCD: id, FSIGENCD: cd, FKOJUN: '1', ProductNo: '1' } });
const winners = [winner(rowId), winner('later'), winner('other'), winner('extra', '762')];
const affected = winners.slice(0, 2).map(row => ({ rowId: row.id, key: keys.sessakuPieceKeyFromRow(row.rowData) }));
const bar = (itemId: string, sourceRowId = rowId, cd = '761') => ({
  kind: 'row', itemId, sourceRowId, originalResourceCd: cd, effectiveResourceCd: cd,
  isCompleted: false, alternateRank: 2, version: 1, itemRevision: 'before',
  fseiban: 'S', fhincd: sourceRowId, productNo: '1', processOrder: '1'
}) as GrindingPlanningBoardItem;
const parent = bar('parent');
const piece = { ...bar('piece:1'), kind: 'piece' as const, parentItemId: parent.itemId };
const second = { ...piece, itemId: 'piece:2', alternateRank: 3, entered: true };
const later = bar('linked', 'later');
const fixed = [{ ...bar('other', 'other'), isCompleted: true }, { ...bar('missing', 'other'), standardHoursMissing: true },
  bar('extra', 'extra', '762')];
const tests = [{ kind: 'test' as const, itemId: 'test:1', resourceCd: '761', sequence: 1, isCompleted: false }];
let bars: GrindingPlanningBoardItem[];
let saved: GrindingPlanningBoardItem[];

beforeEach(() => {
  vi.spyOn(state, 'readState').mockResolvedValue(snapshot);
  vi.spyOn(state, 'ensurePlanningBoardState').mockResolvedValue(undefined as never);
  vi.spyOn(policy, 'getResourceCategoryPolicy').mockResolvedValue(rules);
  vi.spyOn(lanes, 'readPlanningLanes');
  vi.spyOn(lanes, 'readPlanningTestBars').mockImplementation(async (_tx, _site, cds) =>
    ({ testBars: tests.filter(test => cds?.includes(test.resourceCd)) } as never));
  vi.spyOn(source, 'readLaneCandidateKeys').mockResolvedValue([]);
  vi.spyOn(source, 'readOverrides').mockResolvedValue(new Map());
  vi.spyOn(keys, 'readSessakuPieceSetsByKeys').mockResolvedValue(new Map());
  vi.spyOn(source, 'readWinnerRowsByFseibans').mockImplementation(async (_tx, _order, scope) =>
    winners.filter(row => scope!.resourceCds.includes(row.rowData.FSIGENCD) || scope!.inboundKeys.some(key => key.fhincd === row.id)));
  vi.spyOn(write, 'resolveCurrentProjectionInTransaction').mockImplementation(async params => {
    const ids = params.preloaded?.rows.map(row => row.id) ?? params.sourceRowIds;
    const items = [...bars, ...fixed].filter(item => ids.includes(item.sourceRowId));
    return { state: snapshot, policy: rules, byItemId: new Map(items.map(item => [item.itemId, item])) } as CurrentProjection;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

async function full(resources = ['761']) {
  const lane = await lanes.readPlanningLanes(tx, 'site', snapshot, rules, undefined, resources, [], { placementOnly: true });
  return savedPlanningLaneRevisions(lane, lane.byItemId.values(), tests as never, resources);
}

async function requestCompletion(payload: object) {
  vi.spyOn(board, 'boardTransaction').mockImplementation(async (_op, action) => action(tx));
  const app = Fastify();
  await registerProductionScheduleCompleteRoute(app, {
    requireClientDevice: async () => ({ clientDevice: { id: 'device' } }),
    resolveLocationScopeContext: () => ({ siteKey: 'site', deviceScopeKey: 'site' })
  } as never);
  const result = await app.inject({ method: 'PUT', url: '/kiosk/production-schedule/' + rowId + '/completion',
    payload: { intent: 'complete', itemId: 'parent', itemRevision: 'before', expectedCompleted: false, overrideVersion: 1, ...payload } });
  await app.close();
  return result;
}

it.each([
  [{ itemId: 'absent' }, 'SOURCE_ITEM_MISSING'],
  [{ itemRevision: 'old' }, 'STALE_PLANNING_BOARD_ITEM'],
  [{ overrideVersion: 2 }, 'STALE_PLANNING_BOARD_ITEM'],
  [{ expectedCompleted: true }, 'STALE_PLANNING_BOARD_COMPLETION']
] as const)('preserves the conflict for %j', async (payload, code) => {
  bars = [parent];
  const result = await requestCompletion(payload);
  expect(result.statusCode).toBe(409);
  expect(result.json().code).toBe(code);
});

it.each(['complete', 'incomplete'])('matches a full lane for %s', async intent => {
  const completed = intent === 'complete';
  bars = [{ ...parent, isCompleted: !completed }, later];
  saved = [{ ...parent, isCompleted: completed, itemRevision: 'after', originalRank: null }, later];
  const previousLaneRevisions = await full();
  vi.clearAllMocks();
  const result = await requestCompletion({ intent, expectedCompleted: !completed });
  expect(result.json()).toMatchObject({ success: true });
  expect(lanes.readPlanningLanes).toHaveBeenCalledTimes(1);
  const preload = vi.mocked(write.resolveCurrentProjectionInTransaction).mock.calls[1][0].preloaded!;
  expect(preload.rows.map(row => row.id)).toEqual(['later', 'other']);
  expect(result.json()).toEqual({ success: true, previousLaneRevisions, laneRevisions: await full(),
    sourceRevision: state.boardRevision(snapshot), itemId: 'parent', itemRevision: 'after', isCompleted: completed, overrideVersion: 1 });
});

it.each([
  ['checked', { omitLaneRevisions: true }],
  // Terminals without local operation send only the intent.
  ['plain', { itemId: undefined, itemRevision: undefined, expectedCompleted: undefined, overrideVersion: undefined }]
])('rewarms the saved category once after a %s completion', async (_name, payload) => {
  bars = [parent];
  saved = [{ ...parent, isCompleted: true, itemRevision: 'after' }];
  rewarm.mockClear();
  const result = await requestCompletion({ laneCategory: 'grinding', ...payload });
  expect(result.statusCode).toBe(200);
  expect(rewarm).toHaveBeenCalledExactlyOnceWith({ siteKey: 'site', category: 'grinding' });
});

const range = { ...piece, itemId: 'pieceops:1:2' };
it.each([
  { name: 'piece completion', before: [piece], after: [{ ...piece, isCompleted: true }] },
  { name: 'operation completion', before: [piece, range], after: [piece, { ...range, isCompleted: true }] },
  { name: 'split', before: [parent], after: [piece, second] },
  { name: 'merge', before: [piece, second], after: [parent] },
  { name: 'new lane', before: [piece], after: [{ ...piece, effectiveResourceCd: '762' }] },
  { name: 'unknown scope', before: [piece], after: [second] }
])('matches a full lane for $name', async ({ name, before, after }) => {
  bars = [...before, later];
  const previous = await full();
  vi.clearAllMocks();
  const projection = (pieces: GrindingPlanningBoardItem[]) => ({ parents: [parent], pieces });
  const capture = await capturePieceRevisions(tx, projection(before), { siteKey: 'site', parentItemId: 'parent' },
    { expected: {} } as board.BoardOperation, name === 'unknown scope' ? undefined : affected);
  expect(capture.previousLaneRevisions).toEqual(previous);
  bars = [...after, { ...later, itemId: 'replacement', alternateRank: 1 }];
  const result = await capture.afterLanes!(projection(after));
  const extra = name === 'new lane';
  const fallback = name === 'unknown scope';
  expect(vi.mocked(lanes.readPlanningLanes).mock.calls.map(call => call[5])).toEqual(
    extra ? [['761'], ['762']] : fallback ? [['761'], ['761']] : [['761']]);
  if (!fallback) expect(vi.mocked(source.readWinnerRowsByFseibans).mock.calls[1][2]).toEqual({
    resourceCds: [], inboundKeys: affected.map(row => row.key)
  });
  expect(result).toEqual(await full(extra ? ['761', '762'] : ['761']));
});
