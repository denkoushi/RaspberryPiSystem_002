// @vitest-environment node
import { setFlagsFromString } from 'node:v8';

import { replaceEqualDeep } from '@tanstack/react-query';
import { expect, it } from 'vitest';

import { sharePlanningBoardItem } from './usePlanningBoardQueryData';

setFlagsFromString('--allow-natives-syntax');
const hasFastProperties = new Function('value', 'return %HasFastProperties(value)') as (value: object) => boolean;

type Row = { itemId: string; [key: string]: unknown };

function row(text: string) {
  return JSON.parse(text) as Row;
}

function rowText(version: number) {
  const fields = Array.from({ length: 30 }, (_, index) => `"field${index}":${index}`).join(',');
  return `{"itemId":"a",${fields},"version":${version},"marks":[1,2,3],"detail":{"note":"n","count":1}}`;
}

it('keeps a changed row as a plain fast-properties copy of the incoming row', () => {
  const before = row(rowText(0));
  const item = row(rowText(1));
  const shared = sharePlanningBoardItem(before, item);
  expect(shared).not.toBe(before);
  expect(shared).toEqual(item);
  expect(Object.keys(shared)).toEqual(Object.keys(item));
  expect(hasFastProperties(shared)).toBe(true);
});

it('reuses unchanged nested values, leaves the incoming row alone and returns the previous row for equal content', () => {
  const before = row(rowText(0));
  const item = row(rowText(1));
  const incomingMarks = item.marks;
  const incomingDetail = item.detail;
  const shared = sharePlanningBoardItem(before, item);
  expect(shared.marks).toBe(before.marks);
  expect(shared.detail).toBe(before.detail);
  expect(item.marks).toBe(incomingMarks);
  expect(item.detail).toBe(incomingDetail);
  expect(item.marks).not.toBe(before.marks);
  expect(sharePlanningBoardItem(before, row(rowText(0)))).toBe(before);
});

it('matches replaceEqualDeep identity for nested JSON, key presence and undefined values', () => {
  const cases: [unknown, unknown][] = [
    [{ a: [null, { b: 1 }], c: undefined }, { c: undefined, a: [null, { b: 1 }] }],
    [[{ a: 1 }], [{ a: 2 }]],
    [[1, 2], [2, 1]],
    [[null], []],
    [[1], { 0: 1 }],
    [null, undefined],
    [{ a: undefined }, {}],
    [{ a: undefined }, { b: undefined }],
    [{ a: 1 }, { a: 1, b: null }],
    [{ a: 1 }, { b: 1 }]
  ];
  for (const [left, right] of cases) {
    const before = { itemId: 'a', value: left };
    const item = { itemId: 'a', value: right };
    expect(sharePlanningBoardItem(before, item) === before).toBe(replaceEqualDeep(before, item) === before);
    expect(sharePlanningBoardItem(item, before) === item).toBe(replaceEqualDeep(item, before) === item);
  }
});
