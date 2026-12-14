import { readFileSync } from 'node:fs';
import { getSpeechHintWords } from '../src/services/assembly/procedure-speech-hints.js';
import { buildReadingIndex, PRIOR_MARGIN, speechCandidates } from '../src/services/assembly/procedure-speech-reading.js';

// KB-466 の正解文に本番と同じ聞き違いだけを注入。辞書・並びの集計には台本を使わない。
const words = new Set(getSpeechHintWords('grinding-chat').filter(w => [...w].length >= 2));
const index = await buildReadingIndex(words);
const rows = ['questions', 'holdout'].flatMap(name => {
  const url = new URL(`../../../scripts/analysis/voice-homophone/${name}.tsv`, import.meta.url);
  return readFileSync(url, 'utf8').trim().split(/\r?\n/).map(line => {
    const [id, kind, expected] = line.split('\t');
    const heard = kind === 'pos' ? expected.replaceAll('研削', '検索') : expected;
    const { ranked, priorMargin, toScore } = speechCandidates(heard, index);
    return { name, id, kind, heard, expected, correct: ranked[0].text === expected, priorMargin, unsure: toScore.length > 1 };
  });
});
console.log({ words: words.size, priorThreshold: PRIOR_MARGIN });
for (const name of ['questions', 'holdout', 'all']) {
  for (const kind of ['pos', 'neg', 'oth', 'all']) {
    const group = rows.filter(r => (name === 'all' || r.name === name) && (kind === 'all' || r.kind === kind));
    console.log(name, kind, {
      n: group.length, heardCorrect: group.filter(r => r.heard === r.expected).length,
      priorCorrect: group.filter(r => r.correct).length, unsure: group.filter(r => r.unsure).length,
      misses: group.filter(r => !r.correct).map(r => r.id)
    });
  }
}
console.log('margin counts', rows.reduce<Record<string, number>>((counts, r) => {
  const key = r.priorMargin ?? 'no candidates';
  counts[key] = (counts[key] ?? 0) + 1;
  return counts;
}, {}));
// 索引作成・上の初回集計を除き、読み照合から候補の組み立て・事前判定までを測る。
const times: number[] = [];
for (let i = 0; i < 20; i++) {
  for (const { heard } of rows) {
    const start = performance.now();
    speechCandidates(heard, index);
    times.push(performance.now() - start);
  }
}
times.sort((a, b) => a - b);
console.log({ n: times.length, meanMs: times.reduce((a, b) => a + b) / times.length,
  p95Ms: times[Math.floor(times.length * 0.95)], maxMs: times.at(-1) });
