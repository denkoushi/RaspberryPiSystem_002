import { array, assert, boolean, integer, property, record } from 'fast-check';
import { expect, it } from 'vitest';

import { DAY_MS } from '../../../../lib/jst-date.js';
import { aggregateInventoryUsage, inventoryPeriod } from '../inventory-usage.js';

it('取消を除いた数量の合計が、各週・加工機・品目の集計で一致する', () => {
  const { start, end } = inventoryPeriod('2027-01-04');
  const items = ['a', 'b', 'c'].map(id => ({ id, name: id, model: null, compartments: [] }));
  const event = record({
    day: integer({ min: -1, max: 84 }), quantity: integer({ min: 1, max: 50 }),
    index: integer({ min: 0, max: 2 }), cancelled: boolean(), recorded: boolean(),
  });
  assert(property(array(event), events => {
    const issues = events.map(e => ({
      inventoryItemId: items[e.index]!.id, createdAt: new Date(start.getTime() + e.day * DAY_MS),
      delta: -e.quantity, reversedBy: e.cancelled ? { id: 'cancel' } : null,
      machineId: e.recorded ? 'm' : null, machine: e.recorded ? { name: '加工機', shortName: null } : null,
    }));
    const data = aggregateInventoryUsage(items, issues, end);
    const expected = events.filter(e => !e.cancelled && e.day >= 0 && e.day < 84).reduce((sum, e) => sum + e.quantity, 0);
    expect(data.total).toBe(expected);
    for (const rows of [data.weeks, data.machines, data.top]) {
      expect(rows.reduce((sum, x) => sum + x.issued, 0)).toBe(expected);
    }
    expect(data.top.length + data.idle.length).toBe(items.length);
  }));
});
