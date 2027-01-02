import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { isBlankValue, parseDecimal } from './self-inspection/shared.js';

import type { PatchSheetInput } from './part-measurement-sheet.service.js';

/**
 * 画面が知らない値を上書き・削除する要求を断る。「今の値 = 送る値」は自分の保存の再送なので通す。
 * 1つでも食い違えば、要求全体を断る。
 * 知っている値は、先頭が保存済みの値、2つ目からは送ったが届いたか分からない値。
 * 保存済みの値は、送った値があるときは保存の時刻も同じなら認める(別の端末が元の値へ戻したのと見分けるため)。
 * 送った値は、その後に別の端末が占有していれば最後の1つだけ認める。時刻の無い個数も同じ。
 */
export function assertKnownValues(
  current: {
    quantity: number | null;
    editLockClientDeviceId: string | null;
    results: Array<{ pieceIndex: number; templateItemId: string; value: Prisma.Decimal | null; updatedAt: Date }>;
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
  const currentCells = new Map(current.results.map((r) => [key(r), r]));
  const currentValue = (k: string) => currentCells.get(k)?.value ?? null;
  const knownCells = new Map(base.results.map((r) => [key(r), r]));
  const isKnown = (k: string) => {
    const [saved = null, ...sent] = knownCells.get(k)?.values ?? [];
    const now = currentCells.get(k);
    const untouched = sent.length === 0 || !now || now.updatedAt.toISOString() === knownCells.get(k)?.savedAt;
    return (untouched && same(currentValue(k), saved)) || trusted(sent).some((v) => same(currentValue(k), v));
  };

  const nextQuantity = input.quantity;
  const quantityConflict = nextQuantity === undefined
    ? current.quantity !== null && (input.results ?? []).some((r) => r.pieceIndex >= current.quantity!)
    : nextQuantity !== current.quantity && !trusted(base.quantities ?? [null]).includes(current.quantity);
  const cells = (input.results ?? []).filter((r) => !same(currentValue(key(r)), r.value) && !isKnown(key(r)));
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
        value: currentValue(key(r))?.toString() ?? null,
        savedAt: currentCells.get(key(r))?.updatedAt.toISOString()
      }))
    },
    'PART_MEASUREMENT_VALUE_CONFLICT'
  );
}
