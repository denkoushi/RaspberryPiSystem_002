import { parse } from 'csv-parse/sync';
import { z } from 'zod';

import { decodeCsvText } from '../../lib/decode-csv-text.js';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { isSerializationFailure } from '../../lib/serialization-failure.js';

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
  const seen = new Set<string>();
  const valid = rows.flatMap((row, sortOrder) => {
    const parsed = importRowSchema.safeParse(row);
    const parts = parsed.success ? parsed.data : importKeySchema.safeParse(row).data;
    if (parts) {
      const key = parts.fseiban + '\0' + parts.fhincd;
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
  if (!valid.length) return { added: 0, updated: 0, errors };

  try {
    return await prisma.$transaction(async tx => {
      let added = 0;
      for (const row of valid) {
        const { fseiban, fhincd, ...metadata } = row;
        const data = { ...metadata, fseiban, fhincd, listed: true };
        const { count } = await tx.stocktakeTarget.updateMany({
          where: { fseiban: { equals: fseiban, mode: 'insensitive' }, fhincd: { equals: fhincd, mode: 'insensitive' } },
          data
        });
        if (!count) {
          await tx.stocktakeTarget.create({ data });
          added++;
        }
      }
      return { added, updated: valid.length - added, errors };
    }, { isolationLevel: 'Serializable', timeout: 60_000 });
  } catch (error) {
    if (isSerializationFailure(error)) {
      throw new ApiError(409, '別の更新と重なりました。もう一度取り込んでください');
    }
    throw error;
  }
}

export async function clearStocktakeList() {
  try {
    return await prisma.$transaction(async tx => {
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
      throw new ApiError(409, '別の更新と重なりました。もう一度実行してください');
    }
    throw error;
  }
}
