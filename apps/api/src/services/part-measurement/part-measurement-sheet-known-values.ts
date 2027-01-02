import { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';

import type { PatchSheetInput } from './part-measurement-sheet.service.js';

export function parseDecimal(value: string | number | null | undefined): Prisma.Decimal | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return new Prisma.Decimal(String(value));
  }
  const s = value.trim();
  if (s.length === 0) return null;
  try {
    return new Prisma.Decimal(s);
  } catch {
    return null;
  }
}

export function isBlankValue(value: string | number | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  return false;
}

/**
 * 画面が知らない値を上書き・削除する要求を断る。「今の値 = 送る値」は自分の保存の再送なので通す。
 * 1つでも食い違えば、要求全体を断る。
 */
export function assertKnownValues(
  current: {
    quantity: number | null;
    results: Array<{ pieceIndex: number; templateItemId: string; value: Prisma.Decimal | null }>;
  },
  input: PatchSheetInput
): void {
  const { base } = input;
  if (!base) return;
  const key = (r: { pieceIndex: number; templateItemId: string }) => `${r.pieceIndex}:${r.templateItemId}`;
  const same = (a: Prisma.Decimal | null, b: string | number | null | undefined) => {
    if (a === null || isBlankValue(b)) return a === null && isBlankValue(b);
    return parseDecimal(b)?.equals(a) ?? false;
  };
  const currentValues = new Map(current.results.map((r) => [key(r), r.value]));
  const knownValues = new Map(base.results.map((r) => [key(r), r.values]));
  const isKnown = (k: string) => (knownValues.get(k) ?? [null]).some((v) => same(currentValues.get(k) ?? null, v));

  const nextQuantity = input.quantity;
  const quantityConflict = nextQuantity === undefined
    ? current.quantity !== null && (input.results ?? []).some((r) => r.pieceIndex >= current.quantity!)
    : base.quantities !== undefined && nextQuantity !== current.quantity && !base.quantities.includes(current.quantity);
  const cells = (input.results ?? []).filter((r) => !same(currentValues.get(key(r)) ?? null, r.value) && !isKnown(key(r)));
  const removed = base.quantities === undefined || typeof nextQuantity !== 'number'
    ? []
    : current.results.filter((r) => r.pieceIndex >= nextQuantity && !isKnown(key(r)));
  if (!quantityConflict && cells.length === 0 && removed.length === 0) return;

  throw new ApiError(
    409,
    '別の端末が保存した値と食い違っています。',
    {
      // 消える行に知らない値があるときは、個数も選び直してもらう。
      ...(quantityConflict || removed.length > 0 ? { quantity: current.quantity } : {}),
      cells: [...cells, ...removed].map((r) => ({
        pieceIndex: r.pieceIndex,
        templateItemId: r.templateItemId,
        value: currentValues.get(key(r))?.toString() ?? null
      }))
    },
    'PART_MEASUREMENT_VALUE_CONFLICT'
  );
}
