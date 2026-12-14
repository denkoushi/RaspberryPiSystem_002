import { readFileSync } from 'node:fs';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../src/services/assembly/procedure-speech-hints.js';
import { PRIOR_MARGIN, speechCandidates } from '../src/services/assembly/procedure-speech-reading.js';
import { getSpeechIndex, refreshSpeechVocabulary } from '../src/services/assembly/procedure-speech-vocabulary.js';

// 画面の語彙と部署名だけで評価する。履歴や台本の文は索引に入れない。
const words = new Set(getSpeechHintWords(SPEECH_CHAT_CONTEXT).filter(w => [...w].length >= 2));
words.add('機械課');
await refreshSpeechVocabulary(async () => words);
const index = getSpeechIndex();
if (!index) throw new Error('読みの表を作成できませんでした');
const department = {
  questions: ['機械課の最近の不適合を教えて。', '機械化を進める。'],
  holdout: ['機械課の担当者は誰？', '作業を機械化できる？']
};
console.log({ words: words.size, priorThreshold: PRIOR_MARGIN });
for (const name of ['questions', 'holdout'] as const) {
  const url = new URL(`../../../scripts/analysis/voice-homophone/${name}.tsv`, import.meta.url);
  const cases = readFileSync(url, 'utf8').trim().split(/\r?\n/).map(line => {
    const [id, kind, expected] = line.split('\t');
    return { id, kind, expected, heard: kind === 'pos' ? expected.replaceAll('研削', '検索') : expected };
  });
  department[name].forEach((expected, i) => cases.push({
    id: `dept${i}`, kind: 'dept', expected, heard: expected.replaceAll('機械課', '機械化')
  }));
  const rows = cases.map(({ id, kind, heard, expected }) => {
    const { chosen, priorMargin, toScore } = speechCandidates(heard, index);
    return { id, kind, heard, correct: chosen.text === expected, priorMargin, unsure: toScore.length > 1 };
  });
  for (const kind of ['pos', 'neg', 'oth', 'dept', 'all']) {
    const group = rows.filter(r => kind === 'all' || r.kind === kind);
    console.log(name, kind, {
      n: group.length, correct: group.filter(r => r.correct).length, unsure: group.filter(r => r.unsure).length,
      misses: group.filter(r => !r.correct).map(r => r.id)
    });
  }
  console.log(name, 'margin counts', rows.reduce<Record<string, number>>((counts, r) => {
    const key = r.priorMargin ?? 'no candidates';
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {}));
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    for (const { heard } of rows) {
      const start = performance.now();
      speechCandidates(heard, index);
      times.push(performance.now() - start);
    }
  }
  times.sort((a, b) => a - b);
  console.log(name, { n: times.length, meanMs: times.reduce((a, b) => a + b) / times.length,
    p95Ms: times[Math.floor(times.length * 0.95)], maxMs: times.at(-1) });
}
