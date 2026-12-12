import type { ProcedureSpeechHomophone } from './procedure-speech-homophones.generated.js';

export type { ProcedureSpeechHomophone };

/** Replace same-reading mishearings with domain words; spans of domain words are never touched. */
export function resolveDomainHomophones(
  text: string,
  entries: readonly ProcedureSpeechHomophone[],
  domainWords: readonly string[]
): { text: string; replacements: { from: string; to: string }[] } {
  const protectedRange = new Array<boolean>(text.length).fill(false);
  for (const word of domainWords) {
    if (!word) continue;
    for (let i = text.indexOf(word); i !== -1; i = text.indexOf(word, i + 1)) protectedRange.fill(true, i, i + word.length);
  }
  const pairs = entries.flatMap(e => e.heard.map(from => ({ from, to: e.word }))).filter(p => p.from).sort((a, b) => b.from.length - a.from.length);
  const used = [...protectedRange];
  const matches: { start: number; from: string; to: string }[] = [];
  for (const { from, to } of pairs) {
    for (let i = text.indexOf(from); i !== -1; i = text.indexOf(from, i + 1)) {
      if (used.slice(i, i + from.length).some(Boolean)) continue;
      used.fill(true, i, i + from.length);
      matches.push({ start: i, from, to });
    }
  }
  matches.sort((a, b) => a.start - b.start);
  let result = '';
  let pos = 0;
  const replacements: { from: string; to: string }[] = [];
  for (const m of matches) {
    result += text.slice(pos, m.start) + m.to;
    pos = m.start + m.from.length;
    if (!replacements.some(r => r.from === m.from && r.to === m.to)) replacements.push({ from: m.from, to: m.to });
  }
  return { text: result + text.slice(pos), replacements };
}
