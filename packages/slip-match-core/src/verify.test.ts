import { describe, expect, it, vi } from 'vitest';

import { snapNativeSlip } from './native-slip.js';
import { packPurchase, packSchedule, unpackPurchase, unpackSchedule } from './snapshot.js';
import { verifySlipMatch } from './verify.js';

import type { ProductionScheduleLookupRow } from './types.js';

const schedule = { rowId: 'r', fseiban: 'FS1', productNo: 'T1', fhincd: 'MD1(A)-001', fhinmei: 'ブラケット', fsigencd: 'M', fkojun: 1 };
const purchase = { purchaseOrderNo: '1234567890', seiban: 'FS1', purchasePartName: 'ブラケット', purchasePartCodeRaw: 'MD1(B)-002',
  purchasePartCodeNormalized: 'MD1-002', purchasePartCodeMatchKey: 'MD1', masterPartName: '部品', machineName: '機種', acceptedQuantity: 2, plannedStartDate: '2026-10-27' };
const input = { transferOrderBarcodeRaw: ' T1 ', actualOrderBarcodeRaw: '1234567890', actualFseibanRaw: '' };
function source() {
  return { listScheduleRowsByProductNo: vi.fn((no: string): Promise<ProductionScheduleLookupRow[]> => Promise.resolve(no === 'T1' ? [schedule] : [])),
    listScheduleRowsByFseiban: vi.fn(() => Promise.resolve([schedule])),
    findPurchaseOrderLookupRows: vi.fn(() => Promise.resolve([purchase])) };
}
describe('shared slip verification', () => {
  it.each([
    [schedule.fhincd, 'match'],
    ['OTHER', 'different_part'],
    ['0000000001', 'part_required']
  ])('checks the scanned part on a multi-part 製番 even when a different part sorts first: %s', async (part, reason) => {
    const data = source();
    data.listScheduleRowsByFseiban.mockResolvedValue([{ ...schedule, rowId: 'first', fhincd: 'OTHER' }, schedule]);
    const result = await verifySlipMatch({ ...input, actualOrderBarcodeRaw: '', actualFseibanRaw: 'FS1', actualPartBarcodeRaw: part }, data);
    expect(result).toMatchObject({ ok: reason === 'match', reason, actualResolvedBy: 'fseiban' });
    expect(data.findPurchaseOrderLookupRows).not.toHaveBeenCalled();
  });

  it('rejects the same part code and name from a different purchase 製番', async () => {
    const data = source();
    data.findPurchaseOrderLookupRows.mockResolvedValue([{ ...purchase, seiban: 'FS2' }]);
    expect(await verifySlipMatch(input, data)).toMatchObject({ ok: false, reason: 'different_seiban', actualResolvedBy: 'purchaseOrder' });
  });

  it('does not fall back to a matching purchase after resolving a conflicting product number', async () => {
    const data = source();
    data.listScheduleRowsByProductNo.mockImplementation(no => Promise.resolve(no === 'T1' ? [schedule] : [{ ...schedule, productNo: no, fhincd: 'OTHER' }]));
    expect(await verifySlipMatch(input, data)).toMatchObject({ ok: false, reason: 'different_part', actualResolvedBy: 'productNo' });
    expect(data.findPurchaseOrderLookupRows).not.toHaveBeenCalled();
  });

  it('round-trips every wire column including normalized codes and joined fields', () => {
    expect(unpackPurchase(packPurchase(purchase))).toEqual(purchase);
    expect(unpackSchedule(packSchedule(schedule))).toEqual(schedule);
  });
  it('matches purchase codes with suffixes, using trimmed lookup keys', async () => {
    const data = source();
    expect(await verifySlipMatch(input, data)).toMatchObject({ ok: true, reason: 'match', actualResolvedBy: 'purchaseOrder' });
    expect(data.listScheduleRowsByProductNo).toHaveBeenCalledWith('T1');
  });
  it('selects the first process with a resource regardless of row order', async () => {
    const data = source();
    const rows = [
      { ...schedule, rowId: 'null', fsigencd: 'UNNUMBERED', fkojun: null },
      { ...schedule, rowId: 'blank', fsigencd: ' ', fkojun: 0 },
      { ...schedule, rowId: 'later', fsigencd: 'LATER', fkojun: 90 },
      { ...schedule, rowId: 'first', fsigencd: ' 025 ', fkojun: 3 },
      { ...schedule, rowId: 'tie', fsigencd: 'TIE', fkojun: 3 }
    ];
    for (const candidateRows of [rows, [...rows].reverse()]) {
      data.listScheduleRowsByProductNo.mockResolvedValue(candidateRows);
      expect(await verifySlipMatch(input, data)).toMatchObject({ ok: true, expected: { firstResourceCd: '025' } });
    }
    data.listScheduleRowsByProductNo.mockResolvedValue(rows.slice(0, 2));
    expect(await verifySlipMatch(input, data)).toMatchObject({ expected: { firstResourceCd: 'UNNUMBERED' } });
    data.listScheduleRowsByProductNo.mockResolvedValue([rows[1]]);
    expect((await verifySlipMatch(input, data)).expected).not.toHaveProperty('firstResourceCd');
  });
  it('retains part-name fallback and rejection of explicitly scanned wrong parts', async () => {
    const data = source(); data.findPurchaseOrderLookupRows.mockResolvedValue([{ ...purchase, purchasePartCodeMatchKey: 'OTHER' }]);
    expect(await verifySlipMatch(input, data)).toMatchObject({ ok: true, matchedBy: 'part_name' });
    expect(await verifySlipMatch({ ...input, actualPartBarcodeRaw: 'WRONG' }, data)).toMatchObject({ ok: false, legacyReason: 'ACTUAL_PART_MISMATCH' });
  });
  it('requires part number for a printed 製番 and preserves ProductNo priority', async () => {
    expect(await verifySlipMatch({ ...input, actualOrderBarcodeRaw: '', actualFseibanRaw: 'FS1' }, source())).toMatchObject({ reason: 'part_required' });
    const data = source(); data.listScheduleRowsByProductNo.mockResolvedValue([schedule]);
    expect(await verifySlipMatch(input, data)).toMatchObject({ actualResolvedBy: 'productNo' });
    expect(data.findPurchaseOrderLookupRows).not.toHaveBeenCalled();
  });
  it('uses known 製番 without biasing toward the expected slip', () => {
    expect(snapNativeSlip(['BE1N9327'], '製造order 1234567890', ['BE1N9321', 'BE1N9327'])).toMatchObject({
      engine: 'device', manufacturingOrder10: '1234567890', fseiban: 'BE1N9327', fseibanMatch: 'exact'
    });
  });
  it.each(['0004099556', ' 4501238876\t', '\u30000004099556\u3000'])('ignores order-shaped part scans when the order resolves: %j', async (part) => {
    expect(await verifySlipMatch({ ...input, transferPartBarcodeRaw: part, actualPartBarcodeRaw: part }, source()))
      .toMatchObject({ ok: true, reason: 'match', actualResolvedBy: 'purchaseOrder' });
  });
  it.each(['', '   ', '0004099556', ' 4501238876\t', '\u30000004099556\u3000'])('requires a real part number for the printed 製番 fallback: %j', async (part) => {
    expect(await verifySlipMatch({ ...input, actualOrderBarcodeRaw: '', actualFseibanRaw: 'FS1', actualPartBarcodeRaw: part }, source()))
      .toMatchObject({ ok: false, reason: 'part_required', actualResolvedBy: 'fseiban', actual: { fseiban: 'FS1' } });
  });
  it.each([
    [schedule.fhincd, true, 'match'],
    ['WRONG', false, 'different_part']
  ] as const)('checks a real part number in the printed 製番 fallback: %s', async (part, ok, reason) => {
    expect(await verifySlipMatch({ ...input, actualOrderBarcodeRaw: '', actualFseibanRaw: 'FS1', actualPartBarcodeRaw: part }, source()))
      .toMatchObject({ ok, reason, actualResolvedBy: 'fseiban' });
  });
});
