import { stringify } from 'csv-stringify/sync';
import * as fc from 'fast-check';
import iconv from 'iconv-lite';
import { describe, expect, it } from 'vitest';

import { parseStocktakeCsv } from './stocktake-import.js';

const values = { 機種名: 'RS-200', 製番: 'A123456', 品名: 'ガイド, 左\n「研削」', 個数: '5', 品番: 'SG-0412' };
const headers = ['機種名', '製番', '品名', '個数', '品番'] as const;
const expected = { line: 3, machineName: 'RS-200', fseiban: 'A123456', partName: values.品名, quantity: '5', fhincd: 'SG-0412' };

describe('stocktake CSV', () => {
  it('maps headers regardless of column order and tracks the first physical line of quoted records', () => {
    fc.assert(fc.property(fc.shuffledSubarray(headers, { minLength: 5, maxLength: 5 }), columns => {
      const csv = stringify([columns]) + '\n' + stringify([columns.map(column => values[column])]);
      expect(parseStocktakeCsv(Buffer.from(csv))).toEqual([expected]);
    }));
  });

  it('accepts a Windows CP932 CSV', () => {
    const csv = stringify([headers]) + '\n' + stringify([headers.map(header => values[header])]);
    expect(parseStocktakeCsv(iconv.encode(csv, 'cp932'))).toEqual([expected]);
  });

  it('rejects a missing or duplicate required header', () => {
    expect(() => parseStocktakeCsv(Buffer.from('機種名,製番,品名,個数,個数'))).toThrow('CSVの見出し');
    expect(() => parseStocktakeCsv(Buffer.from('機種名,製番,品名,個数,品番,品番'))).toThrow('CSVの見出し');
  });
});
