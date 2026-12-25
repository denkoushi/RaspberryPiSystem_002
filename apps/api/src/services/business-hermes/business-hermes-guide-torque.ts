import { Prisma } from '@prisma/client';

import { toNewtonMetresOrNull } from '../torque-wrenches/torque-upper-limit-ng.policy.js';

type GuideBolt = {
  nominalTorque: Prisma.Decimal;
  lowerLimit: Prisma.Decimal;
  upperLimit: Prisma.Decimal;
  unit: string;
};

type ReadNumber = {
  /** torque: 単位か見出しからトルクと分かる数。tolerance: ± の後の数。bare: 何の数か書かれていない数。 */
  kind: 'torque' | 'tolerance' | 'bare';
  /** torque と tolerance は N·m 換算。読めない単位は null。 */
  value: Prisma.Decimal | null;
};

const NUMBER = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const RANGE = String.raw`[〜~\-‐‑–—−]|から`;
const SEPARATORS = '·・⋅∙•.\\-‐‑−*×';
const TORQUE_UNIT = String.raw`[(\s]*((?:kgf?|gf|lbf?|ozf?|[ckm]?N)\s*[${SEPARATORS}]?\s*(?:[cm]?m|ft|in)|(?:ニュートン|キログラム)[^\s\d、。]*)(?![A-Za-z])`;
/** 「M8x25」「bolt-3」「TEST-0001」のように文字とつながった数字は値ではない。「N·m-26」の 26 は値。 */
const IDENTIFIER = new RegExp(String.raw`M\s*\d+(?:\.\d+)?(?:\s*[x×*]\s*\d+(?:\.\d+)?)+|(?<![A-Za-z])(?<![A-Za-z][${SEPARATORS}])(?!c?m[-−])(?!(?:kgf?|[ckm]?N)[${SEPARATORS}]?c?m(?![A-Za-z]))[A-Za-z][\w.×*-]*\d[\w.×*-]*`, 'gi');
const STARTS_WITH_TORQUE_UNIT = new RegExp(`^${TORQUE_UNIT}`, 'i');
const STARTS_WITH_RANGE_END = new RegExp(String.raw`^\s*(?:${RANGE})\s*${NUMBER}${TORQUE_UNIT}`, 'i');
const STARTS_WITH_OTHER_UNIT = /^\s*(?:[A-Za-zμ℃°%]|回|本|個|つ|点|周|台|枚|番|段|[箇かカヶ]所|ページ|秒|分|時|度)/;
/** 「N/m」「newton meters」のように、トルクのつもりでも換算できない単位。力の「500 N」は含めない。 */
const STARTS_WITH_UNREADABLE_UNIT = /^\s*(?:[ckm]?N\s*\/|newton[\s-]*met)/i;
const ENDS_WITH_TORQUE = /トルク[^\d、。]{0,8}$/;
const STARTS_WITH_UNKNOWN_UNIT = /^\s*(?!(?:mm|cm|kg|min|sec|rpm|[km]Pa)(?![A-Za-z]))[A-Za-z]/i;
/** 値に付いた負号。範囲や箇条書きのハイフンは除く。 */
const ENDS_WITH_MINUS = /(?:^|[^\dA-Za-z)#℃°%。\s])\s*[-−]$/;
const ENDS_WITH_LABEL = new RegExp(
  String.raw`(?:トルク|基準値?|規定値?|正式値|管理値|目標値?|設定値?|目安|下限値?|上限値?|範囲|規格)[^\d、。]{0,8}(?:${NUMBER}\s*(?:${RANGE})\s*)?$`
);
const ENDS_WITH_COUNTER_NAME = /(?:ボルト|マーカー|丸数字|番号|手順|ページ)\s*$/;

/** N·m に換算する。読めない単位は null。 */
const toNewtonMetres = (value: Prisma.Decimal.Value, unit: string) =>
  toNewtonMetresOrNull(value, unit.replace(new RegExp(`[${SEPARATORS}]`, 'g'), '·'));

function readNumbers(source: string, defaultUnit: string): ReadNumber[] {
  const text = source.normalize('NFKC').replace(IDENTIFIER, '#');
  return [...text.matchAll(new RegExp(NUMBER, 'g'))].flatMap((match): ReadNumber[] => {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40);
    const value = `${ENDS_WITH_MINUS.test(before) ? '-' : ''}${match[0].replaceAll(',', '')}`;
    const unit = (STARTS_WITH_TORQUE_UNIT.exec(after) ?? STARTS_WITH_RANGE_END.exec(after))?.[1];
    if (/±\s*$/.test(before)) return [{ kind: 'tolerance', value: toNewtonMetres(value, unit ?? defaultUnit) }];
    if (unit) return [{ kind: 'torque', value: toNewtonMetres(value, unit) }];
    if (STARTS_WITH_UNREADABLE_UNIT.test(after) || (ENDS_WITH_TORQUE.test(before) && STARTS_WITH_UNKNOWN_UNIT.test(after))) return [{ kind: 'torque', value: null }];
    if (STARTS_WITH_OTHER_UNIT.test(after)) return [];
    if (ENDS_WITH_LABEL.test(before) && !ENDS_WITH_COUNTER_NAME.test(before)) return [{ kind: 'torque', value: toNewtonMetres(value, defaultUnit) }];
    return [{ kind: 'bare', value: new Prisma.Decimal(value) }];
  });
}

/**
 * 作業中のボルトの正式値で裏付けられないトルクが案内に含まれるか。誤った値を作業者に見せないための確認。
 * 手順本文だけにあるトルクは別のボルトの値や読み違いのことがあるので、基準値と並べて示すときだけ認める。
 * 何の数か書かれていない数は、案内役に渡した情報のどこかにあれば認める。
 * context は案内役に渡した項目(製番、丸数字、ボルトの呼び、手順本文など)。
 */
export function hasUnsupportedTorque(message: string, bolt: GuideBolt, procedureBody: string, context: string[]): boolean {
  const convert = (value: Prisma.Decimal) => toNewtonMetres(value, bolt.unit);
  const has = (values: Array<Prisma.Decimal | null>, value: Prisma.Decimal) => values.some((candidate) => candidate?.equals(value));
  const stated = readNumbers(message, bolt.unit);
  const inBody = readNumbers(procedureBody, bolt.unit);
  const nominal = convert(bolt.nominalTorque);
  const official = [nominal, convert(bolt.lowerLimit), convert(bolt.upperLimit)];
  const tolerances = [convert(bolt.nominalTorque.minus(bolt.lowerLimit)), convert(bolt.upperLimit.minus(bolt.nominalTorque))];
  const statesNominal = nominal !== null && stated.some(({ kind, value }) => kind === 'torque' && value?.equals(nominal));
  const torques = statesNominal ? [...official, ...inBody.filter(({ kind }) => kind === 'torque').map(({ value }) => value)] : official;
  const bares = [
    bolt.nominalTorque, bolt.lowerLimit, bolt.upperLimit,
    ...context.flatMap((text) => readNumbers(text, bolt.unit)).filter(({ kind }) => kind === 'bare').map(({ value }) => value)
  ];
  return stated.some(({ kind, value }) => {
    if (value === null) return true;
    if (kind === 'tolerance') return !tolerances.every((tolerance) => tolerance?.equals(value));
    return !has(kind === 'torque' ? torques : bares, value);
  });
}
