import { expect, it } from 'vitest';

import { sameGanttValue } from './planningBoardGanttSharing';

it('ignores only row acknowledgement fields and omitted values when sharing rows', () => {
  const item = { itemId: 'one', version: 1, itemRevision: 'a', progress: { completed: 1 } };
  const row = (value: unknown) => ({ bars: [{ item: value, segments: [{ start: 0, end: 1 }] }] });
  const updated = { ...item, version: 2, itemRevision: 'b', optional: undefined };
  expect(sameGanttValue(row(item), row(updated), true)).toBe(true);
  expect(sameGanttValue(row(item), row(updated))).toBe(false);
  expect(sameGanttValue(row(item), row({ ...item, progress: { completed: 2 } }), true)).toBe(false);
  expect(sameGanttValue(row(item), row({ progress: item.progress, itemId: 'one' }), true)).toBe(false);
});

it('compares the clock, break settings and ordered items by value', () => {
  const inputs = { now: new Date(100), runsThroughBreaks: new Set(['a']), items: ['a', 'b'] };
  expect(sameGanttValue(inputs, { now: new Date(100), runsThroughBreaks: new Set(['a']), items: ['a', 'b'] })).toBe(true);
  expect(sameGanttValue(inputs, { ...inputs, now: new Date(101) })).toBe(false);
  expect(sameGanttValue(inputs, { ...inputs, runsThroughBreaks: new Set(['b']) })).toBe(false);
  expect(sameGanttValue(inputs, { ...inputs, items: ['b', 'a'] })).toBe(false);
});
