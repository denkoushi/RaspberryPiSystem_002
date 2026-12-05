import { describe, expect, it } from 'vitest';

import { buildViewerSearchIndex, matchesViewerSearch, pressViewerKey } from './viewerSearch';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';

const make = (fhinmei: string, fseiban: string, machineName: string) => ({ id: fhinmei, shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567', fseiban, fhincd: 'HB-01', fhinmei, machineName } as unknown as HaizenOverviewRow);
const [shaft, plate] = buildViewerSearchIndex([make('シャフト', 'B20811', 'KV-80'), make('ベースプレート', 'A12345', 'MH-500')]);

describe('viewer search', () => {
  it('matches a katakana name with hiragana and with small kana', () => {
    expect(matchesViewerSearch(shaft, 'name', 'しゃふと')).toBe(true);
    expect(matchesViewerSearch(shaft, 'name', 'しやふと')).toBe(true);
    expect(matchesViewerSearch(plate, 'name', 'しゃふと')).toBe(false);
  });
  it('looks only at the chosen field', () => {
    expect(matchesViewerSearch(shaft, 'name', 'B20811')).toBe(false);
    expect(matchesViewerSearch(shaft, 'seiban', 'b20811')).toBe(true);
    expect(matchesViewerSearch(shaft, 'machine', 'kv80')).toBe(true);
    expect(matchesViewerSearch(shaft, 'all', 'HB01')).toBe(true);
    expect(matchesViewerSearch(shaft, 'all', '1234567')).toBe(true);
  });
  it('matches everything for an empty draft', () => {
    expect(matchesViewerSearch(shaft, 'name', '')).toBe(true);
  });
  it('adds dakuten to the last character', () => {
    expect(pressViewerKey('か', '゛')).toBe('が');
    expect(pressViewerKey('は', '゜')).toBe('ぱ');
    expect(pressViewerKey('あ', '゛')).toBe('あ');
    expect(pressViewerKey('あ', 'か')).toBe('あか');
  });
});
