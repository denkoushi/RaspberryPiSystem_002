// BusinessHermesConsultationMessage の role='user' の content を question にする。
// 同じ行の searchDiagnostics で kind='business-hermes-learning-v1' かつ voiceRoute.source='llm'
// の記録だけから voiceRoute.type を llm_type に取り、タブ・改行を空白にして見出し付き TSV にする。
import type { PrismaClient } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { createPrismaClient } from '../src/lib/prisma-client.js';
import { BusinessHermesVoiceUnderstanding, localVoiceRoute } from '../src/services/business-hermes/business-hermes-voice-understanding.js';

export async function evaluateVoiceVocabulary(tsv: string, db?: PrismaClient) {
  const reader = new BusinessHermesVoiceUnderstanding(db);
  const mismatchPairs: Record<string, number> = {};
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
    const { route } = await localVoiceRoute({ message: question }, reader);
    if (!route) deferred++;
    else if (route.type === expected) matched++;
    else {
      mismatches.push({ question, llm_type: expected, vocabulary: route.type });
      const pair = route.type + ' -> ' + expected;
      mismatchPairs[pair] = (mismatchPairs[pair] ?? 0) + 1;
    }
  }
  const decided = matched + mismatches.length;
  const total = decided + deferred;
  return { roster: db ? '名簿あり' : '名簿なし', total, coverage: total ? decided / total : null, mismatchPairs,
    decided, matched, mismatched: mismatches.length, deferred, agreement: decided ? matched / decided : null, mismatches };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tsv = readFileSync(process.argv[2] ?? 0, 'utf8');
  const db = process.env.DATABASE_URL ? createPrismaClient(process.env.DATABASE_URL) : undefined;
  try {
    console.log(JSON.stringify(await evaluateVoiceVocabulary(tsv, db), null, 2));
  } finally {
    await db?.$disconnect();
  }
}
