import { describe, expect, it } from 'vitest';

import { buildViewerSearchIndex, emptyViewerSearchWords, matchesViewerSearch, normalizeViewerWords, pressViewerKey, viewerNextChars } from './viewerSearch';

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
});
