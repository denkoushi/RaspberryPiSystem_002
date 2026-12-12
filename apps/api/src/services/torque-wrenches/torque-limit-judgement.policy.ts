import { Prisma } from '@prisma/client';

export type TorqueLimitPosition = 'UNDER' | 'WITHIN' | 'OVER';

/**
 * トルクの合否の芯。値と上下限を同じ単位のまま比べる(単位の換算は呼ぶ側が行う)。
 * 下限未満を先に見て、次に上限超えを見る。上下限は入れ替えないので、逆のときは WITHIN にならない。
 */
export function compareTorqueToLimits(
  value: Prisma.Decimal.Value,
  lowerLimit: Prisma.Decimal.Value,
  upperLimit: Prisma.Decimal.Value
): TorqueLimitPosition {
  const measured = new Prisma.Decimal(value);
  if (measured.lt(lowerLimit)) return 'UNDER';
  if (measured.gt(upperLimit)) return 'OVER';
  return 'WITHIN';
}

/** 組立のトルク記録の合否(上下限の内側なら OK)。手入力・機器入力・管理者の例外入力で共通。 */
export function isTorqueWithinLimits(
  value: Prisma.Decimal.Value,
  lowerLimit: Prisma.Decimal.Value,
  upperLimit: Prisma.Decimal.Value
): boolean {
  return compareTorqueToLimits(value, lowerLimit, upperLimit) === 'WITHIN';
}
