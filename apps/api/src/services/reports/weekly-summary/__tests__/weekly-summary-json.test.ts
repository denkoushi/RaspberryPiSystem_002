import { assert, integer, property, record } from 'fast-check';
import { describe, expect, it } from 'vitest';

import { buildProcedureManualMime } from '../../../assembly/procedure-manual-gmail-send.js';
import { buildWeeklySummaryJson } from '../weekly-summary-json.js';
import { EMPTY, makePageData, NORMAL } from './page-fixture.js';

describe('buildWeeklySummaryJson', () => {
  it('説明が先頭で、PDFの凡例と期間を含む', () => {
    const data = makePageData(NORMAL);
    const json = buildWeeklySummaryJson(data);
    expect(Object.keys(json)[0]).toBe('説明');
    expect(json.説明.期間).toEqual({
      自主検査: data.labels.selfPeriod, 機種別自主検査状況: `${data.labels.asOf} 時点`, 日常点検: data.labels.dailyPeriod, 在庫の持出: data.labels.inventoryPeriod,
    });
    expect(json.説明.Cpk).toContain('10個未満');
    expect(json.説明.機種別自主検査状況の印).toEqual([
      '検査済み', '検査中', '加工済み・未検査', '加工済み(手動)・未検査', '加工前',
      '検査図面なし・加工済み', '検査図面なし・加工前', '検査図面登録前に加工', 'この製番に無い工程',
    ]);
    expect(json.機種別自主検査状況[0]?.製番[0]?.状況).toEqual([
      '検査済み', '検査中', 'この製番に無い工程', '検査図面なし・加工済み', '検査図面なし・加工前',
    ]);
    expect(Object.values(json.日常点検.計測機器[0]!.日ごと)).toEqual(expect.arrayContaining(['持ち出し']));
  });

  it('箇所ごとの測定が10個未満なら Cpk と Cp を null とし、測定値は日本時間の日時で全部出す', () => {
    const data = makePageData({ ...NORMAL, points: 9 });
    const json = buildWeeklySummaryJson(data);
    expect(json.自主検査[0]?.測定箇所[0]).toMatchObject({ 測定数: 9, Cpk: null, Cp: null });
    expect(json.自主検査[0]?.品目のCpk).toBeNull();
    expect(json.自主検査[0]?.測定箇所[0]?.測定値).toHaveLength(9);
    expect(json.自主検査[0]?.測定箇所[0]?.測定値[0]?.ロット完了日時).toBe('2026-10-01 09:00');
  });

  it('寸法の安定は PDF と同じ条件で保留とし、NG を優先する', () => {
    const data = makePageData(NORMAL);
    const part = data.self.parts[0]!;
    part.checks.drift = 'ok';
    part.items[0]!.shift = null;
    const json = buildWeeklySummaryJson(data);
    expect(json.説明.条件の値).toBe('満たす / 満たさない / 保留(測定が足りないなど、まだ決められない)');
    expect(json.自主検査[0]?.条件.寸法の安定).toBe('保留');
    part.checks.drift = 'ng';
    expect(buildWeeklySummaryJson(data).自主検査[0]?.条件.寸法の安定).toBe('満たさない');
  });

  it('PDFの各セクションと同じ件数になり、変換で元のデータを書き換えない', () => {
    assert(property(record({
      parts: integer({ min: 0, max: 7 }),
      itemsPerPart: integer({ min: 1, max: 7 }),
      points: integer({ min: 1, max: 15 }),
      machines: integer({ min: 0, max: 3 }),
      serials: integer({ min: 1, max: 7 }),
      daily: integer({ min: 1, max: 30 }),
      dailyMachines: integer({ min: 0, max: 7 }),
      riggings: integer({ min: 0, max: 7 }),
      instruments: integer({ min: 0, max: 7 }),
    }), (size) => {
      const data = makePageData({ ...NORMAL, ...size });
      const original = structuredClone(data);
      const json = buildWeeklySummaryJson(data);
      expect(json.自主検査).toHaveLength(size.parts);
      expect(json.自主検査.flatMap((part) => part.測定箇所)).toHaveLength(size.parts * size.itemsPerPart);
      expect(json.自主検査.flatMap((part) => part.測定箇所.flatMap((item) => item.測定値)))
        .toHaveLength(size.parts * size.itemsPerPart * size.points);
      expect(json.機種別自主検査状況).toHaveLength(data.coverage.machines.length);
      expect(json.機種別自主検査状況.flatMap((machine) => machine.製番)).toHaveLength(
        data.coverage.machines.reduce((count, machine) => count + machine.rows.length, 0));
      expect(json.日常点検.日付).toHaveLength(size.daily);
      expect(json.日常点検.加工機).toHaveLength(size.dailyMachines);
      expect(json.日常点検.吊り具).toHaveLength(size.riggings);
      expect(json.日常点検.計測機器).toHaveLength(size.instruments);
      expect(data).toEqual(original);
      expect(buildWeeklySummaryJson(data)).toEqual(json);
    }));
  });

  it('対象が空でも各セクションを出力する', () => {
    expect(buildWeeklySummaryJson(makePageData(EMPTY))).toMatchObject({
      自主検査: [], 機種別自主検査状況: [],
      日常点検: { 日付: [], 加工機: [], 吊り具: [], 計測機器: [] },
    });
  });

  it('共通の Gmail MIME に本文と2つの添付が入る', () => {
    const pdf = Buffer.from('%PDF-1.4');
    const json = Buffer.from(JSON.stringify(buildWeeklySummaryJson(makePageData(EMPTY))));
    const mime = buildProcedureManualMime({
      to: ['test1@example.com', 'test2@example.com'],
      subject: '週次サマリー',
      text: '自主検査と日常点検の PDF と JSON',
      attachments: [
        { filename: 'weekly.pdf', contentType: 'application/pdf', content: pdf },
        { filename: 'weekly.json', contentType: 'application/json', content: json },
      ],
    });
    expect(mime).toContain('To: test1@example.com,\r\n test2@example.com');
    expect(mime).toContain(Buffer.from('自主検査と日常点検の PDF と JSON\r\n').toString('base64'));
    expect(mime.match(/Content-Disposition: attachment;/g)).toHaveLength(2);
    expect(mime).toContain('Content-Type: application/pdf;');
    expect(mime).toContain(pdf.toString('base64'));
    expect(mime).toContain('Content-Type: application/json;');
    expect(mime.replaceAll('\r\n', '')).toContain(json.toString('base64'));
  });
});
