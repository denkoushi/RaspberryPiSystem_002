vi.mock('../../../config/env/load-dotenv.js', () => ({}));
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), zero2w: vi.fn(), resolve: vi.fn(), queryRaw: vi.fn(), board: vi.fn(), search: vi.fn(), kinds: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $queryRaw: mocks.queryRaw, orderPlacementBranchState: { findMany: mocks.findMany }, haizenCurrentPlacement: { findMany: mocks.zero2w },
  productionScheduleGrindingPlanningBoardProcessState: { findUnique: mocks.board }, productionScheduleDScheduleMinutesKindMembership: { findMany: mocks.kinds } } }));
vi.mock('../../production-schedule/seiban-machine-display-names.service.js', () => ({ resolveSeibanMachineDisplayNamesBatched: mocks.resolve }));
vi.mock('../../production-schedule/production-schedule-search-state.service.js', () => ({ getProductionScheduleSearchState: mocks.search }));

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../production-schedule/constants.js';
import { getHaizenMaterialView, HAIZEN_OVERVIEW_LIMIT, listHaizenOverview } from '../haizen-overview.service.js';

const row = { id: 'branch-1', branchNo: 1, manufacturingOrderBarcodeRaw: '123', shelfCodeRaw: '西-北-01', updatedAt: new Date('2026-10-22T00:00:00Z'), scheduleSnapshot: { FSEIBAN: ' BA1S2320 ', FHINCD: 'K0381', FHINMEI: '部品' } };

beforeEach(() => { vi.clearAllMocks(); mocks.queryRaw.mockResolvedValue([]); mocks.zero2w.mockResolvedValue([]); mocks.resolve.mockResolvedValue({ machineNames: { BA1S2320: 'ＲＶ－１２Ａ' } }); });
describe('haizen material view', () => {
  it.each([['general', ['D']], ['dCompany', ['G']], ['both', []]] as const)('reads site order and board exclusions for %s', async (source, excluded) => {
    mocks.board.mockResolvedValue({ seibanOrder: [' DUPE ', 'G', 'D', 'DUPE', null] });
    mocks.kinds.mockResolvedValue([
      { fseiban: 'D', kind: 'D_COMPANY' }, { fseiban: 'G', kind: 'INTERNAL' },
      { fseiban: 'DUPE', kind: 'D_COMPANY' }, { fseiban: 'DUPE', kind: 'INTERNAL' }
    ]);
    expect(await getHaizenMaterialView('site-a', source)).toEqual({ seibanOrder: ['DUPE', 'G', 'D'], excludedFseibans: excluded });
    expect(mocks.board).toHaveBeenCalledWith({
      where: { csvDashboardId_siteKey_process: { process: 'cutting', csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: 'site-a' } }, select: { seibanOrder: true }
    });
    expect(mocks.kinds).toHaveBeenCalledTimes(source === 'both' ? 0 : 1);
    expect(mocks.search).not.toHaveBeenCalled();
  });
  it('falls back to the shared search history without a cutting row and returns no order without a site', async () => {
    mocks.board.mockResolvedValue(null);
    mocks.search.mockResolvedValue({ state: { history: [' B ', 'A', 'B'] } });
    expect(await getHaizenMaterialView('site-a', 'both')).toEqual({ seibanOrder: ['B', 'A'], excludedFseibans: [] });
    expect(await getHaizenMaterialView(null, 'both')).toEqual({ seibanOrder: [], excludedFseibans: [] });
    expect(mocks.board).toHaveBeenCalledTimes(1);
    expect(mocks.search).toHaveBeenCalledExactlyOnceWith('shared');
  });
});
describe('haizen overview', () => {
  it('returns each current branch with snapshot fields and batched machine names', async () => {
    mocks.findMany.mockResolvedValue([row, { ...row, id: 'branch-2', branchNo: 2, shelfCodeRaw: '東-南-02' }]);
    const result = await listHaizenOverview();
    expect(result.truncated).toBe(false);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({ fseiban: 'BA1S2320', fhincd: 'K0381', fhinmei: '部品', machineName: 'ＲＶ－１２Ａ', updatedAt: '2026-10-22T00:00:00.000Z' });
    expect(result.rows[1]).toMatchObject({ branchNo: 2, shelfCodeRaw: '東-南-02' });
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
    expect(mocks.resolve).toHaveBeenCalledWith(['BA1S2320', 'BA1S2320']);
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] }));
  });
  it('merges both sources newest first, retaining source identity for colliding ids', async () => {
    mocks.findMany.mockResolvedValue([row]);
    mocks.zero2w.mockResolvedValue([{ ...row, branchNo: undefined, updatedAt: new Date('2026-10-23T00:00:00Z') }]);
    const result = await listHaizenOverview();
    expect(result.truncated).toBe(false);
    expect(result.rows).toEqual([
      expect.objectContaining({ id: row.id, source: 'zero2w', branchNo: null, fseiban: 'BA1S2320', fhincd: 'K0381', fhinmei: '部品', machineName: 'ＲＶ－１２Ａ', updatedAt: '2026-10-23T00:00:00.000Z' }),
      expect.objectContaining({ id: row.id, source: 'branch', branchNo: 1 })
    ]);
    expect(mocks.zero2w).toHaveBeenCalledWith(expect.objectContaining({ orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }] }));
  });
  it.each([HAIZEN_OVERVIEW_LIMIT, HAIZEN_OVERVIEW_LIMIT + 1])('applies the limit to %i combined rows', async count => {
    mocks.findMany.mockResolvedValue(Array.from({ length: count - 1 }, (_, id) => ({ ...row, id: String(id) })));
    mocks.zero2w.mockResolvedValue([{ ...row, updatedAt: new Date('2026-10-23T00:00:00Z') }]);
    const result = await listHaizenOverview();
    expect(result.rows).toHaveLength(HAIZEN_OVERVIEW_LIMIT);
    expect(result.rows[0].source).toBe('zero2w');
    expect(result.truncated).toBe(count > HAIZEN_OVERVIEW_LIMIT);
  });
  it('returns Zero2W placements without any Android branches', async () => {
    mocks.findMany.mockResolvedValue([]);
    mocks.zero2w.mockResolvedValue([{ ...row, scheduleSnapshot: null }]);
    expect(await listHaizenOverview()).toEqual({ rows: [expect.objectContaining({ source: 'zero2w', branchNo: null, fseiban: null, machineName: null })], truncated: false });
  });
  it('tolerates missing and malformed snapshot values', async () => {
    mocks.findMany.mockResolvedValue([null, [], 'invalid', { FSEIBAN: 42, FHINCD: ' ', FHINMEI: {} }].map((scheduleSnapshot, id) => ({ ...row, id: String(id), scheduleSnapshot })));
    const result = await listHaizenOverview();
    expect(result.rows.every(value => value.fseiban === null && value.fhincd === null && value.fhinmei === null && value.machineName === null)).toBe(true);
    expect(mocks.resolve).toHaveBeenCalledWith([]);
  });
  it.each([HAIZEN_OVERVIEW_LIMIT, HAIZEN_OVERVIEW_LIMIT + 1])('caps %i rows and reports actual truncation', async count => {
    mocks.findMany.mockResolvedValue(Array.from({ length: count }, (_, id) => ({ ...row, id: String(id) })));
    const result = await listHaizenOverview();
    expect(result.rows).toHaveLength(HAIZEN_OVERVIEW_LIMIT);
    expect(result.truncated).toBe(count > HAIZEN_OVERVIEW_LIMIT);
  });
  it('fills the active limit and computes truncation after excluding completed rows', async () => {
    mocks.findMany.mockResolvedValue([
      ...Array.from({ length: HAIZEN_OVERVIEW_LIMIT }, (_, id) => ({ ...row, id: `done-${id}`, manufacturingOrderBarcodeRaw: 'done' })),
      ...Array.from({ length: HAIZEN_OVERVIEW_LIMIT }, (_, id) => ({ ...row, id: `active-${id}` })),
    ]);
    mocks.queryRaw.mockImplementation(async (sql: TemplateStringsArray) => sql.join('').includes('mobile_slip_verify_records') ? [] : [{ productNo: 'done' }]);
    const result = await listHaizenOverview();
    expect(result.rows).toHaveLength(HAIZEN_OVERVIEW_LIMIT);
    expect(result.rows.every(row => row.id.startsWith('active-'))).toBe(true);
    expect(result.truncated).toBe(false);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(3);
  });
  it('batches Excel dates once by snapshot seiban, including aliases and missing rows', async () => {
    const seibans = ['BA1S2320', '(BA1S2320)', 'MISSING'];
    mocks.findMany.mockResolvedValue(seibans.map((fseiban, id) => ({ ...row, id: String(id), scheduleSnapshot: { FSEIBAN: fseiban } })));
    mocks.queryRaw.mockImplementation(async (sql: TemplateStringsArray) => sql.join('').includes('ProductionScheduleDScheduleMinutes') ? [
      { fseiban: seibans[0], partsCompleteDate: new Date('2026-11-07T00:00:00Z'), surfaceSendOutDates: [{ date: '2026-11-10', label: '★', note: '' }, { date: '2026-11-08', label: '', note: '' }, { date: 'invalid' }] },
      { fseiban: seibans[1], isAlias: true, aliasOf: seibans[0], partsCompleteDate: new Date('2026-11-07T00:00:00Z'), surfaceSendOutDates: [{ date: '2026-11-08', label: '', note: '' }] }
    ] : []);
    const result = await listHaizenOverview();
    expect(result.rows.map(({ dueDate, sendOutDate }) => ({ dueDate, sendOutDate }))).toEqual([
      { dueDate: '2026-11-07', sendOutDate: '2026-11-08' },
      { dueDate: '2026-11-07', sendOutDate: '2026-11-08' },
      { dueDate: null, sendOutDate: null }
    ]);
    const calls = mocks.queryRaw.mock.calls.filter(([sql]) => sql.join('').includes('ProductionScheduleDScheduleMinutes'));
    expect(calls).toHaveLength(1);
    expect(calls[0][0].join('')).toContain('ANY(');
    expect(calls[0].at(-1)).toEqual(seibans);
  });
  it('batches normalized manufacturing and purchase verification using the correct record sides', async () => {
    mocks.findMany.mockResolvedValue([
      { ...row, manufacturingOrderBarcodeRaw: '　123 \t' },
      { ...row, id: 'purchase', slipKind: 'purchase_order', manufacturingOrderBarcodeRaw: '　4501238876 ' },
      { ...row, id: 'unverified', manufacturingOrderBarcodeRaw: '4501238876' }
    ]);
    mocks.queryRaw.mockImplementation(async (sql: TemplateStringsArray) => sql.join('').includes('mobile_slip_verify_records')
      ? [{ transferOrderBarcodeRaw: ' 123　', actualOrderBarcodeRaw: ' 4501238876　' }] : []);
    const result = await listHaizenOverview();
    expect(result.rows.map(row => [row.id, row.verified])).toEqual([['branch-1', true], ['purchase', true], ['unverified', false]]);
    const calls = mocks.queryRaw.mock.calls.filter(([sql]) => sql.join('').includes('mobile_slip_verify_records'));
    expect(calls).toHaveLength(1);
    expect(calls[0][0].join('')).toContain("outcome = 'match'");
    expect(calls[0].slice(1)).toEqual([['123', '4501238876'], ['4501238876']]);
  });
  it('handles no current branches', async () => {
    mocks.findMany.mockResolvedValue([]);
    expect(await listHaizenOverview()).toEqual({ rows: [], truncated: false });
  });
});
