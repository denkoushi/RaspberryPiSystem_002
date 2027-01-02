import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { isBlankValue, parseDecimal } from './self-inspection/shared.js';

import type { PatchSheetInput } from './part-measurement-sheet.service.js';

/**
 * 画面が知らない値を上書き・削除する要求を断る。「今の値 = 送る値」は自分の保存の再送なので通す。
 * 1つでも食い違えば、要求全体を断る。
 * 知っている値が複数あるのは、前の保存の応答を失ったとき。その後に別の端末が占有していれば、
 * 最後に送った値だけを自分の値と認める(別の端末が元の値へ戻したのと見分けられないため)。
 */
export function assertKnownValues(
  current: {
    quantity: number | null;
    editLockClientDeviceId: string | null;
    results: Array<{ pieceIndex: number; templateItemId: string; value: Prisma.Decimal | null }>;
  },
  input: PatchSheetInput,
  clientDeviceId: string | null | undefined
): void {
  const { base } = input;
  if (!base) return;
  const heldByOther = Boolean(clientDeviceId && current.editLockClientDeviceId && current.editLockClientDeviceId !== clientDeviceId);
  const trusted = <T>(values: T[]) => (heldByOther ? values.slice(-1) : values);
  const key = (r: { pieceIndex: number; templateItemId: string }) => `${r.pieceIndex}:${r.templateItemId}`;
  const same = (a: Prisma.Decimal | null, b: string | number | null | undefined) => {
    if (a === null || isBlankValue(b)) return a === null && isBlankValue(b);
    return parseDecimal(b)?.equals(a) ?? false;
  };
  const currentValues = new Map(current.results.map((r) => [key(r), r.value]));
  const knownValues = new Map(base.results.map((r) => [key(r), r.values]));
  const isKnown = (k: string) => trusted(knownValues.get(k) ?? [null]).some((v) => same(currentValues.get(k) ?? null, v));

  const nextQuantity = input.quantity;
  const quantityConflict = nextQuantity === undefined
    ? current.quantity !== null && (input.results ?? []).some((r) => r.pieceIndex >= current.quantity!)
    : nextQuantity !== current.quantity && !trusted(base.quantities ?? [null]).includes(current.quantity);
  const cells = (input.results ?? []).filter((r) => !same(currentValues.get(key(r)) ?? null, r.value) && !isKnown(key(r)));
  const removed = typeof nextQuantity !== 'number'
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
