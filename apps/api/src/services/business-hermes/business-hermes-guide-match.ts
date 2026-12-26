import {
  ENDS_WITH_FORCE, escapeRegExp, type GuideBolt, normalize, readProcedureTorques, THREAD_PATTERN, toNewtonMetres
} from './business-hermes-guide-torque.js';

/** 「M8×4本」のように、1つだけの数が長さではなく本数のとき。「本締め」「本体」「個別に」と紛れる書き方は長さとみなし、案内を出さない側にする。 */
const STARTS_WITH_PIECES = /^\s*(?:本(?![締体])|個(?!別)|[箇かヶカ]所)/;

/** 呼びの長さ。太さの1/4以下はピッチ。残りが2つ以上なら「長さ×本数」なので、後ろの語によらず先の数を長さとする。 */
function lengthOf(raw: string, diameter: string, after: string) {
  const sizes = raw.split(/[x×*]/i).slice(1).map(Number).filter((value) => value > Number(diameter) / 4);
  return sizes.length === 1 && STARTS_WITH_PIECES.test(after) ? undefined : sizes[0];
}

export function matchesGuideTarget(procedureBody: string, bolt: GuideBolt): boolean {
  // 画像の読み取りは kgf-cm の c を o と読み違える。om という単位は無く、値も正式値と比べるので cm とみなす。
  const body = normalize(procedureBody).replace(/(kgf[^A-Za-z\d]{0,3})om(?![A-Za-z])/gi, '$1cm');
  const spec = normalize(bolt.boltSpec).trim();
  const target = new RegExp(THREAD_PATTERN, 'i').exec(spec);
  const length = target && lengthOf(target[0], target[1], spec.slice(target.index + target[0].length));
  const name = !target && spec ? `|(?<![\\w-])${escapeRegExp(spec)}(?![\\w-])` : '';
  const calls: { clause: number; index: number; matches: boolean }[] = [];
  let hasLength = false;
  let sameLength = false;
  const clauses = body.split(/[。、;\r\n]/).map((text, clause) =>
    text.replace(new RegExp(THREAD_PATTERN + name, 'gi'), (raw, diameter, _size, index) => {
      // 「24 N·m 3本」の m を呼びとして拾わない。
      if (ENDS_WITH_FORCE.test(text.slice(Math.max(0, index - 40), index))) return raw;
      const sameDiameter = target ? Number(diameter) === Number(target[1]) : !diameter;
      const size = lengthOf(raw, diameter, text.slice(index + raw.length));
      if (sameDiameter && size) {
        hasLength = true;
        sameLength ||= size === length;
      }
      calls.push({ clause, index, matches: sameDiameter && (!length || !size || size === length) });
      return '#'.repeat(raw.length);
    })
  );
  // 工具用の太さだけの表記で、明記された長さの違いを見落とさない。
  if (length && hasLength && !sameLength) return false;
  if (calls.length && !calls.some((call) => call.matches)) return false;

  const scale = toNewtonMetres(1, bolt.unit);
  const equals = (reading: { value: GuideBolt['nominalTorque']; digits: number }, unit: string, official: GuideBolt['nominalTorque']) => {
    const torque = toNewtonMetres(reading.value, unit);
    if (!scale || !torque) return false;
    const expected = official.mul(scale);
    if (torque.equals(expected)) return true;
    const writtenScale = toNewtonMetres(1, unit);
    if (!writtenScale || writtenScale.equals(scale)) return false;
    // 単位が違う場合だけ、末尾のゼロも含めた最終桁の半分まで丸めを認める。
    return torque.minus(expected).abs().lte(writtenScale.mul(`5e-${reading.digits + 1}`));
  };

  let cursor = 0;
  let hasTorque = false;
  for (const [clause, text] of clauses.entries()) {
    for (const { first, last, unit } of readProcedureTorques(text, bolt.unit)) {
      while (calls[cursor] && (calls[cursor].clause < clause ||
        (calls[cursor].clause === clause && calls[cursor].index < first.index))) cursor++;
      const before = calls[cursor - 1];
      const after = calls[cursor];
      const owner = before?.clause === clause ? before : after?.clause === clause ? after : before ?? after;
      if (owner && !owner.matches) continue;
      hasTorque = true;
      if (!unit) continue;
      if (last ? equals(first, unit, bolt.lowerLimit) && equals(last, last.unit ?? unit, bolt.upperLimit)
        : equals(first, unit, bolt.nominalTorque)) return true;
    }
  }
  return calls.length > 0 && !hasTorque;
}
