import { describe, expect, it } from 'vitest';

import { assembleWeeklySummaryPageData, buildLabels, buildWeeklySummaryPageData, formatPeriod } from '../page-data.js';
import { makePageData, NORMAL } from './page-fixture.js';

describe('formatPeriod / buildLabels', () => {
  it('同じ年は後ろの年を省き、年をまたぐときは両方に付ける', () => {
    expect(formatPeriod('2026-09-02', '2026-12-01')).toBe('2026/09/02〜12/01');
    expect(formatPeriod('2026-12-20', '2027-01-18')).toBe('2026/12/20〜2027/01/18');
  });
  it('送信日の前日を時点とし、自主検査の期間をさかのぼる', () => {
    const labels = buildLabels('2026-12-02', ['2026-11-02', '2026-12-01'], 90);
    expect(labels).toEqual({ asOf: '2026/12/01', selfPeriod: '2026/09/03〜12/01', dailyPeriod: '2026/11/02〜12/01', inventoryPeriod: '2026/09/14〜12/01' });
    expect(buildLabels('2027-01-02', [], 30)).toEqual({ asOf: '2027/01/01', selfPeriod: '2026/12/03〜2027/01/01', dailyPeriod: '', inventoryPeriod: '2026/10/12〜2027/01/01' });
  });
});

describe('assembleWeeklySummaryPageData', () => {
  const data = makePageData(NORMAL);
  it('測定箇所を Cpk の低い順(なしは最後)に並べ、統計を付ける', () => {
    for (const p of data.self.parts) {
      const cpks = p.items.map((i) => i.cpk ?? 99);
      expect(cpks).toEqual([...cpks].sort((a, b) => a - b));
      for (const i of p.items) {
        expect(i.n).toBe(i.pts.length);
        expect(i.min).toBeLessThanOrEqual(i.max ?? 0);
      }
    }
  });
  it('判定のしきい値を入れる(Cpk は設定の値)', () => {
    expect(assembleWeeklySummaryPageData({ ...data, self: { ...data.self, cpkThreshold: 1.33 } } as never).thresholds.cpk).toBe(1.33);
    expect(data.thresholds.cpk).toBe(1.67);
    expect(data.thresholds.few).toBe(10);
  });
  it('ページ分けの区間が、全部品・全行を1回ずつ含む', () => {
    expect(data.layout.details.map((d) => d.part)).toEqual(expect.arrayContaining(data.self.parts.map((_, i) => i)));
    const rows = data.layout.coverage.filter((c) => c.machine === 0).reduce((a, c) => a + (c.rows.end - c.rows.start), 0);
    expect(rows).toBe(data.coverage.machines[0]!.rows.length * 1);
  });
  it('行も列も無い機種はページにしない', () => {
    const empty = makePageData({ ...NORMAL, serials: 0 });
    expect(empty.layout.coverage).toEqual([]);
  });
});

describe('buildWeeklySummaryPageData', () => {
  it('列の状態コードと区分を表示用の短い記号にする', () => {
    const data = buildWeeklySummaryPageData(
      {
        self: { periodDays: 90, parts: [], policy: { cpkThreshold: 1.67, minimumSampleCount: 10, requiredConsecutiveLots: 5 } } as never,
        inventory: makePageData(NORMAL).inventory,
        coverage: {
          machines: [{
            machineName: '試験機種',
            columns: [{ partName: 'A', partCode: 'P1', resourceCd: '305', hasDrawing: true }, { partName: 'A', partCode: 'P2', resourceCd: '305', hasDrawing: false }],
            rows: [{ fseiban: 'S1', cells: ['missed', 'noDrawingFinished'] }],
          }],
        } as never,
        daily: {
          days: ['2026-11-02', '2026-12-01'],
          machines: [{ no: 'N1', name: '設備', classification: null, cells: { '2026-11-02': 'abnormal', '2026-12-01': 'unused' }, abnormal: [{ day: '2026-11-02', items: ['音'] }] }],
          riggings: [{ key: 'G1', name: '治具', location: null, cells: { '2026-11-02': 'normal' } }],
          instruments: [{ key: 'K1', name: '計器', cells: { '2026-11-02': 'out' } }],
        } as never,
      },
      '2026-12-02',
      new Map([['305', 'テスト機']]),
    );
    expect(data.coverage.machines[0]!.rows[0]!.cells).toEqual(['miss', 'nd']);
    expect(data.coverage.machines[0]!.cols.map((c) => c.h)).toEqual(['P1', 'P2']);
    expect(data.daily.m[0]).toMatchObject({ cl: '', c: { '2026-11-02': 'a', '2026-12-01': 'u' }, ab: [['2026-11-02', ['音']]] });
    expect(data.daily.g[0]).toMatchObject({ loc: '', c: { '2026-11-02': 'o' } });
    expect(data.daily.k[0]!.c['2026-11-02']).toBe('t');
    expect(data.resourceNames).toEqual({ '305': 'テスト機' });
    expect(data.labels.asOf).toBe('2026/12/01');
  });
});
