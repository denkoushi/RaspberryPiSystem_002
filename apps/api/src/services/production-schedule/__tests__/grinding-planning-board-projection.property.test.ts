import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { ProjectionCache } from '../grinding-planning-board/projection-cache.js';
import { projectCurrentBoard } from '../grinding-planning-board/project-board.js';
import { attachPlanningBoardCompletionBlinks } from '../grinding-planning-board/mount-write.js';
import { planningPlantScope } from '../grinding-planning-board/shared.js';
import { buildGrindingPlanningBoardRowItemId, projectGrindingPlanningBoard } from '../grinding-planning-board-projection.js';
import type { GrindingPlanningBoardProjectionInput } from '../grinding-planning-board-projection-input.types.js';
import { encodeSessakuPieceKey, sessakuPieceKeyFromRow, type SessakuPieceSet } from '../sessaku-pieces/piece-key.js';

const stamp = new Date('2026-09-01T00:00:00.000Z');
const parts = fc.uniqueArray(fc.record({
  position: fc.integer({ min: 1, max: 100 }),
  quantity: fc.integer({ min: 1, max: 1000 }),
  isCompleted: fc.boolean()
}), { minLength: 2, maxLength: 12, selector: (part) => part.position });

function buildInput(pieces: Array<{ position: number; quantity: number; isCompleted: boolean }>, perUnitMinutes: number, setupMinutes: number, originalMinutes = 100): GrindingPlanningBoardProjectionInput {
  const row = { id: 'row', updatedAt: stamp, rowData: {
    FSEIBAN: 'S-001', ProductNo: '10', FHINCD: 'P-001', FSIGENCD: '021', FKOJUN: '20', FSIGENSHOYORYO: String(originalMinutes)
  } };
  const key = sessakuPieceKeyFromRow(row.rowData);
  const plannedQuantity = pieces.reduce((sum, piece) => sum + piece.quantity, 0);
  const set: SessakuPieceSet = { ...key, id: 'set', csvDashboardId: 'dashboard', version: 1,
    nextPosition: 101, sourcePieceSetId: null, plannedQuantity, quantityWarning: null, autoUnitSplitHeldAt: null,
    createdAt: stamp, updatedAt: stamp,
    pieces: pieces.map((piece, index) => ({ ...piece, id: `p${index}`, pieceSetId: 'set', sourcePieceId: null,
      completedAt: piece.isCompleted ? stamp : null, createdAt: stamp, updatedAt: stamp })) };
  return {
    rows: [row], details: new Map([['row', { updatedAt: stamp, rowNotes: [],
      orderSupplements: [{ plannedQuantity, plannedEndDate: null }],
      productionScheduleProgress: null, productionScheduleExternalCompletion: null }]]),
    ranks: { rows: new Map() }, overrides: new Map(), category: 'grinding', seibanOrder: ['S-001'],
    includePieces: true, pieceSets: new Map([[encodeSessakuPieceKey(key), set]]),
    resourceMinutes: { ownSourceResourceCds: ['021'],
      values: [{ resourceCd: '021', fhincd: 'P-001', perUnitMinutes, setupMinutes }] }
  };
}

describe('projectGrindingPlanningBoard properties', () => {
  it('preserves the individual process orders on an all-resource board', () => {
    const lotOrder = fc.shuffledSubarray(['A', 'B', 'C', 'D'], { minLength: 4 });
    fc.assert(fc.property(lotOrder, lotOrder, (grinding, cutting) => {
      const input = buildInput([{ position: 1, quantity: 1, isCompleted: false }], 1, 0);
      const parent = input.rows[0]!;
      const rows = ['305', '021'].flatMap(FSIGENCD => grinding.map(FSEIBAN => ({
        ...parent, id: FSIGENCD + FSEIBAN, rowData: { ...parent.rowData as Record<string, unknown>, FSIGENCD, FSEIBAN }
      })));
      const result = projectGrindingPlanningBoard({
        ...input, rows, details: new Map(rows.map(row => [row.id, input.details.get('row')!])),
        category: 'all', view: 'resource', seibanOrder: grinding, includePieces: false,
        seibanOrderForResource: resource => resource === '305' ? grinding : cutting
      });
      const lane = (cd: string) => result.items.filter(item => item.effectiveResourceCd === cd).map(item => item.fseiban);
      expect(lane('305')).toEqual(grinding);
      expect(lane('021')).toEqual(cutting);
    }));
  });

  it('preserves positive original minutes across proportional pieces without own minutes and leaves zero minutes unknown', () => {
    fc.assert(fc.property(parts, fc.integer({ min: 1, max: 60000 }), (pieces, originalHundredths) => {
      const original = originalHundredths / 100;
      const quantity = pieces.reduce((sum, piece) => sum + piece.quantity, 0);
      for (const resourceMinutes of [
        { ownSourceResourceCds: ['021'], values: [] },
        { ownSourceResourceCds: [], values: [{ resourceCd: '021', fhincd: 'P-001', perUnitMinutes: 10, setupMinutes: 20 }] }
      ]) {
        for (const minutes of [original, 0]) {
          const input = buildInput(pieces, 10, 20, minutes);
          input.resourceMinutes = resourceMinutes;
          const items = projectGrindingPlanningBoard(input).items;
          expect(items).toHaveLength(pieces.length);
          for (const item of items) {
            expect(item.requiredMinutesSource).toBe('original');
            if (minutes === 0) {
              expect(item.requiredMinutes).toBeNull();
            } else {
              expect(item.requiredMinutes).not.toBeNull();
              expect(item.requiredMinutes).toBeCloseTo(minutes * item.quantity! / quantity, 8);
            }
          }
          if (minutes > 0) {
            expect(Math.abs(items.reduce((sum, item) => sum + item.requiredMinutes!, 0) - minutes))
              .toBeLessThanOrEqual(1e-9 * Math.max(1, minutes));
          }
        }
      }
    }), { numRuns: 1000 });
  });

  it('charges own unit minutes for all quantities and setup only at minimum position regardless of completion', () => {
    fc.assert(fc.property(parts, fc.integer({ min: 0, max: 60000 }), fc.integer({ min: 1, max: 60000 }),
      (pieces, unitHundredths, setupHundredths) => {
        const unit = unitHundredths / 100;
        const setup = setupHundredths / 100;
        const before = projectGrindingPlanningBoard(buildInput(pieces, unit, setup)).items;
        const after = projectGrindingPlanningBoard(buildInput(pieces.map((p) => ({ ...p, isCompleted: !p.isCompleted })), unit, setup)).items;
        const first = Math.min(...pieces.map((p) => p.position));
        const expected = unit * pieces.reduce((sum, p) => sum + p.quantity, 0) + setup;
        for (const items of [before, after]) {
          expect(items).toHaveLength(pieces.length);
          expect(Math.abs(items.reduce((sum, item) => sum + item.requiredMinutes!, 0) - expected))
            .toBeLessThanOrEqual(1e-9 * Math.max(1, expected));
          for (const item of items) {
            const expectedSetup = item.piecePosition === first ? setup : 0;
            expect(item.requiredMinutesSource).toBe('own');
            expect(item.setupMinutes).toBe(expectedSetup);
            expect(item.requiredMinutes).toBeCloseTo(unit * item.quantity! + expectedSetup, 8);
            const counterpart = after.find((other) => other.pieceId === item.pieceId)!;
            expect(counterpart.requiredMinutes).toBe(item.requiredMinutes);
          }
        }
        for (const item of before) {
          expect(after.find((other) => other.pieceId === item.pieceId)!.isCompleted).toBe(!item.isCompleted);
        }
      }), { numRuns: 1000 });
  });
});

function frozenCopy<T>(value: T): T {
  function freeze(entry: unknown) {
    if (!entry || typeof entry !== 'object' || Object.isFrozen(entry)) return;
    Object.freeze(entry);
    for (const child of entry instanceof Map ? entry.values() : Object.values(entry)) freeze(child);
  }
  const copy = structuredClone(value);
  freeze(copy);
  return copy;
}

function reuseInput(quantity: number, minutes: number) {
  const input = buildInput([{ position: 1, quantity, isCompleted: false },
    { position: 2, quantity: 1, isCompleted: false }], minutes, 2);
  const row = input.rows[0]!;
  const other = { ...row, id: 'other', rowData: { ...row.rowData as object, FSEIBAN: 'S-002' } };
  const detail = { ...input.details.get(row.id)!, excelDueDate: stamp,
    orderSupplements: [{ plannedQuantity: quantity + 1, plannedEndDate: new Date('2026-09-15') }] };
  const [key, set] = [...input.pieceSets!][0]!;
  set.pieces[0]!.opSplits = [{ fromOpNo: 3, sourceResourceCd: '021' }];
  input.rows = [row, other];
  input.details = new Map([[row.id, detail], [other.id, detail]]);
  input.seibanOrder = ['S-001', 'S-002'];
  input.resourceCapacity = { dailyHoursByResource: {}, runsThroughBreaksResources: [], unitSplitEnabledByResource: { '021': true } };
  input.includeMovePreviewMinutes = true;
  return { input, row, other, key, set, detail };
}

describe('planning payload reuse', () => {
  it('matches a fresh projection after isolated changes and retains unaffected bars', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 100 }), fc.integer({ min: 1, max: 50 }), fc.boolean(),
      (quantity, minutes, reverse) => {
        const { input, row, other, key, set, detail } = reuseInput(quantity, minutes);
        const cache = new ProjectionCache();
        const project = (params: GrindingPlanningBoardProjectionInput) => projectGrindingPlanningBoard({ ...params, cache });
        const first = project(input);
        const original = frozenCopy(first);
        const again = project({ ...input, resourceMinutes: { ...input.resourceMinutes!,
          values: input.resourceMinutes!.values.map(value => ({ ...value })) },
          resourceCapacity: { ...input.resourceCapacity!, unitSplitEnabledByResource: { '021': true } } });
        expect(first.items).toHaveLength(4);
        first.items.forEach((item, index) => expect(again.items[index]).toBe(item));
        const stable = first.items.find(item => item.sourceRowId === other.id)!;
        const compare = (params: GrindingPlanningBoardProjectionInput) => {
          const result = project(params);
          expect(result).toEqual(projectGrindingPlanningBoard(params));
          expect(first).toEqual(original);
          return result;
        };
        const ids = [buildGrindingPlanningBoardRowItemId(row.rowData), 'piece:p0', 'pieceops:p0:3'];
        for (const id of reverse ? ids.reverse() : ids) {
          for (const version of [1, 2, 0]) {
            const overrides = version ? new Map([[id, { version, alternateRank: quantity + version,
              overrideDueDate: null, overrideResourceCd: '022' }]]) : new Map();
            const result = compare({ ...input, overrides });
            expect(result.items.find(item => item.sourceRowId === other.id)).toBe(stable);
          }
        }
        const progress = { rowId: row.id, fseiban: 'S-001', productNo: '10', fhincd: 'P-001', isCompleted: false };
        const changes: Partial<GrindingPlanningBoardProjectionInput>[] = [
          { rows: [{ ...row, rowData: { ...row.rowData as object, FHINMEI: 'changed' } }, other] },
          { details: new Map(input.details).set(row.id, { ...detail, excelDueDate: null }) },
          { pieceSets: new Map([[key, { ...set, version: 2 }]]) },
          { pieceSets: new Map([[key, { ...set, pieces: [{ ...set.pieces[0]!, opSplits: [] }] }]]) },
          { progressRows: [{ ...progress, isCompleted: true }] },
          { progressRows: [progress, { ...progress, rowId: 'extra' }] },
          { ranks: { rows: new Map([[row.id, { resourceCd: '021', orderNumber: quantity }]]) } },
          { machineNameBySeiban: new Map([['S-001', 'machine']]) },
          { resourceMinutes: { ...input.resourceMinutes!, values: [{ ...input.resourceMinutes!.values[0]!, perUnitMinutes: minutes + 1 }] } },
          { resourceCapacity: { ...input.resourceCapacity!, unitSplitEnabledByResource: { '021': false } } },
          { isResourceInCategory: () => false }, { category: 'cutting' }, { dueSource: 'scaw' },
          { placementOnly: true }, { includePieces: false }, { includeMovePreviewMinutes: false },
          { selectedFseibans: new Set(['S-001']) }, { seibanOrder: [...input.seibanOrder].reverse() }
        ];
        for (const change of changes) {
          const before = project(input);
          const changed = compare({ ...input, ...change });
          if (change.category || change.resourceCapacity || change.resourceMinutes || change.dueSource) {
            expect(changed.items.find(item => item.sourceRowId === other.id)).not.toBe(before.items.find(item => item.sourceRowId === other.id));
          }
          const copy = frozenCopy(changed);
          compare(input);
          expect(changed).toEqual(copy);
        }
      }), { numRuns: 12 });
  });

  it('updates the last source range on a different row and restores the fallback when absent', () => {
    fc.assert(fc.property(fc.integer({ min: 4, max: 30 }), fromOpNo => {
      const { input, other, set, key } = reuseInput(1, 5);
      const cache = new ProjectionCache();
      const otherKey = sessakuPieceKeyFromRow(other.rowData);
      const linked = { ...set, ...otherKey, id: 'linked', sourcePieceSetId: set.id,
        pieces: [{ ...set.pieces[1]!, pieceSetId: 'linked', id: 'later', sourcePieceId: 'p0' }] };
      const sets = new Map([[encodeSessakuPieceKey(otherKey), linked], [key, set]]);
      const params = { ...input, pieceSets: sets };
      const initial = projectGrindingPlanningBoard({ ...params, cache });
      const copy = frozenCopy(initial);
      sets.set(key, { ...set, pieces: [{ ...set.pieces[0]!, opSplits: [{ fromOpNo, sourceResourceCd: '021' }] }] });
      expect(projectGrindingPlanningBoard({ ...params, cache })).toEqual(projectGrindingPlanningBoard(params));
      sets.delete(key);
      expect(projectGrindingPlanningBoard({ ...params, cache })).toEqual(projectGrindingPlanningBoard(params));
      expect(initial).toEqual(copy);
    }), { numRuns: 5 });
  });

  it('keeps prior pages intact across mount, completion, blink and scope changes', async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 99 }), fc.boolean(), async (palletNo, reverse) => {
      const { input, row, other, detail } = reuseInput(2, 5);
      const caches = new Map<string, { main: ProjectionCache; pair: ProjectionCache }>();
      const updatedAt = new Date(stamp.getTime());
      const process = { seibanOrder: [...input.seibanOrder], uncheckedFseibans: [], alternatePartKeys: [] };
      const policy = { grindingResourceCds: [], cuttingExcludedResourceCds: [] };
      const source = { rows: [...input.rows], details: new Map(input.details), pieceSets: new Map(input.pieceSets),
        baseWhere: Prisma.empty, generationToken: 'generation', progressRows: [] };
      const resourceMinutes = input.resourceMinutes!;
      const mount = { sourceRowId: row.id, itemKey: buildGrindingPlanningBoardRowItemId(row.rowData),
        siteKey: 'A', resourceCd: '021', countingStartedAt: stamp, palletNo };
      const blink = { sourceRowId: other.id, itemKey: buildGrindingPlanningBoardRowItemId(other.rowData), createdAt: stamp };
      const read = async (marked: boolean, siteKey: string, category: 'cutting' | 'all', sendai: boolean, reuse: boolean) => {
        const client = {
          productionScheduleGrindingPlanningBoardMount: { findMany: async () => marked ? [mount] : [] },
          $queryRaw: async () => marked ? [blink] : []
        } as unknown as Prisma.TransactionClient;
        const state = { ...process, id: 'state', siteKey, version: 1, processStates: { grinding: process, cutting: process } };
        const sendaiResourceCds = new Set(sendai ? ['021'] : []);
        const key = JSON.stringify([siteKey, category, sendai]);
        const cache = caches.get(key) ?? { main: new ProjectionCache(), pair: new ProjectionCache() };
        if (reuse) caches.set(key, cache);
        const board = await projectCurrentBoard({ siteKey, client, state, source, category, view: 'resource',
          plantScope: planningPlantScope(sendaiResourceCds, sendai ? 'sendai' : 'mishima'), resourceMinutes,
          saved: { state, policy, resourceMinutes, sendaiResourceCds, overrides: new Map(), ranks: input.ranks }
        }, reuse ? cache : undefined);
        const plain = new WeakMap<(typeof board.items)[number], (typeof board.items)[number]>();
        await attachPlanningBoardCompletionBlinks(client, board.items, board.items, plain);
        const completed = board.items.find(item => item.sourceRowId === other.id)!;
        const mounted = board.items.find(item => item.sourceRowId === row.id)!;
        expect(mounted.mountedPalletNo).toBe(marked ? palletNo : undefined);
        expect(mounted.countingStartedAt).toBe(marked && siteKey === 'A' ? stamp.toISOString() : undefined);
        expect(completed.completedAt).toBe(completed.isCompleted ? updatedAt.toISOString() : undefined);
        expect(completed.completionBlinking).toBe(marked && completed.isCompleted ? true : undefined);
        if (completed.completionBlinking) expect(plain.get(completed)!.completionBlinking).toBeUndefined();
        return board;
      };
      const history: Array<Awaited<ReturnType<typeof read>>> = [];
      const snapshots: typeof history = [];
      for (const marked of [reverse, !reverse, reverse]) {
        source.details.set(other.id, { ...detail, productionScheduleProgress: { isCompleted: true, updatedAt: stamp } });
        const previous = await read(!marked, 'A', 'all', false, true);
        const snapshot = frozenCopy(previous);
        let last: typeof previous | undefined;
        for (const [site, category, sendai] of [['A', 'all', false], ['B', 'all', false], ['B', 'cutting', false],
          ['B', 'cutting', true], ['A', 'all', false]] as const) {
          const board = await read(marked, site, category, sendai, true);
          expect(board).toEqual(await read(marked, site, category, sendai, false));
          const repeated = await read(marked, site, category, sendai, true);
          board.items.forEach((item, index) => expect(repeated.items[index]).toBe(item));
          board.pairPieces?.forEach((item, index) => expect(repeated.pairPieces?.[index]).toBe(item));
          if (last) expect(board.items[0]).not.toBe(last.items[0]);
          last = board;
          expect(previous).toEqual(snapshot);
          history.push(board);
          snapshots.push(frozenCopy(board));
        }
        source.details.set(other.id, detail);
        expect(await read(false, 'A', 'all', false, true)).toEqual(await read(false, 'A', 'all', false, false));
        expect(history).toEqual(snapshots);
      }
      source.details.set(other.id, { ...detail, productionScheduleProgress: { isCompleted: true, updatedAt } });
      const atSite = async (site: string) => (await read(false, site, 'all', false, true)).items
        .find(item => item.sourceRowId === other.id)!;
      const a = await atSite('A');
      const b = await atSite('B');
      expect(a).not.toBe(b);
      expect(await atSite('A')).toBe(a);
      expect(await atSite('B')).toBe(b);
      const rows = caches.get(JSON.stringify(['A', 'all', false]))!.main.prepare({
        ...input, category: 'all', includePieces: undefined, resourceCapacity: undefined
      });
      expect(rows.get(other)?.items[0]).toBe(a);
      updatedAt.setTime(stamp.getTime() + 1000);
      const changed = await atSite('A');
      expect(changed).not.toBe(a);
      expect(changed.completedAt).toBe(updatedAt.toISOString());
      expect(a.completedAt).toBe(stamp.toISOString());
    }), { numRuns: 4 });
  });
});

it('shares equal cutting and all bars and keeps category-specific inputs independent', () => {
  const input = buildInput([{ position: 1, quantity: 2, isCompleted: false }], 5, 1);
  const cache = new ProjectionCache();
  const project = (category: 'cutting' | 'all', resource = '022') => projectGrindingPlanningBoard({
    ...input, cache, category, resourceMinutes: structuredClone(input.resourceMinutes),
    pieceSets: structuredClone(input.pieceSets), details: structuredClone(input.details),
    overrides: new Map([['piece:p0', { version: 1, overrideResourceCd: resource, overrideDueDate: null, alternateRank: null }]])
  }).items[0]!;
  const cutting = project('cutting');
  expect(cutting.effectiveResourceCd).toBe('022');
  expect(project('all')).toBe(cutting);
  const moved = project('all', '305');
  expect(moved).not.toBe(cutting);
  expect(moved.effectiveResourceCd).toBe('305');
  expect(project('cutting')).toBe(cutting);
  expect(project('all', '305')).toBe(moved);
  expect(project('all')).toBe(cutting);
});
