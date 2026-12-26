import { Prisma } from '@prisma/client';

import { toNewtonMetresOrNull } from '../torque-wrenches/torque-upper-limit-ng.policy.js';

export type GuideBolt = {
  boltSpec: string;
  nominalTorque: Prisma.Decimal;
  lowerLimit: Prisma.Decimal;
  upperLimit: Prisma.Decimal;
  unit: string;
};

const NUMBER = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const RANGE = String.raw`[〜~\-‐‑–—−]|から`;
const SEPARATORS = '·・⋅∙•.\\-‐‑−*×';
const FORCE_UNIT = '(?:kgf?|gf|lbf?|ozf?|[ckm]?N)';
export const ENDS_WITH_FORCE = new RegExp(String.raw`(?<![a-z])${FORCE_UNIT}\s*[${SEPARATORS}]?\s*$`, 'i');
const TORQUE_UNIT = String.raw`[(\s]*(${FORCE_UNIT}\s*[${SEPARATORS}]?\s*(?:[cm]?m|ft|in)|(?:ニュートン|キログラム)[^\s\d、。]*)(?![A-Za-z])`;
const STARTS_WITH_TORQUE_UNIT = new RegExp(`^${TORQUE_UNIT}`, 'i');
const STARTS_WITH_RANGE_END = new RegExp(String.raw`^\s*(?:${RANGE})\s*${NUMBER}${TORQUE_UNIT}`, 'i');
/** ボルトの本数の数え方。「本締め」「本体」「個別に」は数え方ではない。 */
const PIECE_COUNTER = '本(?![締体])|個(?!別)|[箇かカヶ]所';
export const STARTS_WITH_PIECE_COUNTER = new RegExp(String.raw`^\s*(?:${PIECE_COUNTER})`);
const STARTS_WITH_COUNTER = new RegExp(String.raw`^\s*(?:${PIECE_COUNTER}|回|つ|点|周|台|枚|番|段|ページ|秒|分|時(?!計)|度)`);
/** トルクと取り違えない量の単位。力の N と重さの kg は、トルクの書き損じと区別できないので入れない。 */
const STARTS_WITH_OTHER_QUANTITY = new RegExp(String.raw`^\s*(?:(?:mm|cm|μm|sec|min|rpm|[kM]?Pa|°C?)(?![A-Za-z]|\s*[${SEPARATORS}]\s*[A-Za-z])|%)`);
const STARTS_WITH_WORD = /^\s*[\p{Script=Latin}\p{Script=Katakana}]/u;
const ENDS_WITH_TORQUE = /トルク(?!レンチ)[^\d、。]{0,8}$/;
/** 値に付いた負号。範囲や箇条書きのハイフンは除く。 */
const ENDS_WITH_MINUS = /(?:^|[^\dA-Za-z)#°%。\s])\s*[-−]$/;
const ENDS_WITH_NAME = /(?:(?:製番|番号|No\.?|pageIndex)[\s:「(*]*は?|(?:マーカー|ボルト|丸数字|ページ|手順))[\s:「(*]*$/i;
export const THREAD_PATTERN = String.raw`(?<![A-Za-z\d])M\s*(\d+(?:\.\d+)?)(?:\s*[x×*]\s*(\d+(?:\.\d+)?))*`;
// 回答では「M8 x 25 N·m」の 25 を寸法として隠さない。
const THREAD = new RegExp(String.raw`${THREAD_PATTERN}(?![\d.]*\d|${TORQUE_UNIT})`, 'g');
/** 「ABC-0025」のような文字で始まる番号。「N·m-26」「Nm-26」は番号ではない。 */
const CODE = new RegExp(String.raw`(?<![A-Za-z\d])(?<![A-Za-z][${SEPARATORS}])(?!(?:kgf?|[ckm]?N)[-.]?c?m)[A-Za-z][A-Za-z\d]*(?:[-_.]?[A-Za-z\d]+)*`, 'g');

export const normalize = (text: string) => text.normalize('NFKC');
const isNumber = (text: string) => new RegExp(`^${NUMBER}$`).test(text);
export const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');

/** N·m に換算する。読めない単位は null。 */
export const toNewtonMetres = (value: Prisma.Decimal.Value, unit: string) =>
  toNewtonMetresOrNull(value, unit.replace(new RegExp(`[${SEPARATORS}]`, 'g'), '·'));

/** 「M5×10 / 炭素鋼 / 12.9」の 12.9 のような、呼びの中の数だけの部分を # に置き換える。トルクと紛れないよう、前の部分か「強度区分」に続くときだけ。 */
function maskNumericSpecParts(text: string, boltSpec: string): string {
  const parts = boltSpec.split(/[\s/]+/).filter(Boolean);
  return parts.reduce((current, part, index) => {
    if (index === 0 || !isNumber(part)) return current;
    const lead = String.raw`${escapeRegExp(parts[index - 1])}[\s/、,・(]*(?:強度区分[\s:]*)?|強度区分[\s:]*`;
    return current.replace(new RegExp(String.raw`(${lead})${escapeRegExp(part)}(?![\d.]*\d|\s*で(?!す)|${TORQUE_UNIT})`, 'gi'), '$1#');
  }, text);
}

/** 案内役に渡した番号や名前(製番、対象機、文書名、手順本文の品番など)と、ボルトの呼びを # に置き換える。名前の大文字と小文字は区別しない。 */
function maskKnownNames(text: string, context: string[], procedureBody: string): string {
  const codes = [...context, procedureBody].flatMap((source) => source.match(CODE) ?? []);
  // 「M8」だけを先に置き換えると「M8×25」の 25 が残るので、呼びは THREAD に任せる。
  const names = [...context, ...codes].filter((name) => /\d/.test(name) && !isNumber(name) && !/^M\d+(?:\.\d+)?$/.test(name)).sort((a, b) => b.length - a.length);
  return names
    .reduce((masked, name) => masked.replace(new RegExp(String.raw`(?<![A-Za-z\d])${escapeRegExp(name)}(?![A-Za-z\d]|\.\d|${TORQUE_UNIT})`, 'gi'), '#'), text)
    .replace(THREAD, '#');
}

function readNumbers(text: string) {
  return [...text.matchAll(new RegExp(NUMBER, 'g'))].map((match) => {
    const before = text.slice(Math.max(0, match.index - 40), match.index);
    const after = text.slice(match.index + match[0].length, match.index + match[0].length + 40);
    const value = new Prisma.Decimal(`${ENDS_WITH_MINUS.test(before) ? '-' : ''}${match[0].replaceAll(',', '')}`);
    const unit = (STARTS_WITH_TORQUE_UNIT.exec(after) ?? STARTS_WITH_RANGE_END.exec(after))?.[1];
    return {
      index: match.index, end: match.index + match[0].length, digits: match[0].split('.')[1]?.length ?? 0,
      before, after, value, unit, torque: unit ? toNewtonMetres(value, unit) : null
    };
  });
}

const PREFIX_UNIT = new RegExp(String.raw`${TORQUE_UNIT}[\s():=]*$`, 'i');
const RANGE_GAP = new RegExp(String.raw`^(?:${TORQUE_UNIT})?\s*(?:${RANGE})\s*$`, 'i');
const TOLERANCE_GAP = new RegExp(String.raw`^(?:${TORQUE_UNIT})?\s*±\s*$`, 'i');
const INVALID_UNIT = new RegExp(String.raw`^[(\s]*${FORCE_UNIT}\s*[${SEPARATORS}]\s*[a-z]`, 'i');
const FORCE_ONLY = new RegExp(String.raw`^[(\s]*${FORCE_UNIT}(?![a-z])`, 'i');

export function readProcedureTorques(text: string, defaultUnit: string) {
  const numbers = readNumbers(text);
  const results = [];
  for (let i = 0; i < numbers.length; i++) {
    const first = numbers[i];
    const next = numbers[i + 1];
    const gap = next && text.slice(first.end, next.index);
    const last = gap && RANGE_GAP.test(gap) ? next : undefined;
    const tolerance = gap && TOLERANCE_GAP.test(gap) ? next : undefined;
    if (last || tolerance) i++;

    const after = (last ?? tolerance ?? first).after;
    const labeled = /トルク[\s():=は]*$/.test(first.before);
    const suffix = first.unit ?? last?.unit ?? tolerance?.unit;
    const invalid = !suffix && (INVALID_UNIT.test(after) || (labeled && FORCE_ONLY.test(after)));
    const implicit = labeled && !STARTS_WITH_COUNTER.test(after) && !STARTS_WITH_WORD.test(after);
    const unit = suffix ?? PREFIX_UNIT.exec(first.before)?.[1] ?? (implicit ? defaultUnit : undefined);
    if (unit || invalid) results.push({ first, last, unit: invalid ? undefined : unit });
  }
  return results;
}

/**
 * 作業中のボルトの正式値で裏付けられないトルクが案内に含まれるか。誤った値を作業者に見せないための確認。
 * 次の書き方の数だけを通し、ほかの数はトルクの書き損じかもしれないので、すべて裏付けなしとする。
 * - 正式値(基準・下限・上限)と等しい、読める単位のトルクか、単位の無い数。± の後は許容差と等しい数。
 * - 手順本文にあるトルク。別のボルトの値や読み違いのことがあるので、基準値と並べて示すときだけ。
 * - 「2回」「4本」のような数え方と、「5 mm」「25 ℃」のようなトルク以外の量。
 * - 案内役に渡した番号や名前(context と手順本文)と、ボルトの呼び。数字だけの番号は「ボルト3」「手順3」のように名前の後だけ。
 */
export function hasUnsupportedTorque(message: string, bolt: GuideBolt, procedureBody: string, context: string[]): boolean {
  const body = normalize(procedureBody);
  const known = context.map((text) => normalize(text).trim());
  const equals = (values: Array<Prisma.Decimal | null>, value: Prisma.Decimal | null) => value !== null && values.some((candidate) => candidate?.equals(value));
  const convert = (value: Prisma.Decimal) => toNewtonMetres(value, bolt.unit);
  const official = [bolt.nominalTorque, bolt.lowerLimit, bolt.upperLimit];
  const tolerances = [bolt.nominalTorque.minus(bolt.lowerLimit), bolt.upperLimit.minus(bolt.nominalTorque)];
  const inBody = readNumbers(body);
  const knownNumbers = [
    ...known.filter(isNumber).map((text) => new Prisma.Decimal(text.replaceAll(',', ''))),
    ...inBody.filter(({ before, unit }) => !unit && ENDS_WITH_NAME.test(before)).map(({ value }) => value)
  ];
  const stated = readNumbers(maskKnownNames(maskNumericSpecParts(normalize(message), normalize(bolt.boltSpec)), known, body));
  const statesNominal = stated.some(({ torque }) => equals([convert(bolt.nominalTorque)], torque));
  const torques = [...official.map(convert), ...(statesNominal ? inBody.map(({ torque }) => torque) : [])];

  return !stated.every(({ before, after, value, unit, torque }) => {
    if (/±\s*$/.test(before)) {
      const tolerance = unit ? torque : STARTS_WITH_WORD.test(after) ? null : convert(value);
      return tolerances.every((candidate) => equals([convert(candidate)], tolerance));
    }
    if (unit) return equals(torques, torque);
    if (STARTS_WITH_COUNTER.test(after)) return true;
    if (STARTS_WITH_OTHER_QUANTITY.test(after)) return !ENDS_WITH_TORQUE.test(before);
    if (STARTS_WITH_WORD.test(after)) return false;
    return equals(official, value) || (ENDS_WITH_NAME.test(before) && equals(knownNumbers, value));
  });
}
