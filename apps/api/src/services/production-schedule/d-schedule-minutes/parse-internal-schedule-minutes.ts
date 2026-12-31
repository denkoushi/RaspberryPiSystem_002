import ExcelJS from 'exceljs';
import { assertZipExpansionWithinBudget } from '../../../lib/zip-expansion-budget.js';

import { calendarDate, cellText, formulaWithoutResult, inferDate, normalize, plausibleDate, readDate, seibanText } from './date-cell.js';
import type { DScheduleMinutesBlock, DScheduleMinutesParseResult, DScheduleMinutesWarning } from './parse-d-schedule-minutes.js';

function readPartsDate(cell: ExcelJS.Cell, meetingDate: string, date1904: boolean | undefined, onAmbiguous: () => void) {
  // Only one allowlisted annotation may surround a single complete date.
  const text = normalize(cellText(cell));
  const annotated = text.match(/^(?:最短で\s*((?:\d{4}\/)?\d{1,2}\/\d{1,2})|((?:\d{4}\/)?\d{1,2}\/\d{1,2})\s*(?:\?|目標|必須|以降|停止中|回答あり))$/);
  if (!annotated) return readDate(cell, meetingDate, date1904, onAmbiguous, true);
  const parts = (annotated[1] ?? annotated[2]).split('/').map(Number);
  const [month, day] = parts.slice(-2);
  let ambiguous = false;
  const date = parts.length === 3 ? calendarDate(parts[0], month, day)
    : inferDate(month, day, meetingDate, () => { ambiguous = true; onAmbiguous(); });
  if (ambiguous) return { date: null, invalid: false };
  return date && plausibleDate(date, meetingDate) ? { date, invalid: false } : { date: null, invalid: true };
}

// Match the D company parser's nearest-year inference for meeting dates.
function dateFromMMDD(mmdd: string, receivedAt: Date): string | null {
  const month = Number(mmdd.slice(0, 2));
  const day = Number(mmdd.slice(2));
  const year = receivedAt.getUTCFullYear();
  return [year - 1, year, year + 1]
    .map((candidate) => calendarDate(candidate, month, day))
    .filter((date): date is string => date !== null)
    .sort((a, b) => Math.abs(Date.parse(a) - receivedAt.getTime()) - Math.abs(Date.parse(b) - receivedAt.getTime()))[0] ?? null;
}

export async function parseInternalScheduleMinutesXlsx(input: {
  buffer: Buffer; filename: string; receivedAt: Date | null; subject?: string;
}): Promise<DScheduleMinutesParseResult> {
  const warnings: DScheduleMinutesWarning[] = [];
  const fatal = (reason: string): DScheduleMinutesParseResult => ({ ok: false, reason, warnings });
  const workbook = new ExcelJS.Workbook();
  try {
    assertZipExpansionWithinBudget(input.buffer);
    await workbook.xlsx.load(input.buffer as unknown as ExcelJS.Buffer);
  } catch {
    return fatal('INVALID_XLSX');
  }
  const receivedAt = input.receivedAt && Number.isFinite(input.receivedAt.getTime()) ? input.receivedAt : null;
  const candidates = workbook.worksheets.flatMap((sheet) => {
    const match = normalize(sheet.name).replace(/\s+/g, '').match(/^(\d{4})結果$/);
    if (!match || !calendarDate(2000, Number(match[1].slice(0, 2)), Number(match[1].slice(2)))) return [];
    return [{ sheet, mmdd: match[1], date: receivedAt ? dateFromMMDD(match[1], receivedAt) : null }];
  });
  const selected = candidates.sort((a, b) => (b.date ?? b.mmdd).localeCompare(a.date ?? a.mmdd))[0];
  if (!selected) return fatal('MISSING_HEADERS');
  const { sheet } = selected;
  const compact = (cell: ExcelJS.Cell) => normalize(cellText(cell)).replace(/\s+/g, '');
  const seibanPattern = /^([A-Z0-9]{8})(?=$|[\s(])(.*)$/s;
  const sectionCellText = (cell: ExcelJS.Cell) => cell.master.address === cell.address ? seibanText(cell) : '';
  const isSectionKey = (text: string, purpose: 'inherit' | 'warn', hasOtherValue = false) => {
    const key = seibanPattern.exec(text)?.[1];
    if (purpose === 'inherit') return Boolean(key);
    // A short identifier or a date-like number needs a second value to suggest a skipped data row.
    if (!key) return hasOtherValue && /^[A-Z0-9]{7}$/.test(text) && /\d/.test(text);
    const ymd = key.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (ymd && meetingDate) {
      const date = calendarDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
      if (date && plausibleDate(date, meetingDate)) return hasOtherValue;
    }
    return true;
  };
  const sectionPattern = /^【.*】$/;
  const headersAt = (row: ExcelJS.Row) => {
    const headers = new Map<string, number>();
    let duplicate = false;
    row.eachCell((cell, column) => {
      const label = compact(cell);
      if (label !== '製番' && label !== '部品') return;
      if (headers.has(label)) duplicate = true;
      headers.set(label, column);
    });
    return { seiban: headers.get('製番'), parts: headers.get('部品'), duplicate };
  };
  type Columns = { seiban: number; parts: number };
  let columns: Columns | undefined;
  // Only this subsection omits its header. Both surrounding tables must agree on the layout.
  const continuesTable = (row: number, previous: Columns) => {
    if (row >= sheet.rowCount || sheet.getRow(row + 1).hidden) return false;
    const firstKey = sheet.getCell(row + 1, previous.seiban);
    if (!isSectionKey(sectionCellText(firstKey), 'inherit')) return false;
    const matchesNearestHeader = (step: -1 | 1) => {
      for (let index = row + step; index >= 1 && index <= sheet.rowCount; index += step) {
        if (sectionPattern.test(compact(sheet.getCell(index, 1)))) return false;
        const current = sheet.getRow(index);
        const header = headersAt(current);
        if (header.seiban || header.parts) {
          return !current.hidden && !header.duplicate && header.seiban === previous.seiban && header.parts === previous.parts;
        }
      }
      return false;
    };
    return matchesNearestHeader(-1) && matchesNearestHeader(1);
  };
  const blocks: DScheduleMinutesBlock[] = [];
  const warn = (code: string, seiban: string | null, cell: ExcelJS.Cell) => {
    warnings.push({ code, seiban, cell: cell.address, rawText: cellText(cell) || null });
  };
  const b1 = sheet.getCell('B1').master.value;
  const filenameMMDD = normalize(input.filename).match(/_(\d{4})(?!\d)/)?.[1];
  const meetingDate = b1 instanceof Date && Number.isFinite(b1.getTime()) ? b1.toISOString().slice(0, 10)
    : receivedAt ? (filenameMMDD ? dateFromMMDD(filenameMMDD, receivedAt) : null) ?? selected.date : null;
  let headerFound = false;
  let pendingSection: { cell: ExcelJS.Cell; hasContent: boolean; hasKey: boolean } | undefined;
  const finishSection = (beforeHeader: boolean) => {
    // Notes can precede a section's own header. A skipped key still matters even if a new table follows.
    if (pendingSection && (beforeHeader ? pendingSection.hasKey : pendingSection.hasContent)) {
      warn('UNREADABLE_SECTION', null, pendingSection.cell);
    }
    pendingSection = undefined;
  };
  for (let row = 1; row <= sheet.rowCount; row++) {
    const current = sheet.getRow(row);
    if (current.hidden) continue;
    const { seiban, parts } = headersAt(current);
    if (seiban && parts) {
      finishSection(true);
      columns = { seiban, parts };
      headerFound = true;
      continue;
    }
    const sectionCell = sheet.getCell(row, 1);
    const section = compact(sectionCell);
    if (sectionPattern.test(section)) {
      finishSection(false);
      const outsourced = section === '【外注組立】';
      if (!outsourced || !columns || !continuesTable(row, columns)) columns = undefined;
      if (outsourced && !columns) pendingSection = { cell: sectionCell, hasContent: false, hasKey: false };
      continue;
    }
    if (pendingSection && !pendingSection.hasKey && current.hasValues) {
      // Recognize a possible data row for the warning only. Never infer column positions from it.
      const values: string[] = [];
      current.eachCell((cell) => {
        const text = sectionCellText(cell);
        if (text) values.push(text);
      });
      pendingSection.hasContent ||= values.length > 0;
      pendingSection.hasKey = values.some((text) => isSectionKey(text, 'warn', values.length > 1));
    }
    if (!columns || !meetingDate) continue;
    const seibanCell = sheet.getCell(row, columns.seiban);
    const text = seibanText(seibanCell);
    if (!text) continue;
    if (formulaWithoutResult(seibanCell)) { warn('FORMULA_NO_RESULT', null, seibanCell); continue; }
    const match = text.match(seibanPattern);
    if (!match) { warn('INVALID_SEIBAN', null, seibanCell); continue; }
    const alias = match[2].match(/^\s*\(([A-Z0-9]{8})\)$/);
    if (match[2] && !alias) warn('UNREADABLE_ALIAS', match[1], seibanCell);
    const partsCell = sheet.getCell(row, columns.parts);
    const block: DScheduleMinutesBlock = {
      seiban: match[1], aliasSeibans: alias ? [alias[1]] : [], assignees: [], partsCompleteDate: null,
      outsourceMarks: [], surfaceSendOutDates: [], memo: null, sourceRow: row,
      rawPartsCompleteText: cellText(partsCell) || null
    };
    // The new sheet has neither outsource marks nor a processing calendar.
    if (Number(seibanCell.master.row) !== row || Number(partsCell.master.row) !== row) {
      warn('MERGED_ACROSS_BLOCKS', block.seiban, partsCell);
      continue;
    }
    if (partsCell.master.address === seibanCell.master.address) {
      warn('MERGED_ACROSS_HEADERS', block.seiban, partsCell);
    } else if (formulaWithoutResult(partsCell)) {
      warn('FORMULA_NO_RESULT', block.seiban, partsCell);
    } else if (/(?<!未)完$/.test(normalize(cellText(partsCell)))) {
      // 「完」「支給品以外完」 mean the parts are done; there is no date to read.
    } else {
      const parsed = readPartsDate(partsCell, meetingDate, workbook.properties.date1904,
        () => warn('AMBIGUOUS_YEAR', block.seiban, partsCell));
      if (parsed.invalid) warn('UNREADABLE_DATE', block.seiban, partsCell);
      block.partsCompleteDate = parsed.date;
    }
    blocks.push(block);
  }
  finishSection(false);
  if (!headerFound) return fatal('MISSING_HEADERS');
  if (!meetingDate) return fatal('NO_BASE_DATE');
  if (!blocks.length) return fatal('ZERO_BLOCKS');
  // As in the D company format, conflicting claims must not pick an arbitrary date.
  const claims = new Map<string, DScheduleMinutesBlock[]>();
  for (const block of blocks) for (const key of new Set([block.seiban, ...block.aliasSeibans])) {
    const entries = claims.get(key) ?? [];
    entries.push(block);
    claims.set(key, entries);
  }
  const accepted = new Set<string>();
  for (const [key, entries] of claims) {
    if (new Set(entries.map((block) => block.partsCompleteDate)).size > 1) {
      for (const block of entries) warnings.push({ code: 'DUPLICATE_SEIBAN', seiban: key, cell: null, rawText: block.rawPartsCompleteText });
    } else accepted.add(key);
  }
  const uniqueBlocks = blocks.flatMap((block) => {
    const keys = [...new Set([block.seiban, ...block.aliasSeibans])].filter((key) => accepted.delete(key));
    return keys.length ? [{ ...block, seiban: keys[0], aliasSeibans: keys.slice(1) }] : [];
  });
  return { ok: true, assigneeColumnFound: false, meetingDate, blocks: uniqueBlocks, warnings };
}
