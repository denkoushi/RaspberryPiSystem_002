import { expect, it } from 'vitest';

import { matchesViewerSearch, normalizeViewerWords, viewerNextChars } from '../viewer/viewerSearch';

import { buildSeibanSearchIndex, groupSeibanHits } from './PlanningBoardSeibanSearch';

const base = { seiban: '', machine: '', part: '', name: '' };
const index = buildSeibanSearchIndex(['Z1', 'A-2', 'A-3'], [
  { fseiban: 'A-2', fhincd: 'MD01', fhinmei: 'ベース' },
  { fseiban: 'A-2', fhincd: 'MD01', fhinmei: 'ベース' },
  { fseiban: 'A-2', fhincd: 'MD02', fhinmei: 'カバー' },
  { fseiban: 'A-3', fhincd: 'MD03', fhinmei: null },
  { fseiban: 'X', fhincd: 'MD04', fhinmei: '登録外' }
], new Map([['Z1', ' ｄｆＤ　１２ ']]));
function search(words: Partial<typeof base>) {
  const needles = normalizeViewerWords({ ...base, ...words });
  return groupSeibanHits(index.filter(entry => matchesViewerSearch(entry, needles)));
}

it('keeps the original rank and normalized machine even without parts', () => {
  expect(search({ seiban: 'z1' })).toMatchObject([{ rank: 1, machineName: 'DFD 12' }]);
  expect(search({ machine: 'dfd12' })).toMatchObject([{ fseiban: 'Z1' }]);
  expect(search({ seiban: 'A2' })).toMatchObject([{ rank: 2, fseiban: 'A-2' }]);
});

it('groups only matching distinct parts per registered seiban without changing the index', () => {
  expect(search({ part: 'md' })).toMatchObject([
    { rank: 2, item: { fhincd: 'MD01' }, others: 1 },
    { rank: 3, item: { fhincd: 'MD03' }, others: 0 }
  ]);
  expect(search({ name: 'かば' })).toMatchObject([{ item: { fhincd: 'MD02' }, others: 0 }]);
  expect(search({ part: '01', name: 'かば' })).toEqual([]);
  expect(viewerNextChars(index, { ...base, name: 'かば', part: 'MD0' }, 'part')).toEqual(new Set(['2']));
  expect(index.every(entry => entry.others === 0)).toBe(true);
});
