import type { Employee } from '@prisma/client';

const variants = new Map<string, string>();
export const nameVariantGroups = [
  '斎齋齊斉', '辺邊邉', '沢澤', '崎﨑嵜', '高髙', '浜濱濵', '島嶋嶌', '桜櫻', '国國', '広廣', '竜龍',
  '富冨', '塚塚', '吉𠮷', '徳德', '恵惠', '真眞', '条條', '関關', '瀬瀨', '槙槇', '柳栁'
];
for (const group of nameVariantGroups) {
  for (const char of group) variants.set(char, '[' + group + ']');
}

function namePattern(name: string) {
  return Array.from(name, char => variants.get(char) ?? char.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&')).join('') +
    (Array.from(name).length === 1 ? '(?=さん|くん|君)' : '');
}

export type MaskedText = {
  masked: string;
  tokens: { label: string; original: string; start: number; end: number }[];
};

const roles = new Set([
  '担当者', '担当', '新人', '業者', '先輩', '後輩', '職人', '社長', '班長', '課長', '部長', '係長',
  '主任', '皆', 'お客', '客', '作業者', '検査員'
]);

export const reviewMaskOptions = { honorifics: true, label: (suffix: string) => '〈作業者' + suffix + '〉' };

export function createNameMasker(
  employees: Pick<Employee, 'displayName' | 'lastName' | 'firstName'>[],
  options: { honorifics: boolean; label: (suffix: string) => string }
) {
  const aliases = new Map<string, number>();
  employees.forEach(({ displayName, lastName, firstName }, index) => {
    const last = lastName?.trim();
    const first = firstName?.trim();
    const fullNames = last && first ? [last + first, last + ' ' + first, last + '　' + first] : [];
    for (const name of [displayName.trim(), last, first, ...fullNames]) {
      if (!name || (!options.honorifics && Array.from(name).length < 2)) continue;
      const pattern = namePattern(name);
      if (!aliases.has(pattern)) aliases.set(pattern, index);
    }
  });

  const patterns = [...aliases.keys()].sort((a, b) => b.length - a.length);
  if (options.honorifics) patterns.push('(?<!\\p{Script=Han})\\p{Script=Han}{2,4}(?=さん|くん)');
  const matcher = new RegExp(patterns.join('|') || '(?!)', 'gu');
  const labels = new Map<number | string, string>();
  return (text: string): MaskedText => {
    let masked = '';
    let cursor = 0;
    const tokens: MaskedText['tokens'] = [];
    for (const match of text.matchAll(matcher)) {
      const original = match[0];
      const listed = aliases.get(namePattern(original));
      if (listed === undefined && roles.has(original)) continue;
      const person = listed ?? original;
      let label = labels.get(person);
      if (!label) {
        let suffix = '';
        for (let n = labels.size + 1; n > 0; n = Math.floor((n - 1) / 26)) {
          suffix = String.fromCharCode(65 + (n - 1) % 26) + suffix;
        }
        label = options.label(suffix);
        labels.set(person, label);
      }
      masked += text.slice(cursor, match.index);
      const start = masked.length;
      masked += label;
      tokens.push({ label, original, start, end: masked.length });
      cursor = match.index + original.length;
    }
    return { masked: masked + text.slice(cursor), tokens };
  };
}
