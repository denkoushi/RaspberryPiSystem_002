// Whisper sometimes loops on one phrase ("数値が分からないとき、数値が分からないとき、…").
// The coverage of the most repeated phrase separates those loops from normal speech: 0.67 for the
// 2026-12-12 grinding chat loop, at most 0.30 across 3,521 transcripts of the DGX evaluation set
// (business and held-out questions, FLEURS ja, hesitant speech with silence and noise). gzip's 2.4 ratio does not: a clean FLEURS
// sentence reaches 2.59.
export const REPETITION_LOOP_COVERAGE = 0.5;
const MIN_PHRASE = 4;
const MAX_PHRASE = 12;
const MIN_COUNT = 3;
const MAX_CHARS = 600;

/** Share of the text (punctuation and spaces removed) taken by the phrase repeated most, counting phrases seen 3 times or more. */
export function repetitionCoverage(text: string): number {
  const s = [...text.replace(/[\s、。，．,.!?！？「」『』()（）・…]/g, '')].slice(0, MAX_CHARS).join('');
  if (s.length < MIN_PHRASE * MIN_COUNT) return 0;
  let best = 0;
  for (let n = MIN_PHRASE; n <= MAX_PHRASE; n++) {
    const seen = new Set<string>();
    for (let i = 0; i + n <= s.length; i++) {
      const phrase = s.slice(i, i + n);
      if (seen.has(phrase)) continue;
      seen.add(phrase);
      let count = 0;
      for (let at = s.indexOf(phrase); at !== -1; at = s.indexOf(phrase, at + n)) count++;
      if (count >= MIN_COUNT) best = Math.max(best, (count * n) / s.length);
    }
  }
  return Math.round(best * 100) / 100;
}
