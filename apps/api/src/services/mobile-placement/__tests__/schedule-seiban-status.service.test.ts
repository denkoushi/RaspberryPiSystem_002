import { Prisma } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), query: vi.fn(), partsQuery: vi.fn(), execute: vi.fn(), machineNames: vi.fn(), kinds: vi.fn() }));
vi.mock('../../production-schedule/d-schedule-minutes/kind-membership.js', () => ({ listDScheduleMinutesKinds: mocks.kinds }));
vi.mock('../../production-schedule/seiban-machine-display-names.service.js', () => ({ resolveSeibanMachineDisplayNamesBatched: mocks.machineNames }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { productionScheduleDScheduleMinutes: { findMany: mocks.findMany }, $queryRaw: mocks.query,
  $transaction: (run: (tx: unknown) => unknown) => run({ $executeRaw: mocks.execute, $queryRaw: (...args: unknown[]) => { mocks.partsQuery(...args); return mocks.query(...args); } }) } }));
import { getScheduleSeiban, listHaizenUnplacedParts, listScheduleSeibans } from '../schedule-seiban-status.service.js';

const schedule = (fseiban: string, extra = {}) => ({ fseiban, isAlias: false, aliasOf: null, partsCompleteDate: new Date('2026-11-05'),
  surfaceSendOutDates: [{ date: '2026-11-04' }, { date: '2026-11-02' }], outsourceMarks: ['X', 'Y'], memo: 'memo', ...extra });
const part = (productNo: string, extra = {}) => ({ productNo, fseiban: 'BA1', fhincd: 'MD1-001', fhinmei: '部品', completed: false, ...extra });
const placement = (productNo: string, shelfCodeRaw: string, extra = {}) => ({ manufacturingOrderBarcodeRaw: productNo, shelfCodeRaw, slipKind: 'manufacturing_order', updatedAt: new Date(), scheduleSnapshot: null, ...extra });
function batch(parts: unknown[], records: unknown[] = [], branches: unknown[] = [], haizen: unknown[] = [], shelves: unknown[] = []) {
  mocks.query.mockResolvedValueOnce(parts).mockResolvedValueOnce(records).mockResolvedValueOnce(branches).mockResolvedValueOnce(haizen).mockResolvedValueOnce(shelves);
}
beforeEach(() => { vi.resetAllMocks(); mocks.kinds.mockResolvedValue(new Map()); mocks.findMany.mockResolvedValue([schedule('BA1')]); mocks.query.mockResolvedValue([]); mocks.machineNames.mockResolvedValue({ machineNames: { BA1: '機種', BA3: '機種名未登録' } }); });

describe('schedule seiban status', () => {
  it('includes aliases, completion precedence, verified without shelf, purchases and Zero2W in fixed batches', async () => {
    mocks.findMany.mockResolvedValue([schedule('BA1'), schedule('BA2', { isAlias: true, aliasOf: 'BA1' })]);
    batch([part('1', { completed: true }), part('2'), part('3', { fseiban: 'BA2' }), part('4', { fhincd: 'MD9(A)-001' }), part('5')],
      [{ transferOrderBarcodeRaw: '　1 ' }, { transferOrderBarcodeRaw: ' 2　' }],
      [placement('1', 'old'), placement('purchase:9', 'purchase-shelf', { slipKind: 'purchase_order', scheduleSnapshot: { FSEIBAN: 'BA1', FHINCD: 'MD9-002' } })],
      [placement('　3 ', 'zero-shelf')], [{ shelfCodeRaw: 'zero-shelf', displayLabel: '棚名' }]);
    const result = await getScheduleSeiban('BA1');
    expect(result).toMatchObject({ fseiban: 'BA1', aliasFseibans: ['BA2'], partsCompleteDate: '2026-11-05', sendOutDate: '2026-11-02', machineName: '機種', counts: { done: 1, verified: 1, shelf: 2, pending: 1 } });
    expect(result?.parts.map(row => row.state)).toEqual(['done', 'verified', 'shelf', 'shelf', 'pending']);
    expect(result?.parts[2]).toMatchObject({ shelfLabel: '棚名', shelfCodeRaw: 'zero-shelf' });
    expect(result?.parts[3]).toMatchObject({ shelfLabel: 'purchase-shelf' });
    expect(mocks.query).toHaveBeenCalledTimes(5);
    const [strings, ...values] = mocks.query.mock.calls[0];
    const sql = Prisma.sql(strings, ...values);
    expect(sql.text).toContain('bool_and((COALESCE("p"."isCompleted", FALSE) OR COALESCE("ext"."isExternallyCompleted", FALSE)))');
    expect(sql.text).toContain("GROUP BY r.\"rowData\"->>'ProductNo'");
    expect(sql.values).toContainEqual(['BA1', 'BA2']);
    expect(sql.text).toContain('NOT EXISTS (');
    expect(mocks.machineNames).toHaveBeenCalledWith(['BA1']);
    expect(mocks.execute.mock.calls.map(([sqlText]) => sqlText.join(''))).toEqual(['SET LOCAL jit = off']);
    expect(mocks.partsQuery.mock.calls).toEqual([mocks.query.mock.calls[0]]);
    expect(mocks.execute.mock.invocationCallOrder[0]).toBeLessThan(mocks.partsQuery.mock.invocationCallOrder[0]);
  });
  it('returns only unplaced unfinished parts under their parent seiban, including aliases and null dates', async () => {
    mocks.findMany.mockResolvedValue([schedule('BA1'), schedule('ALIAS', { isAlias: true, aliasOf: 'BA1' }), schedule('BA3', { partsCompleteDate: null })]);
    batch([part('done', { completed: true }), part('shelf'), part('verified', { fseiban: 'ALIAS' }), part('pending'), part('undated', { fseiban: 'BA3' })],
      [{ transferOrderBarcodeRaw: ' verified　' }], [placement('shelf', 'S1')]);
    expect(await listHaizenUnplacedParts()).toEqual([
      { fseiban: 'BA1', productNo: 'verified', fhincd: 'MD1-001', fhinmei: '部品', verified: true, machineName: '機種', dueDate: '2026-11-05' },
      { fseiban: 'BA1', productNo: 'pending', fhincd: 'MD1-001', fhinmei: '部品', verified: false, machineName: '機種', dueDate: '2026-11-05' },
      { fseiban: 'BA3', productNo: 'undated', fhincd: 'MD1-001', fhinmei: '部品', verified: false, machineName: null, dueDate: null }
    ]);
  });
  it('excludes all completed and zero-part seibans, with null dates ordered last by the database', async () => {
    mocks.findMany.mockResolvedValue([schedule('BA1'), schedule('BA2'), schedule('BA3', { partsCompleteDate: null }), schedule('BA4')]);
    batch([part('1', { completed: true }), part('2', { fseiban: 'BA2' }), part('3', { fseiban: 'BA3' })]);
    const listed = (await listScheduleSeibans()).seibans;
    expect(listed.map(row => row.fseiban)).toEqual(['BA2', 'BA3']);
    expect(listed[1]?.machineName).toBeNull();
    expect(mocks.findMany.mock.calls[0][0].orderBy[0]).toEqual({ partsCompleteDate: { sort: 'asc', nulls: 'last' } });
  });
  it('never discovers a seiban outside Excel and returns null for unknown detail', async () => {
    mocks.findMany.mockResolvedValue([]);
    expect(await listScheduleSeibans()).toEqual({ seibans: [], truncated: false });
    expect(await getScheduleSeiban('unknown')).toBeNull();
    expect(mocks.query).not.toHaveBeenCalled();
  });
  it('limits the active list to 200 and reports truncation, without exposing parts', async () => {
    mocks.findMany.mockResolvedValue(Array.from({ length: 201 }, (_, i) => schedule(`BA${i}`)));
    batch(Array.from({ length: 201 }, (_, i) => part(`${i}`, { fseiban: `BA${i}` })));
    const result = await listScheduleSeibans();
    expect(result.seibans).toHaveLength(200); expect(result.truncated).toBe(true);
    expect(result.seibans[0]).not.toHaveProperty('parts');
  });
  it('chooses the latest shelf across manufacturing and purchase placements', async () => {
    batch([part('1')], [], [
      placement('1', 'old', { updatedAt: new Date('2026-11-01') }),
      placement('purchase:9', 'new', { updatedAt: new Date('2026-11-02'), slipKind: 'purchase_order', scheduleSnapshot: { FSEIBAN: 'BA1', FHINCD: 'MD1-002' } })
    ]);
    expect((await getScheduleSeiban('BA1'))?.parts[0].shelfCodeRaw).toBe('new');
  });
  it('uses only purchases with the same seiban and normalized part code', async () => {
    batch([part('1')], [], [placement('purchase:9', 'wrong', { slipKind: 'purchase_order', scheduleSnapshot: { FSEIBAN: 'OTHER', FHINCD: 'MD1-002' } })]);
    expect((await getScheduleSeiban('BA1'))?.parts[0].state).toBe('pending');
  });
});

afterEach(() => vi.useRealTimers());

describe('schedule list filters', () => {
  it.each([['general', ['INTERNAL', 'DUAL', 'UNKNOWN']], ['dCompany', ['D_COMPANY', 'DUAL', 'UNKNOWN']]] as const)('filters %s and retains unknown and dual memberships', async (source, expected) => {
    mocks.kinds.mockResolvedValue(new Map([['INTERNAL', ['INTERNAL']], ['D_COMPANY', ['D_COMPANY']], ['DUAL', ['INTERNAL', 'D_COMPANY']]]));
    mocks.findMany.mockResolvedValue(['INTERNAL', 'D_COMPANY', 'DUAL', 'UNKNOWN'].map(f => schedule(f)));
    batch(expected.map(f => part(f, { fseiban: f })));
    const result = await listScheduleSeibans({ source, range: 'all' });
    expect(result.seibans.map(row => row.fseiban)).toEqual(expected);
    expect(mocks.machineNames).toHaveBeenCalledWith(expected);
  });
  it.each([
    ['aroundMonth', ['2026-10-12', '2026-12-12']],
    ['excludeOlderThanHalfYear', ['2026-05-12', '2026-10-11', '2026-10-12', '2026-12-12', '2026-12-13', null]]
  ] as const)('filters %s inclusively using the JST calendar day and handles missing dates', async (range, expected) => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T15:01:00Z'));
    const dates = ['2026-05-11', '2026-05-12', '2026-10-11', '2026-10-12', '2026-12-12', '2026-12-13', null];
    mocks.findMany.mockResolvedValue(dates.map(d => schedule(String(d), { partsCompleteDate: d ? new Date(d) : null })));
    batch(dates.map(d => part(String(d), { fseiban: String(d) })));
    const result = await listScheduleSeibans({ source: 'both', range });
    expect(result.seibans.map(row => row.partsCompleteDate)).toEqual(expected);
    expect(mocks.machineNames).toHaveBeenCalledWith(expected.map(String));
  });
  it('clamps month boundaries and applies filters before the limit and truncation', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-03-31T03:00:00Z'));
    const excluded = Array.from({ length: 201 }, (_, i) => schedule(`OLD${i}`, { partsCompleteDate: new Date('2026-02-27') }));
    mocks.findMany.mockResolvedValue([...excluded, schedule('LOW', { partsCompleteDate: new Date('2026-02-28') }), schedule('HIGH', { partsCompleteDate: new Date('2026-04-30') })]);
    batch([part('low', { fseiban: 'LOW' }), part('high', { fseiban: 'HIGH' })]);
    const result = await listScheduleSeibans({ source: 'both', range: 'aroundMonth' });
    expect(result.seibans.map(row => row.fseiban)).toEqual(['LOW', 'HIGH']);
    expect(result.truncated).toBe(false);
    expect(mocks.machineNames).toHaveBeenCalledWith(['LOW', 'HIGH']);
  });
});
