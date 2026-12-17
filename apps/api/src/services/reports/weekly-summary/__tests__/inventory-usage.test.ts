import { describe, expect, it, vi } from 'vitest';

import { aggregateInventoryUsage, inventoryPeriod } from '../inventory-usage.js';
import { loadInventoryUsage } from '../inventory-usage.service.js';
import { buildWeeklySummaryJson } from '../weekly-summary-json.js';
import { EMPTY, makePageData } from './page-fixture.js';

const db = vi.hoisted(() => ({
  inventoryItem: { findMany: vi.fn() },
  inventoryTransaction: { findMany: vi.fn(), groupBy: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../../../../lib/prisma.js', () => ({ prisma: db }));

const inPlant = { drawer: { shelf: { plant: 'mishima' } } };
const send = '2026-12-17';
const { start, end } = inventoryPeriod(send);
const compartment = (stockQuantity: number, reorderPoint: number | null) => ({
  stockQuantity, reorderPoint, labelNumber: 1, drawer: { shelf: { area: '加工 北' } },
});
const item = (id: string, stock = 10, point: number | null = null) => ({
  id, name: '工具' + id, model: '型' + id, compartments: [compartment(stock, point)],
});
const issue = (inventoryItemId: string, quantity: number, createdAt = end, machineId: string | null = null) => ({
  inventoryItemId, createdAt, delta: -quantity, reversedBy: null, machineId,
  machine: machineId ? { name: '加工機' + machineId, shortName: machineId === 'A' ? '略称' : null } : null,
});

describe('在庫の持出', () => {
  it('送付日の前日までの12週を日本時間の月曜から取る(送付日当日は含めない)', () => {
    expect(start.toISOString()).toBe('2026-09-27T15:00:00.000Z');
    expect(end.toISOString()).toBe('2026-12-16T14:59:59.999Z');
    expect(inventoryPeriod('2026-12-15').start).toEqual(start);
    // 月曜送付は前週までの12週。
    expect(inventoryPeriod('2026-12-21')).toEqual({ start, end: new Date('2026-12-20T14:59:59.999Z') });
    expect(start.getTime() - inventoryPeriod('2026-12-14').start.getTime()).toBe(7 * 86400000);
  });

  it('削除品と補充を取得せず、取消元の数量を週別・加工機別・品目別から除く', async () => {
    db.inventoryItem.findMany.mockResolvedValue([item('1'), item('2')]);
    db.inventoryTransaction.findMany.mockResolvedValue([
      issue('1', 4, start, 'A'), issue('1', 7, new Date('2026-12-13T14:59:59Z')),
      issue('1', 2, new Date('2026-12-13T15:00:00Z'), 'B'), issue('1', 1, end, 'A'),
      { ...issue('2', 15, start, 'C'), reversedBy: { id: 'cancel' } },
    ]);
    const data = await loadInventoryUsage(send);
    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { deletedAt: null, compartments: { some: inPlant } } }));
    expect(db.inventoryTransaction.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { compartment: inPlant, action: 'ISSUE', inventoryItem: { deletedAt: null }, createdAt: { gte: start, lte: end } },
    }));
    expect(data.total).toBe(14);
    expect(data.weeks.map(w => w.issued)).toEqual([4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 3]);
    expect(data.top[0]?.weekly).toEqual(data.weeks.map(w => w.issued));
    expect(data.idle).toEqual([{ name: '工具2', model: '型2', stock: 10 }]);
    expect(data.machines).toEqual([
      { name: '略称', issued: 5, unrecorded: false },
      { name: '加工機B', issued: 2, unrecorded: false },
      { name: '記録なし', issued: 7, unrecorded: true },
    ]);
  });

  it('三島に区画がある品目だけを対象に、区画と持出も三島で絞る', async () => {
    const local = { ...compartment(3, 1), plant: 'mishima' };
    const other = { ...compartment(100, 101), plant: 'sendai' };
    const items = [
      { ...item('1'), compartments: [local, other] },
      { ...item('2'), compartments: [other] },
      { ...item('3'), compartments: [] },
    ];
    const issues = [{ ...issue('1', 2), compartment: local }, { ...issue('1', 90), compartment: other }];
    db.inventoryItem.findMany.mockImplementationOnce(({ where, select }) => {
      expect(where.compartments).toEqual({ some: inPlant });
      expect(select.compartments.where).toEqual(inPlant);
      return items.filter(i => i.compartments.some(c => c.plant === where.compartments.some.drawer.shelf.plant))
        .map(i => ({ ...i, compartments: i.compartments.filter(c => c.plant === select.compartments.where.drawer.shelf.plant) }));
    });
    db.inventoryTransaction.findMany.mockImplementationOnce(({ where }) => {
      expect(where.compartment).toEqual(inPlant);
      return issues.filter(i => i.compartment.plant === where.compartment.drawer.shelf.plant);
    });
    const data = await loadInventoryUsage(send);
    expect(data).toMatchObject({ itemCount: 1, total: 2, low: [], top: [{ stock: 3 }] });
  });

  it('最終持出は三島の取消なしISSUEを前日末まで遡り、12週より前も含めて品目別に一括取得する', async () => {
    db.inventoryItem.findMany.mockResolvedValueOnce([item('1', 0, 1)]);
    db.inventoryTransaction.findMany.mockResolvedValueOnce([]);
    const history = [
      { ...issue('1', 1, new Date('2026-08-31T15:00:00Z')), action: 'ISSUE' },
      { ...issue('1', 1, end), action: 'ISSUE', reversedBy: { id: 'cancel' } },
      { ...issue('1', 1, end), action: 'RECEIVE' },
      { ...issue('1', 1, new Date(end.getTime() + 1)), action: 'ISSUE' },
    ];
    db.inventoryTransaction.groupBy.mockClear().mockImplementationOnce(({ where }) => {
      const valid = history.filter(t => t.createdAt <= where.createdAt.lte &&
        t.action === where.action && t.reversedBy === where.reversedBy);
      return [{ inventoryItemId: '1', _max: { createdAt: valid.at(-1)?.createdAt } }];
    });
    const data = await loadInventoryUsage(send);
    expect(db.inventoryTransaction.groupBy).toHaveBeenCalledTimes(1);
    expect(db.inventoryTransaction.groupBy).toHaveBeenCalledWith({
      by: ['inventoryItemId'], _max: { createdAt: true },
      where: { compartment: inPlant, action: 'ISSUE', inventoryItem: { deletedAt: null },
        reversedBy: null, createdAt: { lte: end } },
    });
    expect(data.low[0]?.lastIssued).toBe('9/1');
  });

  it.each([
    ['2026-12-21', '先週', '先々週', '今週'],
    ['2026-12-22', '今週', '前週', '先週'],
  ])('%s 送付の最終週とその前の週をPDFとJSONで揃える', (date, last, previous, absent) => {
    const until = inventoryPeriod(date).end;
    const inventory = aggregateInventoryUsage([item('1')], [
      issue('1', 3, until), issue('1', 5, new Date(until.getTime() - 7 * 86400000)),
    ], until);
    expect(inventory).toMatchObject({ lastWeekLabel: last, previousWeekLabel: previous });
    const json = buildWeeklySummaryJson({ ...makePageData(EMPTY), inventory }).在庫の持出;
    expect(json).toMatchObject({ [last + 'の持出']: 3, [previous]: 5 });
    expect(json).not.toHaveProperty(absent + 'の持出');
  });

  it('発注点以下は区画在庫、持出上位と持出なしは品目の合計在庫を載せる', () => {
    const top = item('1', 4, 3);
    const idle = item('2', 1, 3);
    for (const i of [top, idle]) i.compartments.push(compartment(10, 2));
    const inventory = aggregateInventoryUsage([top, idle], [issue('1', 2)], end);
    expect(inventory).toMatchObject({ low: [{ stock: 1, reorderPoint: 3 }], top: [{ stock: 14 }], idle: [{ stock: 11 }] });
    const json = buildWeeklySummaryJson({ ...makePageData(EMPTY), inventory });
    expect(json.説明.在庫).toContain('区画');
    expect(json.在庫の持出).toMatchObject({
      発注点以下: [{ 在庫: 1, 発注点: 3 }], 持出の多い品目: [{ 在庫: 14 }], '12週持出なし': [{ 在庫: 11 }],
    });
  });

  it('在庫－発注点の昇順。複数区画でも同一品目は1回、持出なしにも載せる', () => {
    const multi = item('3');
    multi.compartments.push(compartment(1, 5), compartment(0, 2));
    const data = aggregateInventoryUsage([item('1', 0, 0), item('2', 0), multi], [], end,
      new Map([['3', new Date('2026-08-31T15:00:00Z')]]));
    expect(data.low.map(x => x.name)).toEqual(['工具3', '工具1']);
    expect(data.low[0]).toMatchObject({ stock: 1, reorderPoint: 5, lastIssued: '9/1', issued: 0 });
    expect(data.low[1]?.lastIssued).toBeNull();
    expect(data.idle.map(x => x.name)).toEqual(['工具1', '工具2', '工具3']);
    expect(data.top).toEqual([]);
  });

  it('発注点以下を除いて上位4品目だけを掲載し、JSONも掲載範囲に限る', () => {
    const ids = ['1', '2', '3', '4', '5', '6'];
    const inventory = aggregateInventoryUsage(
      [...ids.map(id => item(id, 3, id === '6' ? 4 : 2)), item('7')],
      ids.map(id => issue(id, Number(id))), end,
    );
    const json = buildWeeklySummaryJson({ ...makePageData(EMPTY), inventory }).在庫の持出;
    expect(json.持出の多い品目.map(x => x.名前)).toEqual(['工具5', '工具4', '工具3', '工具2']);
    expect(json.発注点以下[0]).toMatchObject({ 名前: '工具6', 計: 6, 在庫: 3, 発注点: 4 });
    expect(json['12週持出なし']).toEqual([{ 名前: '工具7', 型式: '型7', 在庫: 10 }]);
    expect(json).toMatchObject({ 今週の持出: 21, 前週: 0, 全品目数: 7, 持出品目数: 6 });
    expect(JSON.stringify(json)).not.toMatch(/工具1|unitPrice|machineId|inventoryItemId/);
  });

  it('品目がなくても12週すべてをゼロで表示できる', () => {
    const data = aggregateInventoryUsage([], [], end);
    expect(data.weeks).toHaveLength(12);
    expect(data.weeks.every(w => w.issued === 0)).toBe(true);
    expect(data).toMatchObject({ total: 0, itemCount: 0, machines: [], low: [], top: [], idle: [] });
  });
});
