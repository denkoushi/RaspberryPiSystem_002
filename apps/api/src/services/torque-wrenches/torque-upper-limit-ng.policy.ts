import { Prisma } from '@prisma/client';
import { TorqueUnitConverter, UnsupportedTorqueUnitError } from './torque-unit-converter.js';

export const UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD = 3;

type BoltLimit = {
  upperLimit: Prisma.Decimal.Value;
  unit: string;
};

type TorqueReading = {
  value: Prisma.Decimal.Value | null;
  valueNm: Prisma.Decimal.Value | null;
};

type TorqueRecordForUpperLimitCount = TorqueReading & {
  templateBoltId: string;
  judgement: string;
  ignoredReason: string | null;
};

function upperLimitInNewtonMetres(bolt: BoltLimit): Prisma.Decimal | null {
  try {
    return TorqueUnitConverter.toNewtonMetres(bolt.upperLimit, bolt.unit);
  } catch (error) {
    if (error instanceof UnsupportedTorqueUnitError) return null;
    throw error;
  }
}

/**
 * 上限を超えた読みか。N·m の値があれば N·m で比べる(機器入力は単位がボルトと違うことがある)。
 * N·m の値が無い過去の手入力の行は、ボルトの単位で打った値として比べる。
 */
function exceedsUpperLimit(reading: TorqueReading, bolt: BoltLimit, upperNm: Prisma.Decimal | null): boolean {
  if (reading.valueNm !== null && upperNm !== null) {
    return new Prisma.Decimal(reading.valueNm).gt(upperNm);
  }
  if (reading.value === null) return false;
  return new Prisma.Decimal(reading.value).gt(new Prisma.Decimal(bolt.upperLimit));
}

/**
 * 同じ締付箇所で上限を超えた NG の回数(今回の読みを含む)。手入力と機器入力で同じ数え方をする。
 * 取り込み直し(ignoredReason のある行)は数えない。
 */
export function countUpperLimitNgAttempts(
  records: readonly TorqueRecordForUpperLimitCount[],
  boltId: string,
  bolt: BoltLimit,
  current: TorqueReading | null
): number {
  const upperNm = upperLimitInNewtonMetres(bolt);
  const previous = records.filter(
    (record) =>
      record.templateBoltId === boltId &&
      record.judgement === 'NG' &&
      record.ignoredReason === null &&
      exceedsUpperLimit(record, bolt, upperNm)
  ).length;
  return previous + (current && exceedsUpperLimit(current, bolt, upperNm) ? 1 : 0);
}
