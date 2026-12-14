import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { classifyVocabulary } from '../src/services/business-hermes/business-hermes-voice-vocabulary.js';

// 名簿の候補を渡さず、発言だけで読み切れる質問を数える。
export function evaluateVoiceVocabulary(tsv: string) {
  const [header, ...lines] = tsv.replace(/^\uFEFF/u, '').split(/\r?\n/u);
  const columns = header.split('\t');
  const questionIndex = columns.indexOf('question');
  const typeIndex = columns.indexOf('llm_type');
  if (questionIndex < 0 || typeIndex < 0) throw new Error('question と llm_type の列が必要です。');
  const mismatches: Array<{ question: string; llm_type: string; vocabulary: string }> = [];
  let matched = 0;
  let deferred = 0;
  for (const line of lines) {
    const row = line.split('\t');
    const question = row[questionIndex]?.trim();
    const expected = row[typeIndex]?.trim();
    if (!question || !expected || expected === '-') continue;
    const route = classifyVocabulary({ message: question });
    if (!route) deferred++;
    else if (route.type === expected) matched++;
    else mismatches.push({ question, llm_type: expected, vocabulary: route.type });
  }
  const decided = matched + mismatches.length;
  return { decided, matched, mismatched: mismatches.length, deferred, agreement: decided ? matched / decided : null, mismatches };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tsv = readFileSync(process.argv[2] ?? 0, 'utf8');
  console.log(JSON.stringify(evaluateVoiceVocabulary(tsv), null, 2));
}
