import { renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';

import { buildForwardPlanningBoardGanttLayout } from './planningBoardGanttLayout';
import { buildSingleResourceTicks } from './planningBoardSingleResourceTicks';
import { buildSingleResourceWindows } from './planningBoardSingleResourceWindows';
import { useSharedFoldedRows } from './useSharedFoldedRows';

import type { GanttRow } from './planningBoardGanttLayout';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const item = (id: string, overrides: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId: id, kind: 'row', itemRevision: 'r1', version: 1, sourceRowId: id, fseiban: 'S1', fhincd: id, fhinmei: id, machineName: null, productNo: id, processOrder: '10',
  originalResourceCd: '021', effectiveResourceCd: null, originalDueDate: '2026-12-30', effectiveDueDate: null, originalRank: null, alternateRank: Number(id.slice(1)),
  plannedQuantity: 1, requiredMinutes: 400, lslhSurface: false, requiredMinutesKnown: true, isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }, ...overrides
});
const rowOf = (items: GrindingPlanningBoardItem[]): GanttRow => buildForwardPlanningBoardGanttLayout({ items, allocation: 'alternate', view: 'resource', seibanOrder: ['S1'], resources: ['021'],
  dailyHoursByResource: {}, today: '2026-12-26', scale: 1, mode: 'forward', now: new Date('2026-12-26T09:00:00+09:00') }).groups[0]!.rows[0]!;

it('keeps the same folded rows for equal content, and the same bars around a changed one', () => {
  const items = ['a1', 'a2', 'a3', 'a4'].map((id) => item(id));
  const windows = buildSingleResourceWindows(rowOf(items).bars[0]!.start!, rowOf(items).bars[0]!.start! + 3, 1, 8);
  const ticks = buildSingleResourceTicks(windows, 8, true, 100, 1000, 0, 1);
  const hook = renderHook(({ row }) => useSharedFoldedRows([row], windows, ticks, 100), { initialProps: { row: rowOf(items) } });
  const first = hook.result.current;
  expect(first.size).toBeGreaterThan(1);
  hook.rerender({ row: rowOf(items.map((value) => ({ ...value }))) });
  for (const [key, shared] of first) {
    expect(hook.result.current.get(key)!.row).toBe(shared.row);
    expect(hook.result.current.get(key)!.display).toBe(shared.display);
  }
  const changed = rowOf(items.map((value) => value.itemId === 'a2' ? { ...value, progress: { completed: 1, total: 1, quantityKnown: true } } : value));
  hook.rerender({ row: changed });
  const second = hook.result.current;
  let changedBars = 0;
  for (const [key, { row }] of second) {
    const earlier = new Map(first.get(key)!.row.bars.map((bar) => [bar.item.itemId, bar]));
    for (const bar of row.bars) {
      if (bar.item.itemId === 'a2') { changedBars++; expect(bar).not.toBe(earlier.get('a2')); expect(bar.item.progress.completed).toBe(1); } else expect(bar).toBe(earlier.get(bar.item.itemId));
    }
  }
  expect(changedBars).toBeGreaterThan(0);
});
