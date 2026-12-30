import { posix } from 'node:path';

import { stocktakePartMatchKey, stocktakeSamePartTargets } from '@raspi-system/slip-match-core';
import { parse } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { z } from 'zod';

import { decodeCsvText } from '../../lib/decode-csv-text.js';
import { decodeXmlText } from '../../lib/decode-xml-text.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { isSerializationFailure } from '../../lib/serialization-failure.js';
import { assertZipExpansionWithinBudget } from '../../lib/zip-expansion-budget.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../production-schedule/seiban-machine-display-names.service.js';

import { findStocktakeSchedulePairs, lockStocktakeParts, stocktakeMachineName } from './stocktake-targets.js';

const headers = ['機種名', '製番', '品名', '個数', '品番'] as const;

export type StocktakeImportRow = {
  line: number;
  machineName: unknown;
  fseiban: unknown;
  partName: unknown;
  quantity: unknown;
  fhincd: unknown;
  error?: string;
};

const noNullBytes = (value: string) => !value.includes('\0');
const requiredText = (label: string, max: number) => z.string({ error: label + 'を入力してください' })
  .trim().min(1, label + 'を入力してください').max(max, label + 'は' + max + '文字以内で入力してください')
  .refine(noNullBytes, label + 'に使えない文字があります');
const importKeySchema = z.object({
  fseiban: requiredText('製番', 100).transform(value => value.toUpperCase()),
  fhincd: requiredText('品番', 100).transform(value => value.toUpperCase())
});
const importRowSchema = importKeySchema.extend({
  machineName: z.string().trim().max(200, '機種名は200文字以内で入力してください')
    .refine(noNullBytes, '機種名に使えない文字があります').nullish().transform(value => value || null),
  partName: requiredText('品名', 300),
  quantity: z.preprocess(value => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return !trimmed ? null : /^[+-]?\d+$/.test(trimmed) ? Number(trimmed) : value;
    }
    return value ?? null;
  }, z.int32({ error: '個数は整数で入力してください' }).nullable())
});

type CsvRecord = { record: string[]; info: { lines: number }; raw: string };

export function parseStocktakeCsv(bytes: Buffer): StocktakeImportRow[] {
  let records: CsvRecord[];
  try {
    // csv-parse's sync type does not account for info/raw wrapping a record.
    records = parse(decodeCsvText(bytes), {
      trim: true, skip_empty_lines: true, relax_column_count: true, info: true, raw: true
    }) as unknown as CsvRecord[];
  } catch (error) {
    const { lines } = error as { lines?: number };
    throw new ApiError(400, lines ? lines + '行目のCSV形式を確認してください' : 'CSV形式を確認してください');
  }
  const columns = records.shift()?.record ?? [];
  if (headers.some(header => columns.indexOf(header) === -1 || columns.indexOf(header) !== columns.lastIndexOf(header))) {
    throw new ApiError(400, 'CSVの見出しに「機種名、製番、品名、個数、品番」が必要です');
  }
  const [machine, seiban, name, quantity, hin] = headers.map(header => columns.indexOf(header));
  return records.map(({ record, info, raw }) => ({
    line: info.lines - (raw.replace(/^(?:[ \t]*(?:\r\n|\r|\n))+|(?:\r\n|\r|\n)$/g, '').match(/\r\n|\r|\n/g)?.length ?? 0),
    machineName: record[machine],
    fseiban: record[seiban],
    partName: record[name],
    quantity: record[quantity],
    fhincd: record[hin],
    ...(record.length !== columns.length ? { error: '列数が見出しと一致しません' } : {})
  }));
}

export async function importStocktakeTargets(rows: readonly StocktakeImportRow[]) {
  const errors: { line: number; reason: string }[] = [];
  const seen = new Set<string | null>();
  const valid = rows.flatMap((row, sortOrder) => {
    const parsed = importRowSchema.safeParse(row);
    const parts = parsed.success ? parsed.data : importKeySchema.safeParse(row).data;
    if (parts) {
      const key = stocktakePartMatchKey(parts);
      if (seen.has(key)) {
        errors.push({ line: row.line, reason: '同じ製番・品番の行がすでにあります' });
        return [];
      }
      seen.add(key);
    }
    if (row.error || !parsed.success) {
      const reason = row.error || parsed.error?.issues.map(issue => issue.message).join('、') || '行を取り込めません';
      errors.push({ line: row.line, reason });
      return [];
    }
    return [{ ...parsed.data, sortOrder }];
  });
  return writeStocktakeTargets(valid, errors);
}

type TargetWrite = {
  fseiban: string; fhincd: string; machineName: string | null; partName: string | null; quantity: number | null; sortOrder: number;
};

const listLock = 'stocktake-list';
const importConflict = () => new ApiError(409, '別の更新と重なりました。もう一度取り込んでください');

async function writeStocktakeTargets(valid: TargetWrite[], errors: { line: number; reason: string }[]) {
  if (!valid.length) return { added: 0, updated: 0, errors };
  try {
    return await prisma.$transaction(async tx => {
      // 一覧消去が部品と逆順に行を変更しないよう、部品の鍵より先に取る。
      await tx.$executeRaw`SELECT pg_advisory_xact_lock_shared(hashtext(${listLock}))`;
      // Serializable だと鍵待ち前の一覧を読んでしまう。待ち終えてから確定済みの棚付き登録を読む。
      await lockStocktakeParts(tx, valid);
      // 製番ごとの既存の記録は1回だけ読み、作った記録も手元の一覧に足す。
      const existing = await tx.stocktakeTarget.findMany({
        where: { fseiban: { in: [...new Set(valid.map(row => row.fseiban))], mode: 'insensitive' } },
        select: { id: true, fseiban: true, fhincd: true }
      });
      const bySeiban = new Map<string, { id: string; fseiban: string | null; fhincd: string | null }[]>();
      const remember = (target: { id: string; fseiban: string | null; fhincd: string | null }) => {
        const key = (target.fseiban ?? '').toUpperCase();
        bySeiban.set(key, [...bySeiban.get(key) ?? [], target]);
      };
      existing.forEach(remember);
      let added = 0;
      for (const row of valid) {
        const { fseiban, fhincd, ...metadata } = row;
        const data = { ...metadata, listed: true };
        const matching = stocktakeSamePartTargets(bySeiban.get(fseiban.toUpperCase()) ?? [], row);
        if (matching.length) {
          const { count } = await tx.stocktakeTarget.updateMany({ where: { id: { in: matching.map(target => target.id) } }, data });
          if (count !== matching.length) throw importConflict();
          continue;
        }
        const created = await tx.stocktakeTarget.create({ data: { ...data, fseiban, fhincd }, select: { id: true } });
        remember({ id: created.id, fseiban, fhincd });
        added++;
      }
      return { added, updated: valid.length - added, errors };
    }, { isolationLevel: 'ReadCommitted', timeout: 60_000 });
  } catch (error) {
    if (isSerializationFailure(error)) {
      throw importConflict();
    }
    throw error;
  }
}

export type StocktakeXlsxRow = { line: number; fseiban: string; fhincd: string; quantity: number | null };

const xmlTags = (xml: string, tag: string) => [...xml.matchAll(new RegExp('<' + tag + '\\b([^>]*?)/?>', 'g'))].map(match => {
  const attrs: Record<string, string> = {};
  for (const [, key, value] of (match[1] ?? '').matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) attrs[key as string] = decodeXmlText(value as string);
  return attrs;
});
const emptySheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>';
const unreadable = () => new ApiError(400, 'エクセルファイルを読めません');

/** ExcelJS loads every sheet; real files are huge, so only the active sheet keeps its contents. */
async function loadActiveSheet(bytes: Buffer) {
  assertZipExpansionWithinBudget(bytes, { maxTotalUncompressedBytes: 160 * 1024 * 1024 });
  try {
    const zip = await JSZip.loadAsync(bytes);
    const workbookXml = await zip.file('xl/workbook.xml')?.async('string');
    const relsXml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
    if (!workbookXml || !relsXml) throw unreadable();
    const activeTab = Number(xmlTags(workbookXml, 'workbookView')[0]?.activeTab ?? 0) || 0;
    const sheets = xmlTags(workbookXml, 'sheet');
    const targets = new Map(xmlTags(relsXml, 'Relationship')
      .filter(rel => rel.TargetMode !== 'External').map(rel => [rel.Id, rel.Target ?? '']));
    const paths = sheets.map(sheet => {
      const target = targets.get(sheet['r:id'] ?? '') ?? '';
      return target && posix.normalize(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
    });
    const active = sheets[activeTab] ?? sheets[0];
    if (!active?.name) throw unreadable();
    const activePath = paths[sheets.indexOf(active)];
    for (const part of paths) if (part !== activePath && part.startsWith('xl/') && zip.file(part)) zip.file(part, emptySheet);
    zip.remove('xl/calcChain.xml');
    const loaded = await new ExcelJS.Workbook().xlsx.load(
      await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' }) as unknown as Parameters<ExcelJS.Xlsx['load']>[0]
    );
    const sheet = loaded.getWorksheet(active.name);
    if (!sheet) throw unreadable();
    return sheet;
  } catch (error) {
    throw error instanceof ApiError ? error : unreadable();
  }
}

function cellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value === 'object') {
    if ('richText' in value) return value.richText.map(run => run.text).join('').trim();
    if ('result' in value) return cellText(value.result as ExcelJS.CellValue);
    if ('text' in value) return cellText(value.text as ExcelJS.CellValue);
  }
  return '';
}

function cellQuantity(value: ExcelJS.CellValue) {
  const raw = value && typeof value === 'object' && 'result' in value ? value.result : value;
  return typeof raw === 'number' && Number.isInteger(raw) && Math.abs(raw) <= 2_147_483_647 ? raw : null;
}

export async function parseStocktakeXlsx(bytes: Buffer): Promise<{ sheetName: string; rows: StocktakeXlsxRow[] }> {
  const sheet = await loadActiveSheet(bytes);
  for (let headerRow = 1; headerRow <= Math.min(30, sheet.rowCount); headerRow++) {
    const texts = Array.from({ length: sheet.getRow(headerRow).cellCount }, (_, index) => cellText(sheet.getRow(headerRow).getCell(index + 1).value));
    const seiban = texts.indexOf('製番') + 1;
    const hin = (texts.indexOf('品目番号') + 1) || (texts.indexOf('品番') + 1);
    const quantity = hin ? texts.findIndex((text, index) => index + 1 > hin && text === '数量') + 1 : 0;
    if (!seiban || !hin || !quantity) continue;
    const rows: StocktakeXlsxRow[] = [];
    for (let line = headerRow + 1; line <= sheet.rowCount; line++) {
      const row = sheet.getRow(line);
      const fseiban = cellText(row.getCell(seiban).value);
      const fhincd = cellText(row.getCell(hin).value);
      if (fseiban || fhincd) rows.push({ line, fseiban, fhincd, quantity: cellQuantity(row.getCell(quantity).value) });
    }
    return { sheetName: sheet.name, rows };
  }
  throw new ApiError(400, '開いているシート「' + sheet.name + '」に見出し「製番、品目番号、数量」がありません');
}

export async function importStocktakeTargetsFromXlsx(rows: readonly StocktakeXlsxRow[]) {
  const errors: { line: number; reason: string }[] = [];
  const seen = new Set<string | null>();
  const checked = rows.flatMap((row, sortOrder) => {
    const parsed = importKeySchema.safeParse(row);
    if (!parsed.success) {
      errors.push({ line: row.line, reason: parsed.error.issues.map(issue => issue.message).join('、') });
      return [];
    }
    const key = stocktakePartMatchKey(parsed.data);
    if (seen.has(key)) {
      errors.push({ line: row.line, reason: '同じ製番・品番の行がすでにあります' });
      return [];
    }
    seen.add(key);
    return [{ ...parsed.data, line: row.line, quantity: row.quantity, sortOrder }];
  });
  const schedule = new Map((await findStocktakeSchedulePairs(checked)).map(part =>
    [part.fseiban.toUpperCase() + '\0' + part.fhincd.toUpperCase(), part]));
  const { machineNames } = await resolveSeibanMachineDisplayNamesBatched([...new Set([...schedule.values()].map(part => part.fseiban))]);
  const valid = checked.flatMap(({ line, ...row }) => {
    const part = schedule.get(row.fseiban + '\0' + row.fhincd);
    if (!part) {
      errors.push({ line, reason: '生産日程にありません' });
      return [];
    }
    return [{ ...row, machineName: stocktakeMachineName(machineNames[part.fseiban]), partName: part.partName || null }];
  });
  const result = await writeStocktakeTargets(valid, errors);
  return { ...result, errors: [...result.errors].sort((a, b) => a.line - b.line) };
}

const clearConflict = () => new ApiError(409, '別の更新と重なりました。もう一度実行してください');

export async function clearStocktakeList() {
  try {
    return await prisma.$transaction(async tx => {
      const [lock] = await tx.$queryRaw<{ acquired: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext(${listLock})) AS acquired`;
      if (!lock.acquired) throw clearConflict();
      const { count: deleted } = await tx.stocktakeTarget.deleteMany({
        where: {
          shelfCodeRaw: null, countedQuantity: null, transferOrderBarcodeRaw: null, actualSlipRaw: null,
          photos: { none: {} }
        }
      });
      const { count: unlisted } = await tx.stocktakeTarget.updateMany({ where: { listed: true }, data: { listed: false } });
      return { deleted, unlisted };
    }, { isolationLevel: 'Serializable' });
  } catch (error) {
    if (isSerializationFailure(error)) {
      throw clearConflict();
    }
    throw error;
  }
}
