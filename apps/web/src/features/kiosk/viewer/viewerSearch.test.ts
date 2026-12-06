import { describe, expect, it } from 'vitest';

import { buildViewerSearchIndex, emptyViewerSearchWords, matchesViewerSearch, normalizeViewerWords, pressViewerKey, viewerNextChars, viewerShelfKeyRows } from './viewerSearch';

import type { ViewerSearchWords } from './viewerSearch';
import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';

const make = (fhinmei: string, fseiban: string, machineName: string) => ({ id: fhinmei, shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567', fseiban, fhincd: 'HB-01', fhinmei, machineName } as unknown as HaizenOverviewRow);
const w = (words: Partial<ViewerSearchWords>) => normalizeViewerWords({ ...emptyViewerSearchWords, ...words });
const [shaft, plate] = buildViewerSearchIndex([make('シャフト', 'B20811', 'KV-80'), make('ベースプレート', 'A12345', 'MH-500')]);

describe('viewer search', () => {
  it('finds the parts on a shelf by the shelf name in all fields only', () => {
    const [onShelf] = buildViewerSearchIndex([make('シャフト', 'B20811', 'KV-80')], [{ shelfCodeRaw: 'A-1', displayLabel: 'ロボドリル北', isStructured: false, photoUpdatedAt: null }]);
    expect(matchesViewerSearch(onShelf, w({ all: 'ろぼどりる' }))).toBe(true);
    expect(matchesViewerSearch(onShelf, w({ name: 'ろぼどりる' }))).toBe(false);
    expect(matchesViewerSearch(shaft, w({ all: 'A-1' }))).toBe(true);
  });
  it('matches a katakana name with hiragana and with small kana', () => {
    expect(matchesViewerSearch(shaft, w({ name: 'しゃふと' }))).toBe(true);
    expect(matchesViewerSearch(shaft, w({ name: 'しやふと' }))).toBe(true);
    expect(matchesViewerSearch(plate, w({ name: 'しゃふと' }))).toBe(false);
  });
  it('looks only at the chosen field', () => {
    expect(matchesViewerSearch(shaft, w({ name: 'B20811' }))).toBe(false);
    expect(matchesViewerSearch(shaft, w({ seiban: 'b20811' }))).toBe(true);
    expect(matchesViewerSearch(shaft, w({ machine: 'kv80' }))).toBe(true);
    expect(matchesViewerSearch(shaft, w({ all: 'HB01' }))).toBe(true);
    expect(matchesViewerSearch(shaft, w({ all: '1234567' }))).toBe(true);
  });
  it('matches everything for an empty draft', () => {
    expect(matchesViewerSearch(shaft, w({ name: '' }))).toBe(true);
  });
  it('needs every field word to match (AND)', () => {
    expect(matchesViewerSearch(shaft, w({ name: 'しゃふと', seiban: 'b208' }))).toBe(true);
    expect(matchesViewerSearch(shaft, w({ name: 'しゃふと', seiban: 'a123' }))).toBe(false);
  });
  it('offers only characters that continue a match of the other words', () => {
    const index = buildViewerSearchIndex([make('シャフト', 'B20811', 'KV-80'), make('ベースプレート', 'A12345', 'MH-500')]);
    expect(viewerNextChars(index, emptyViewerSearchWords, 'seiban')).toEqual(new Set(['B', 'A', '2', '0', '8', '1', '3', '4', '5']));
    expect(viewerNextChars(index, { ...emptyViewerSearchWords, name: 'しゃ' }, 'seiban')).toEqual(new Set(['B', '2', '0', '8', '1']));
    expect(viewerNextChars(index, { ...emptyViewerSearchWords, seiban: 'b2' }, 'seiban').has('1')).toBe(false);
    expect(viewerNextChars(index, { ...emptyViewerSearchWords, seiban: 'b2' }, 'seiban').has('0')).toBe(true);
  });
  it('adds dakuten to the last character', () => {
    expect(pressViewerKey('か', '゛')).toBe('が');
    expect(pressViewerKey('は', '゜')).toBe('ぱ');
    expect(pressViewerKey('あ', '゛')).toBe('あ');
    expect(pressViewerKey('あ', 'か')).toBe('あか');
  });
  describe('shelf field', () => {
    const shelf = (code: string, displayLabel: string) => ({ shelfCodeRaw: code, displayLabel, isStructured: false, photoUpdatedAt: null });
    const shelves = [shelf('A-1', '西-北-02'), shelf('B-1', 'B-07')];
    const rows = [{ ...make('シャフト', 'B20811', 'KV-80'), shelfCodeRaw: 'A-1' }, { ...make('ベースプレート', 'A12345', 'MH-500'), shelfCodeRaw: 'B-1' }, { ...make('シャフト2', 'C1', 'KV-80'), shelfCodeRaw: 'B-1' }];
    const index = buildViewerSearchIndex(rows, shelves);
    it('ANDs a shelf word with a name word', () => {
      const hits = index.filter(entry => matchesViewerSearch(entry, w({ shelf: 'b07', name: 'しゃふと' })));
      expect(hits.map(entry => entry.row.fhinmei)).toEqual(['シャフト2']);
    });
    it('gives the next characters of shelf names', () => {
      expect(viewerNextChars(index, emptyViewerSearchWords, 'shelf')).toEqual(new Set(['西', '北', '0', '2', 'B', '7']));
      expect(viewerNextChars(index, { ...emptyViewerSearchWords, shelf: '西' }, 'shelf')).toEqual(new Set(['北']));
    });
    it('builds 6 rows of 10 keys grouped as digits, letters, others', () => {
      const keyRows = viewerShelfKeyRows(shelves);
      expect(keyRows).toHaveLength(6);
      expect(keyRows.every(row => row.length === 10)).toBe(true);
      expect(keyRows[0]).toEqual(['0', '2', '7', ...Array<string>(7).fill('　')]);
      expect(keyRows[1]).toEqual(['B', ...Array<string>(9).fill('　')]);
      expect(keyRows[2]).toEqual(['北', '西', ...Array<string>(8).fill('　')]);
      expect(keyRows[3]).toEqual(Array<string>(10).fill('　'));
      expect(keyRows[5].slice(-2)).toEqual(['クリア', '⌫']);
    });
    it('keeps every shelf-name character when there are more than 50', () => {
      const names = Array.from({ length: 60 }, (_, i) => String.fromCodePoint(0x4e00 + i));
      const keyRows = viewerShelfKeyRows(names.map(name => ({ shelfCodeRaw: name, displayLabel: null, isStructured: false, photoUpdatedAt: null })));
      expect(keyRows).toHaveLength(7);
      expect(new Set(keyRows.flat())).toEqual(new Set([...names, '　', 'クリア', '⌫']));
    });
  });
});
