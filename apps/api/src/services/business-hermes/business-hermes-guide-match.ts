import {
  ENDS_WITH_FORCE, escapeRegExp, type GuideBolt, normalize, readNumbers, STARTS_WITH_FORCE, THREAD_PATTERN, toNewtonMetres
} from './business-hermes-guide-torque.js';

export function matchesGuideTarget(procedureBody: string, bolt: GuideBolt & { boltSpec: string }): boolean {
  // 画像の読み取りは kgf-cm の c を o と読み違える。om という単位は無く、値も正式値と比べるので cm とみなす。
  const body = normalize(procedureBody).replace(/(kgf[^A-Za-z\d]{0,3})om(?![A-Za-z])/gi, '$1cm');
  const spec = normalize(bolt.boltSpec).trim();
  const target = new RegExp(`^${THREAD_PATTERN}`, 'i').exec(spec);
  const name = !target && spec ? `|(?<![\\w-])${escapeRegExp(spec)}(?![\\w-])` : '';
  const calls = [...body.matchAll(new RegExp(THREAD_PATTERN + name, 'gi'))]
    // 「24 N·m 3本」の m を呼びとして拾わない。
    .filter((call) => !ENDS_WITH_FORCE.test(body.slice(Math.max(0, call.index - 40), call.index)));

  // 工具用の太さだけの表記で、明記された長さの違いを見落とさない。
  const sameDiameter = (call: RegExpMatchArray) => target
    ? Number(call[1]) === Number(target[1])
    : !call[1];
  const lengths = calls.filter((call) => sameDiameter(call) && call[2]);
  if (target?.[2] && lengths.length && !lengths.some((call) => Number(call[2]) === Number(target[2]))) return false;

  const matches = calls.map((call) => sameDiameter(call) &&
    (!target?.[2] || !call[2] || Number(call[2]) === Number(target[2])));
  if (calls.length && !matches.includes(true)) return false;

  // 換算不能な単位も残し、トルクの記載がない場合と区別する。
  const readings = (text: string) => readNumbers(text).filter(({ unit, after }) =>
    unit || STARTS_WITH_FORCE.test(after));
  const sections = calls.map((call, i) => readings(body.slice(call.index + call[0].length, calls[i + 1]?.index)));
  const local = sections.flatMap((section, i) => matches[i] ? section : []);
  const values = local.length ? local : [...readings(body.slice(0, calls[0]?.index)), ...sections.flat()];
  if (!values.length) return calls.length > 0;

  const scale = toNewtonMetres(1, bolt.unit);
  if (!scale) return false;
  const includes = (official: GuideBolt['nominalTorque']) => {
    const expected = official.mul(scale);
    return values.some(({ torque, unit, digits }) => {
      if (!torque || !unit) return false;
      if (torque.equals(expected)) return true;
      const writtenScale = toNewtonMetres(1, unit);
      if (!writtenScale || writtenScale.equals(scale)) return false;
      // 単位が違う場合だけ、末尾のゼロも含めた最終桁の半分まで丸めを認める。
      return torque.minus(expected).abs().lte(writtenScale.mul(`5e-${digits + 1}`));
    });
  };
  return includes(bolt.nominalTorque) || (includes(bolt.lowerLimit) && includes(bolt.upperLimit));
}
