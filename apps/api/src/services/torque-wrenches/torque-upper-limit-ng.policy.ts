import { Prisma } from '@prisma/client';
import { TorqueUnitConverter, UnsupportedTorqueUnitError } from './torque-unit-converter.js';

export const UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD = 3;

type BoltLimit = {
  upperLimit: Prisma.Decimal.Value;
  unit: string;
};

type TorqueReading = {
  value: Prisma.Decimal.Value | null;
  /** 記録された入力の単位。過去の手入力の行は無く、ボルトの単位で打った値とみなす。 */
  inputUnit: string | null;
};

type TorqueRecordForUpperLimitCount = TorqueReading & {
  templateBoltId: string;
  judgement: string;
  ignoredReason: string | null;
};

/** 換算できない単位のときは null。 */
export function toNewtonMetresOrNull(value: Prisma.Decimal.Value, unit: string): Prisma.Decimal | null {
  try {
    return TorqueUnitConverter.toNewtonMetres(value, unit);
  } catch (error) {
    if (error instanceof UnsupportedTorqueUnitError) return null;
    throw error;
  }
}

/**
 * 上限を超えた読みか。入力のそのままの値を N·m に換算して比べる(保存時に丸めた valueNm は使わない)。
 * 換算できない単位のときは、同じ単位どうしとして比べる。
 */
function exceedsUpperLimit(reading: TorqueReading, bolt: BoltLimit): boolean {
  if (reading.value === null) return false;
  const unit = reading.inputUnit ?? bolt.unit;
  const valueNm = toNewtonMetresOrNull(reading.value, unit);
  const upperNm = toNewtonMetresOrNull(bolt.upperLimit, bolt.unit);
  if (valueNm !== null && upperNm !== null) return valueNm.gt(upperNm);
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
  const previous = records.filter(
    (record) =>
      record.templateBoltId === boltId &&
      record.judgement === 'NG' &&
      record.ignoredReason === null &&
      exceedsUpperLimit(record, bolt)
  ).length;
  return previous + (current && exceedsUpperLimit(current, bolt) ? 1 : 0);
}

/**
 * 記録済みの1行が、エリアやり直しの要る NG か。記録した時の応答(requiresAreaRestart)と同じく、
 * その記録までの行(記録順に並んだ records の、その行まで)で数える。画面が後から作業データを読み直したときに使う。
 */
export function recordRequiresAreaRestart(
  records: readonly (TorqueRecordForUpperLimitCount & { id: string })[],
  record: TorqueRecordForUpperLimitCount & { id: string; accepted: boolean; overrideActorUsername: string | null },
  bolt: BoltLimit
): boolean {
  // 管理者の例外入力は、記録した時の応答でもやり直しを返さない。
  if (record.judgement !== 'NG' || record.accepted || record.ignoredReason !== null || record.overrideActorUsername !== null) {
    return false;
  }
  const upTo = records.slice(0, records.findIndex((candidate) => candidate.id === record.id) + 1);
  return countUpperLimitNgAttempts(upTo, record.templateBoltId, bolt, null) >= UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD;
}
