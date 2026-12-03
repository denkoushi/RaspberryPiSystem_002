import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { createAssemblyArrivalCache, selectAssemblySchedule, summarizeAssemblyPurchases } from '../assembly-arrival-status.service.js';

vi.mock('../../../lib/prisma.js', () => ({ prisma: {} }));
vi.mock('../../production-schedule/leaderboard/leaderboard-shell-rank-join.sql.js', () => ({
  buildLeaderboardShellRankJoinContext: vi.fn()
}));

const purchase = {
  purchasePartCodeMatchKey: 'MD01',
  purchasePartCodeRaw: 'MD01',
  purchasePartName: '部品１２',
  purchaseStatus: 'C',
  sourceUpdatedAt: null
};

describe('summarizeAssemblyPurchases', () => {
  it('groups by match key and takes the worst known status, any material flag and newest update', () => {
    const result = summarizeAssemblyPurchases([
      purchase,
      { ...purchase, purchaseStatus: 'R', sourceUpdatedAt: new Date('2026-11-30T11:00:00Z') },
      { ...purchase, purchaseStatus: 'P' },
      { ...purchase, purchaseStatus: 'S' },
      { ...purchase, purchasePartCodeRaw: 'MD01-002', purchaseStatus: 'X', sourceUpdatedAt: new Date('2026-12-01T16:00:00Z') },
      { ...purchase, purchaseStatus: null },
      { ...purchase, purchasePartCodeMatchKey: 'MD02', purchasePartCodeRaw: 'MD02' },
      { ...purchase, purchasePartCodeMatchKey: 'MD03', purchasePartCodeRaw: 'MD03', purchaseStatus: 'S' },
      { ...purchase, purchasePartCodeMatchKey: 'MD04', purchasePartCodeRaw: 'MD04', purchaseStatus: 'R' }
    ]);

    expect(result).toEqual({
      counts: { received: 1, partial: 1, ordered: 1, unordered: 1 },
      total: 4,
      parts: [
        { code: 'MD01', name: '部品12', status: 'unordered', isMaterial: true, updatedAt: '2026-12-02' },
        { code: 'MD02', name: '部品12', status: 'received', isMaterial: false, updatedAt: null },
        { code: 'MD03', name: '部品12', status: 'partial', isMaterial: false, updatedAt: null },
        { code: 'MD04', name: '部品12', status: 'ordered', isMaterial: false, updatedAt: null }
      ]
    });
  });

  it('omits parts whose purchase rows have no usable status', () => {
    expect(summarizeAssemblyPurchases([
      { ...purchase, purchaseStatus: 'X' },
      { ...purchase, purchaseStatus: null }
    ])).toEqual({ counts: { received: 0, partial: 0, ordered: 0, unordered: 0 }, total: 0, parts: [] });
  });

  it('counts each known-status match key once regardless of purchase row duplication', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.integer({ min: 1, max: 12 }), fc.constantFrom('C', 'S', 'R', 'O'))), values => {
      const rows = values.map(([code, purchaseStatus]) => ({
        ...purchase,
        purchasePartCodeMatchKey: String(code),
        purchaseStatus
      }));
      const summarized = summarizeAssemblyPurchases(rows);
      expect(summarized.total).toBe(new Set(values.map(([code]) => code)).size);
      expect(Object.values(summarized.counts).reduce((sum, count) => sum + count, 0)).toBe(summarized.total);
      expect(summarizeAssemblyPurchases([...rows, ...rows])).toEqual(summarized);
    }));
  });
});

describe('selectAssemblySchedule', () => {
  it('uses manual order first and product number next, and excludes completed rows', () => {
    const row = { resourceCd: 'KUMITATE2', machineName: '組立品', isCompleted: false, orderNumber: null } as const;
    const boards = selectAssemblySchedule([
      { ...row, fseiban: 'A003' },
      { ...row, fseiban: 'A005', orderNumber: 2 },
      { ...row, fseiban: 'A000', orderNumber: 1, isCompleted: true },
      { ...row, fseiban: 'A001' },
      { ...row, fseiban: 'A004', orderNumber: 8 },
      { ...row, fseiban: 'A005', orderNumber: 1, isCompleted: true, machineName: '完了行' },
      { ...row, fseiban: 'A005', machineName: '割当なし' },
      { ...row, fseiban: 'A005', resourceCd: 'KUMITATE1' }
    ]);

    expect([...boards.KUMITATE2.keys()]).toEqual(['A005', 'A004', 'A001', 'A003']);
    expect(boards.KUMITATE2.get('A005')).toMatchObject({ orderNumber: 2, machineName: '組立品' });
    expect([...boards.KUMITATE1.keys()]).toEqual(['A005']);
  });
});

describe('createAssemblyArrivalCache', () => {
  it('1分以内は覚えた結果を返し、古ければ古い結果を返しながら裏で取り直す', async () => {
    let clock = 0;
    let version = 0;
    const load = vi.fn(async () => ({ asOfDate: `v${++version}`, boards: { KUMITATE2: [], KUMITATE1: [] } }));
    const get = createAssemblyArrivalCache(load, () => clock);

    const [a, b] = await Promise.all([get('L'), get('L')]);
    expect([a.asOfDate, b.asOfDate, load.mock.calls.length]).toEqual(['v1', 'v1', 1]);
    clock = 60_000;
    expect((await get('L')).asOfDate).toBe('v1');
    expect(load).toHaveBeenCalledTimes(1);
    clock = 60_001;
    expect((await get('L')).asOfDate).toBe('v1');
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await Promise.resolve();
    expect((await get('L')).asOfDate).toBe('v2');
  });

  it('初回の取得が失敗したら覚えずに次の呼び出しで取り直す', async () => {
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('db'))
      .mockResolvedValueOnce({ asOfDate: 'ok', boards: { KUMITATE2: [], KUMITATE1: [] } });
    const get = createAssemblyArrivalCache(load, () => 0);
    await expect(get('L')).rejects.toThrow('db');
    expect((await get('L')).asOfDate).toBe('ok');
  });
});
