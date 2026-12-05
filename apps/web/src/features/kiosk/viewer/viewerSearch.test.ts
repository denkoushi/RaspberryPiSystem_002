import { describe, expect, it } from 'vitest';

import { buildViewerSearchIndex, matchesViewerSearch, normalizeViewerValue, pressViewerKey } from './viewerSearch';

import type { HaizenOverviewRow } from '../../../api/domains/mobile-placement';

const make = (fhinmei: string, fseiban: string, machineName: string) => ({ id: fhinmei, shelfCodeRaw: 'A-1', manufacturingOrderBarcodeRaw: '1234567', fseiban, fhincd: 'HB-01', fhinmei, machineName } as unknown as HaizenOverviewRow);
const [shaft, plate] = buildViewerSearchIndex([make('シャフト', 'B20811', 'KV-80'), make('ベースプレート', 'A12345', 'MH-500')]);

describe('viewer search', () => {
  it('finds the parts on a shelf by the shelf name in all fields only', () => {
    const [onShelf] = buildViewerSearchIndex([make('シャフト', 'B20811', 'KV-80')], [{ shelfCodeRaw: 'A-1', displayLabel: 'ロボドリル北', isStructured: false, photoUpdatedAt: null }]);
    expect(matchesViewerSearch(onShelf, 'all', normalizeViewerValue('ろぼどりる'))).toBe(true);
    expect(matchesViewerSearch(onShelf, 'name', normalizeViewerValue('ろぼどりる'))).toBe(false);
    expect(matchesViewerSearch(shaft, 'all', normalizeViewerValue('A-1'))).toBe(true);
  });
  it('matches a katakana name with hiragana and with small kana', () => {
    expect(matchesViewerSearch(shaft, 'name', normalizeViewerValue('しゃふと'))).toBe(true);
    expect(matchesViewerSearch(shaft, 'name', normalizeViewerValue('しやふと'))).toBe(true);
    expect(matchesViewerSearch(plate, 'name', normalizeViewerValue('しゃふと'))).toBe(false);
  });
  it('looks only at the chosen field', () => {
    expect(matchesViewerSearch(shaft, 'name', normalizeViewerValue('B20811'))).toBe(false);
    expect(matchesViewerSearch(shaft, 'seiban', normalizeViewerValue('b20811'))).toBe(true);
    expect(matchesViewerSearch(shaft, 'machine', normalizeViewerValue('kv80'))).toBe(true);
    expect(matchesViewerSearch(shaft, 'all', normalizeViewerValue('HB01'))).toBe(true);
    expect(matchesViewerSearch(shaft, 'all', normalizeViewerValue('1234567'))).toBe(true);
  });
  it('matches everything for an empty draft', () => {
    expect(matchesViewerSearch(shaft, 'name', normalizeViewerValue(''))).toBe(true);
  });
  it('adds dakuten to the last character', () => {
    expect(pressViewerKey('か', '゛')).toBe('が');
    expect(pressViewerKey('は', '゜')).toBe('ぱ');
    expect(pressViewerKey('あ', '゛')).toBe('あ');
    expect(pressViewerKey('あ', 'か')).toBe('あか');
  });
});
