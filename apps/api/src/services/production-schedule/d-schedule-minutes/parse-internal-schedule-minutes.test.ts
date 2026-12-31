import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';

import { summarizeMinutes } from './import-summary.js';
import { parseInternalScheduleMinutesXlsx } from './parse-internal-schedule-minutes.js';
import { makeOverDefaultBudgetZip } from '../../../lib/__tests__/zip-test-helpers.js';

function fixture(name = '1106結果') {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(name);
  sheet.getCell('A1').value = '日程会議事前資料';
  sheet.getCell('B1').value = new Date('2026-11-06Z');
  sheet.addRow(['【架空区分】', null, null, null, '進捗']);
  sheet.addRow(['製番', '製品名', '客先名', '台数', '出図', '部品', '組立・制御', '備考']);
  sheet.addRow(['BA1SB203\n(BA1SB202)', '架空製品', '架空客先', 1, null, 46338, '12/31', '【架空備考】']);
  return { workbook, sheet };
}
async function parse(workbook: ExcelJS.Workbook, filename = '日程会議議事録_1106.xlsx', receivedAt: Date | null = new Date('2026-11-07Z')) {
  return parseInternalScheduleMinutesXlsx({ buffer: Buffer.from(await workbook.xlsx.writeBuffer()), filename, receivedAt });
}

describe('internal schedule minutes parser', () => {
  it('reads repeated sections by headers, aliases and unformatted serials, ignoring hidden rows and unused columns', async () => {
    const { workbook, sheet } = fixture(' １１０６ 結果 ');
    sheet.addRow(['【別区分】']);
    sheet.addRow(['製品名', ' 部 品 ', '客先名', '製番']);
    sheet.addRow(['架空製品2', new Date('2026-11-13Z'), '架空客先2', 'BA1SB204']);
    sheet.addRow(['架空製品3', 46340, '架空客先3', 'BA1SB205']).hidden = true;
    const result = await parse(workbook);
    expect(result).toMatchObject({ ok: true, assigneeColumnFound: false, meetingDate: '2026-11-06', blocks: [
      { seiban: 'BA1SB203', aliasSeibans: ['BA1SB202'], partsCompleteDate: '2026-11-12', sourceRow: 4, assignees: [], outsourceMarks: [], surfaceSendOutDates: [], memo: null, rawPartsCompleteText: '46338' },
      { seiban: 'BA1SB204', partsCompleteDate: '2026-11-13', sourceRow: 7 }
    ], warnings: [] });
  });

  it('reads outsourced assembly between matching headers with the same date and alias rules', async () => {
    const { workbook, sheet } = fixture();
    sheet.addRow(['【 外注 組立 】']);
    sheet.addRow(['ZX000001(YY000001)', null, null, null, '12/28', '11/17', '12/29']);
    sheet.addRow(['ZX000002', null, null, null, null, '11/20完']);
    sheet.addRow(['ZX000003', null, null, null, null, '11月']);
    sheet.addRow(['ZX000004', null, null, null, null, '11/19']).hidden = true;
    sheet.addRow([]);
    sheet.addRow(['製番', null, null, null, null, '部 品']);
    sheet.addRow(['ZX000005', null, null, null, null, '11/18']);
    const result = await parse(workbook);
    if (!result.ok) throw new Error(result.reason);
    expect(result.blocks.slice(1)).toMatchObject([
      { seiban: 'ZX000001', aliasSeibans: ['YY000001'], partsCompleteDate: '2026-11-17', sourceRow: 6 },
      { seiban: 'ZX000002', partsCompleteDate: null },
      { seiban: 'ZX000003', partsCompleteDate: null },
      { seiban: 'ZX000005', partsCompleteDate: '2026-11-18' }
    ]);
    expect(result.warnings).toEqual([{ code: 'UNREADABLE_DATE', seiban: 'ZX000003', cell: 'F8', rawText: '11月' }]);
  });

  it.each(['other', 'moved', 'missing', 'hidden', 'interrupted', 'partial', 'partial before', 'hidden before',
    'duplicate before', 'duplicate after', 'hidden first key', 'no first key', 'no prior header'])(
    'does not borrow uncertain columns for a section (%s)', async (kind) => {
      const { workbook, sheet } = fixture();
      if (kind === 'no prior header') sheet.getRow(3).hidden = true;
      if (kind === 'partial before') sheet.addRow([null, null, null, null, null, null, '部品']);
      if (kind === 'hidden before') sheet.addRow(['製番', '部品']).hidden = true;
      if (kind === 'duplicate before') sheet.getCell('E3').value = '部品';
      const section = sheet.addRow([kind === 'other' ? '【別区分】' : '【外注組立】']);
      if (kind === 'no first key') sheet.addRow([null, '見出しのない行']);
      if (kind === 'hidden first key') sheet.addRow(['ZX000003']).hidden = true;
      sheet.addRow(['ZX000001', null, null, null, null, '11/17', '11/27']);
      if (kind === 'interrupted') sheet.addRow(['【別区分】']);
      if (kind === 'partial') sheet.addRow(['製番']);
      if (kind !== 'missing') {
        const header = sheet.addRow(kind === 'moved' ? ['製番', '部品'] : ['製番', null, null, null, null, '部品']);
        header.hidden = kind === 'hidden';
        if (kind === 'duplicate after') header.getCell(5).value = '部品';
        sheet.addRow(['ZX000002', '11/18', null, null, null, '11/18']);
      }
      const result = await parse(workbook);
      if (!result.ok) throw new Error(result.reason);
      expect(result.blocks.map((block) => block.seiban)).not.toContain('ZX000001');
      expect(result.warnings).toEqual(kind === 'other' ? [] : [
        { code: 'UNREADABLE_SECTION', seiban: null, cell: section.getCell(1).address, rawText: '【外注組立】' }
      ]);
      expect(summarizeMinutes(undefined, result.warnings).skipped).toBe(kind === 'other' ? 0 : 1);
    }
  );

  it.each(['', '注記', '製番', '部品', '２０２６１１１７', 'REMARKS', '1234567', '20261117 納入', '20231106', '20291106'])(
    'does not count a preamble before the actual headers as skipped data (%s)', async (preamble) => {
      const { workbook, sheet } = fixture();
      sheet.addRow(['【外注組立】']);
      const note = sheet.addRow(preamble ? [preamble] : []);
      // A seven-letter word must still be ignored when the row has a second value.
      if (preamble === 'REMARKS') note.getCell(2).value = '注記';
      sheet.addRow(['製番', '部品']);
      sheet.addRow(['ZX000001', '11/17']);
      const result = await parse(workbook);
      if (!result.ok) throw new Error(result.reason);
      expect(result.blocks[1]).toMatchObject({ seiban: 'ZX000001', partsCompleteDate: '2026-11-17' });
      expect(result.warnings).toEqual([]);
    }
  );

  it.each(['1234567', 'ＺＸ００００１', '20260230', '12345678', '20261117'])('warns without importing a possible skipped key (%s)', async (key) => {
    const { workbook, sheet } = fixture();
    sheet.addRow(['【外注組立】']);
    sheet.addRow([key, null, null, null, null, '11/16']);
    sheet.addRow(key.length === 7 ? ['製番', null, null, null, null, '部品'] : ['製番', '部品']);
    sheet.addRow(['ZX000002', '11/17', null, null, null, '11/17']);
    const result = await parse(workbook);
    if (!result.ok) throw new Error(result.reason);
    expect(result.blocks.slice(1).map((block) => block.seiban)).toEqual(['ZX000002']);
    expect(result.warnings).toEqual([{ code: 'UNREADABLE_SECTION', seiban: null, cell: 'A5', rawText: '【外注組立】' }]);
  });

  it.each(['20231105', '20291107'])('does not treat an isolated number outside the meeting date window as a note (%s)', async (key) => {
    const { workbook, sheet } = fixture();
    sheet.addRow(['【外注組立】']);
    sheet.addRow([key]);
    sheet.addRow(['製番', '部品']);
    const result = await parse(workbook);
    if (!result.ok) throw new Error(result.reason);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['UNREADABLE_SECTION']);
  });

  it('still warns once for skipped keys before a new table with different columns', async () => {
    const { workbook, sheet } = fixture();
    sheet.addRow(['【外注組立】']);
    sheet.addRow(['注意事項']);
    sheet.addRow([null, 'ＺＸ０００００１', '11/16']);
    sheet.addRow([null, 'ZX000002', '11/17']);
    sheet.addRow(['製番', '部品']);
    sheet.addRow(['ZX000003', '11/18']);
    const result = await parse(workbook);
    if (!result.ok) throw new Error(result.reason);
    expect(result.blocks.slice(1).map((block) => block.seiban)).toEqual(['ZX000003']);
    expect(result.warnings).toEqual([{ code: 'UNREADABLE_SECTION', seiban: null, cell: 'A5', rawText: '【外注組立】' }]);
  });

  it('does not infer a layout from a key merged into the first row from above', async () => {
    const { workbook, sheet } = fixture();
    sheet.addRow(['区分', '製番', '部品']);
    sheet.addRow(['【外注組立】', 'ZX000001']);
    sheet.addRow([null, null, '11/16']);
    sheet.mergeCells('B6:B7');
    sheet.addRow([null, 'ZX000002', '11/17']);
    sheet.addRow(['区分', '製番', '部品']);
    const result = await parse(workbook);
    if (!result.ok) throw new Error(result.reason);
    expect(result.blocks.map((block) => block.seiban)).toEqual(['BA1SB203']);
  });

  it('retains the conflict warnings when outsourced assembly disagrees with another section', async () => {
    const { workbook, sheet } = fixture();
    sheet.addRow(['【外注組立】']);
    sheet.addRow(['BA1SB203', null, null, null, null, '11/19']);
    sheet.addRow(['製番', null, null, null, null, '部品']);
    const result = await parse(workbook);
    if (!result.ok) throw new Error(result.reason);
    expect(result.blocks.map((block) => block.seiban)).toEqual(['BA1SB202']);
    expect(result.warnings.map((warning) => warning.code)).toEqual(['DUPLICATE_SEIBAN', 'DUPLICATE_SEIBAN']);
  });

  it('selects only the latest normalized result sheet, even with a newer preliminary sheet', async () => {
    const { workbook } = fixture('1030結果');
    const latest = workbook.addWorksheet('１１０６ 結果');
    latest.getCell('B1').value = new Date('2026-11-06Z');
    latest.addRow(['製番', '部品']); latest.addRow(['BA1SB999', '11/14']);
    const preliminary = workbook.addWorksheet('1113事前');
    preliminary.addRow(['製番', '部品']); preliminary.addRow(['BA1SB888', '11/15']);
    expect(await parse(workbook)).toMatchObject({ ok: true, meetingDate: '2026-11-06', blocks: [{ seiban: 'BA1SB999', partsCompleteDate: '2026-11-14' }] });
  });

  it.each(['完', '-', '', '支給品以外完', '客先支給品以外完', 'ﾚﾝﾀﾙ費のみ\n12月その他完'])('preserves raw text without inventing a date for %j', async (text) => {
    const { workbook, sheet } = fixture(); sheet.getCell('F4').value = text;
    const result = await parse(workbook);
    expect(result).toMatchObject({ ok: true, blocks: [{ partsCompleteDate: null, rawPartsCompleteText: text || null }] });
    if (result.ok) expect(result.warnings.map((warning) => warning.code)).toEqual(text && text !== '-' && !text.endsWith('完') ? ['UNREADABLE_DATE'] : []);
  });

  it.each([
    ['最短で10/29', '2026-10-29'],
    ['11/13以降', '2026-11-13'],
    ['11/20必須', '2026-11-20'],
    ['板金11/13', null],
    ['12/18回答あり', '2026-12-18'],
    ['11/12？', '2026-11-12'],
    ['2026/1/8停止中', '2026-01-08'],
    ['11/20以降', '2026-11-20'],
    ['フタ11/5', null],
    ['ﾚﾝﾀﾙ費のみ12月', null],
    ['10/10→５月', null],
    ['2月', null],
    ['1月以降', null],
    ['10/14目標', '2026-10-14'],
    ['11/10？12？', null],
    ['11/6？', '2026-11-06'],
    ['11/12?', '2026-11-12'],
    ['  最短で　１／８  ', '2027-01-08'],
    ['  ２０２６／１１／１２　？  ', '2026-11-12'],
    ['11/12　回答あり  ', '2026-11-12'],
    ['11/12？目標', null],
    ['最短で11/12以降', null],
    ['11/12予定', null],
    ['11/12 11/13必須', null],
    ['11/31必須', null],
    ['2022/11/12以降', null],
    ['7/13目標', null, 'AMBIGUOUS_YEAR']
  ])('reads only allowlisted single-date annotations for %j', async (text, date, warning) => {
    const { workbook, sheet } = fixture('1113結果');
    sheet.getCell('B1').value = new Date('2026-11-13Z');
    sheet.getCell('F4').value = text;
    const result = await parse(workbook, '日程会議議事録_1113.xlsx');
    expect(result).toMatchObject({ ok: true, meetingDate: '2026-11-13',
      blocks: [{ partsCompleteDate: date, rawPartsCompleteText: text }],
      warnings: date ? [] : [{ code: warning ?? 'UNREADABLE_DATE', seiban: 'BA1SB203', cell: 'F4', rawText: text }]
    });
    if (result.ok) expect(result.warnings).toHaveLength(date ? 0 : 1);
  });

  it.each([
    { b1: new Date('2026-11-05Z'), filename: 'anything.xlsx', receivedAt: null, expected: '2026-11-05' },
    { b1: null, filename: '日程会議議事録_1105.xlsx', receivedAt: new Date('2026-11-07Z'), expected: '2026-11-05' },
    { b1: null, filename: 'anything.xlsx', receivedAt: new Date('2026-11-07Z'), expected: '2026-11-06' },
    { b1: null, filename: '日程会議議事録_1106.xlsx', receivedAt: new Date('2026-01-07Z'), expected: '2025-11-06' }
  ])('resolves the meeting date from B1, filename or sheet: %j', async ({ b1, filename, receivedAt, expected }) => {
    const { workbook, sheet } = fixture(); sheet.getCell('B1').value = b1;
    expect(await parse(workbook, filename, receivedAt)).toMatchObject({ ok: true, meetingDate: expected });
  });

  it.each(['未完', '一部未完'])('warns about incomplete parts text %j instead of treating it as finished', async (text) => {
    const { workbook, sheet } = fixture(); sheet.getCell('F4').value = text;
    expect(await parse(workbook)).toMatchObject({ ok: true,
      blocks: [{ partsCompleteDate: null, rawPartsCompleteText: text }],
      warnings: [{ code: 'UNREADABLE_DATE', seiban: 'BA1SB203', cell: 'F4', rawText: text }]
    });
  });

  it.each([
    { name: '0102結果', filename: '日程会議議事録_0103.xlsx', received: '2026-12-30Z', expected: '2027-01-03' },
    { name: '0102結果', filename: 'anything.xlsx', received: '2026-12-30Z', expected: '2027-01-02' },
    { name: '1230結果', filename: 'anything.xlsx', received: '2027-01-02Z', expected: '2026-12-30' },
    { name: '0229結果', filename: 'anything.xlsx', received: '2027-12-30Z', expected: '2028-02-29' }
  ])('chooses the nearest valid year for filename/sheet dates: %j', async ({ name, filename, received, expected }) => {
    const { workbook, sheet } = fixture(name); sheet.getCell('B1').value = null;
    sheet.getCell('F4').value = '完';
    expect(await parse(workbook, filename, new Date(received))).toMatchObject({ ok: true, meetingDate: expected });
  });

  it('selects January after December across the year boundary', async () => {
    const { workbook, sheet } = fixture('1225結果'); sheet.getCell('B1').value = null;
    const older = workbook.addWorksheet('0102結果'); older.addRow(['製番', '部品']); older.addRow(['BA1SB888', '1/8']);
    expect(await parse(workbook, 'anything.xlsx', new Date('2027-01-01Z'))).toMatchObject({ ok: true, meetingDate: '2027-01-02', blocks: [{ seiban: 'BA1SB888' }] });
  });

  it('fails without any meeting date, and ignores workbooks without a result sheet or headers', async () => {
    const { workbook, sheet } = fixture(); sheet.getCell('B1').value = null;
    expect(await parse(workbook, 'anything.xlsx', null)).toMatchObject({ ok: false, reason: 'NO_BASE_DATE' });
    sheet.name = '1106事前';
    expect(await parse(workbook)).toMatchObject({ ok: false, reason: 'MISSING_HEADERS' });
    sheet.name = '1106結果'; sheet.getCell('F3').value = '他の列';
    expect(await parse(workbook)).toMatchObject({ ok: false, reason: 'MISSING_HEADERS' });
  });

  it('uses the existing year inference, plausibility check and formula warning', async () => {
    const { workbook, sheet } = fixture(); sheet.getCell('F4').value = '1/8';
    expect(await parse(workbook)).toMatchObject({ ok: true, blocks: [{ partsCompleteDate: '2027-01-08' }] });
    sheet.getCell('F4').value = new Date('1999-01-01Z');
    expect(await parse(workbook)).toMatchObject({ ok: true, blocks: [{ partsCompleteDate: null }], warnings: [{ code: 'UNREADABLE_DATE' }] });
    sheet.getCell('F4').value = { formula: 'TODAY()' };
    expect(await parse(workbook)).toMatchObject({ ok: true, blocks: [{ partsCompleteDate: null }], warnings: [{ code: 'FORMULA_NO_RESULT' }] });
  });

  it('rejects conflicting duplicate dates while retaining an independent alias', async () => {
    const { workbook, sheet } = fixture(); sheet.addRow(['BA1SB203', null, null, null, null, '11/15']);
    expect(await parse(workbook)).toMatchObject({ ok: true, blocks: [{ seiban: 'BA1SB202', partsCompleteDate: '2026-11-12' }], warnings: [{ code: 'DUPLICATE_SEIBAN' }, { code: 'DUPLICATE_SEIBAN' }] });
  });

  it('展開後の大きさが上限を超える xlsx は読み込まずに fatal にする', async () => {
    expect(await parseInternalScheduleMinutesXlsx({ buffer: await makeOverDefaultBudgetZip(), filename: '日程会議議事録_1106.xlsx', receivedAt: null })).toMatchObject({ ok: false, reason: 'INVALID_XLSX' });
  });
});
