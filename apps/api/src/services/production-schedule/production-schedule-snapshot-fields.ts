import type { Prisma } from '@prisma/client';

/** rowData から外寸らしき列を探す（環境差に耐える複数キー）。 */
const OUTSIDE_DIMENSION_ROW_DATA_KEYS = [
  'FGAISUN',
  'FSUNPO',
  'FGAISUNPO',
  'OutsideDimensions',
  'GAISUN',
  'FGAISUNKEI',
] as const;

/**
 * 外寸表示用: 前後空白除去・連続空白を1つに（カード内の固定レイアウト向け）。
 */
export function normalizeOutsideDimensionsDisplay(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function extractOutsideDimensionsDisplay(rowData: Record<string, unknown>): string | null {
  for (const key of OUTSIDE_DIMENSION_ROW_DATA_KEYS) {
    const v = rowData[key];
    if (typeof v === 'string') {
      const s = normalizeOutsideDimensionsDisplay(v);
      if (s.length > 0) return s;
    }
    if (typeof v === 'number' && Number.isFinite(v)) {
      return String(v);
    }
  }
  return null;
}

/** 日程行の主な列を、正規化せずに元の値のまま返す。列が無ければ null。 */
export type ProductionScheduleRowKeyFields = {
  manufacturingOrderNo: Prisma.JsonValue; // ProductNo
  seiban: Prisma.JsonValue; // FSEIBAN
  partCode: Prisma.JsonValue; // FHINCD
  partName: Prisma.JsonValue; // FHINMEI
  resourceCode: Prisma.JsonValue; // FSIGENCD
  processOrder: Prisma.JsonValue; // FKOJUN
};

export function readProductionScheduleRowKeyFields(
  rowData: Prisma.JsonValue | Record<string, unknown> | null | undefined
): ProductionScheduleRowKeyFields {
  const fields = (rowData ?? {}) as Record<string, Prisma.JsonValue | undefined>;
  return {
    manufacturingOrderNo: fields.ProductNo ?? null,
    seiban: fields.FSEIBAN ?? null,
    partCode: fields.FHINCD ?? null,
    partName: fields.FHINMEI ?? null,
    resourceCode: fields.FSIGENCD ?? null,
    processOrder: fields.FKOJUN ?? null,
  };
}
