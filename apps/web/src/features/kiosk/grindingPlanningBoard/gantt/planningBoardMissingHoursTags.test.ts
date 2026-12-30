import { expect, it } from 'vitest';

import { missingHoursTags } from './planningBoardMissingHoursTags';

import type { GanttBar } from './planningBoardGanttLayout';

const mark = (itemId: string, start: number, processOrder = '710') => ({
  item: { itemId, kind: 'row', standardHoursMissing: true, processOrder }, start, end: start, missingHoursMark: true
} as unknown as GanttBar);
const tags = (bars: GanttBar[], width = 800) =>
  missingHoursTags(bars, 0, 1, width, 1, false, id => id === 'triangle', new Set(['star']));

it('combines coincident and nearby marks in left-to-right order with unique process orders', () => {
  const a = mark('a', 10), b = mark('b', 10), c = mark('c', 110, '720'), d = mark('d', 400);
  expect(tags([c, a, b, d])).toMatchObject([
    { left: 10, count: 3, marks: [a, b, c], text: '710・720 標準工数入力忘れ ×3' },
    { left: 400, count: 1, text: '710 標準工数入力忘れ' }
  ]);
});

it('reserves space for the other triangle and numbered mount, then the tags own triangle and star', () => {
  const triangle = { resource: '305', item: { itemId: 'triangle' }, segments: [{ start: 10, end: 42 }] } as GanttBar;
  const mount = { resource: '305', item: { itemId: 'mount', mountedResourceCd: '305', mountedPalletNo: 12 },
    segments: [{ start: 42, end: 165 }] } as GanttBar;
  expect(tags([triangle, mark('a', 10)])[0]?.left).toBe(27);
  expect(tags([mount, mark('a', 40)])[0]?.left).toBe(163);
  expect(tags([mark('triangle', 10), mark('star', 10)])[0]).toMatchObject({ left: 44, icons: [{ star: false }, { star: true }] });
});

it('keeps the merged tag inside the right edge', () => {
  const result = tags([mark('a', 300), mark('b', 399, '720')], 400);
  expect(result).toHaveLength(1);
  expect(result[0]!.left + result[0]!.width).toBe(400);
});

it('does not cover a triangle again when the right edge pulls the tag back', () => {
  const triangle = { resource: '305', item: { itemId: 'triangle' }, segments: [{ start: 370, end: 398 }] } as GanttBar;
  const [tag] = tags([triangle, mark('a', 370)], 400);
  expect(tag!.left + tag!.width).toBe(370);
  expect(tags([{ ...triangle, segments: [{ start: 20, end: 98 }] } as GanttBar, mark('a', 20)], 140)[0]!.left).toBeGreaterThanOrEqual(0);
});
