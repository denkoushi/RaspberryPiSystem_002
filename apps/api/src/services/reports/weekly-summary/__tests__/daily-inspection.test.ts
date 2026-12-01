import { describe, expect, it } from 'vitest';

import {
  aggregateInstrumentLoans,
  aggregateMachineInspections,
  aggregateRiggingInspections,
  resolveWeeklySummaryDays,
} from '../daily-inspection.js';

const D = ['2026-11-30', '2026-12-01'];
const machine = (no: string, classification: string | null = 'CNC旋盤') => ({
  equipmentManagementNumber: no,
  name: 'ＡＢＣ',
  classification,
});
const mrow = (id: string, no: string, at: string, item: string, result: string) => ({
  id,
  rowData: { equipmentManagementNumber: no, inspectionAt: at, inspectionItem: item, inspectionResult: result },
});

describe('resolveWeeklySummaryDays', () => {
  it('returns 30 days ending the day before', () => {
    const days = resolveWeeklySummaryDays('2026-12-01');
    expect(days).toHaveLength(30);
    expect(days[0]).toBe('2026-11-01');
    expect(days[29]).toBe('2026-11-30');
  });
  it('crosses month boundaries', () => {
    const days = resolveWeeklySummaryDays('2026-03-05');
    expect(days[0]).toBe('2026-02-03');
    expect(days).toContain('2026-02-28');
    expect(days).toContain('2026-03-01');
  });
});

describe('aggregateMachineInspections', () => {
  it('treats an unknown result as abnormal, same as the app screens', () => {
    const r = aggregateMachineInspections([machine('A')], [mrow('1', 'A', '2026-11-30T01:00:00Z', 'x', '要確認')], D);
    expect(r[0]!.cells).toEqual({ '2026-11-30': 'abnormal' });
  });
  it('splits days at JST midnight', () => {
    const r = aggregateMachineInspections(
      [machine('A')],
      [
        mrow('1', 'A', '2026-11-30T14:59:59Z', 'x', '正常'),
        mrow('2', 'A', '2026-11-30T15:00:00Z', 'x', '異常'),
      ],
      D,
    );
    expect(r[0]!.cells).toEqual({ '2026-11-30': 'normal', '2026-12-01': 'abnormal' });
    expect(r[0]!.name).toBe('ABC');
  });
  it('uses the latest record per item; any abnormal item wins', () => {
    const r = aggregateMachineInspections(
      [machine('A'), machine('B')],
      [
        mrow('1', 'A', '2026-11-30T01:00:00Z', 'x', '異常'),
        mrow('2', 'A', '2026-11-30T02:00:00Z', 'x', '正常'),
        mrow('3', 'B', '2026-11-30T01:00:00Z', 'x', '正常'),
        mrow('4', 'B', '2026-11-30T01:00:00Z', 'y', '異常'),
      ],
      D,
    );
    expect(r[0]!.cells['2026-11-30']).toBe('normal');
    expect(r[0]!.abnormal).toEqual([]);
    expect(r[1]!.cells['2026-11-30']).toBe('abnormal');
    expect(r[1]!.abnormal).toEqual([{ day: '2026-11-30', items: ['y'] }]);
  });
  it('handles unused, blank, unknown machines and ordering', () => {
    const r = aggregateMachineInspections(
      [machine('Z', '未設定'), machine('B', '普通旋盤'), machine('A', 'CNC旋盤'), machine('C')],
      [
        mrow('1', 'A', '2026-11-30T01:00:00Z', 'x', '未使用'),
        mrow('2', 'B', '2026-11-30T01:00:00Z', 'x', ''),
        mrow('3', 'Q', '2026-11-30T01:00:00Z', 'x', '異常'),
      ],
      D,
    );
    expect(r.map((x) => x.no)).toEqual(['A', 'C', 'B', 'Z']);
    expect(r[0]!.cells).toEqual({ '2026-11-30': 'unused' });
    expect(r[2]!.cells).toEqual({});
  });
});

describe('aggregateRiggingInspections', () => {
  const gears = [
    { managementNumber: 'G2', idNum: 'I2', name: 'b', storageLocation: 'FJV' },
    { managementNumber: 'G10', idNum: 'I10', name: 'a', storageLocation: 'FJV' },
    { managementNumber: '', idNum: 'I3', name: 'c', storageLocation: null },
  ];
  const rrow = (id: string, o: Record<string, string>) => ({ id, rowData: { inspectedAt: '2026-11-30T01:00:00Z', ...o } });
  it('matches by idNum, lists unregistered, orders keys', () => {
    const r = aggregateRiggingInspections(
      gears,
      [
        rrow('1', { managementNumber: 'OLD', idNum: 'I2', result: '異常' }),
        rrow('2', { managementNumber: 'G2', result: '正常' }),
        rrow('3', { managementNumber: 'X1', itemName: 'n1', locationName: 'FJV', result: '正常' }),
        rrow('4', { managementNumber: 'X1', itemName: 'n2', locationName: 'MCR北', result: '正常' }),
        { id: '5', rowData: { inspectedAt: '2026-01-01T00:00:00Z', managementNumber: 'Y', itemName: 'y', result: '正常' } },
      ],
      D,
    );
    expect(r.map((x) => x.key)).toEqual(['G2', 'G10', 'X1', 'I3', 'Y']);
    expect(r[0]!.cells).toEqual({ '2026-11-30': 'abnormal' });
    const x1 = r.find((x) => x.key === 'X1')!;
    expect(x1).toMatchObject({ name: 'n2', location: 'MCR北' });
    expect(r.find((x) => x.key === 'Y')!.cells).toEqual({});
  });
});

describe('aggregateInstrumentLoans', () => {
  it('uses status desc on ties, strips _A, hides borrower names', () => {
    const base = { managementNumber: ' M1 ', name: 'ノギス_A', borrowedAt: '2026-11-30T01:00:00Z', borrower: '山田太郎' };
    const r = aggregateInstrumentLoans(
      [
        { id: '1', rowData: { ...base, status: 'Borrowed' } },
        { id: '2', rowData: { ...base, status: '返却' } },
        { id: '3', rowData: { ...base, managementNumber: 'M2', borrowedAt: '2026-01-01T00:00:00Z', status: 'x' } },
      ],
      D,
    );
    expect(r).toEqual([{ key: 'M1', name: 'ノギス', cells: { '2026-11-30': 'returned' } }]);
    expect(JSON.stringify(r)).not.toContain('山田');
  });
});
