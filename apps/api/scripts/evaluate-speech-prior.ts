// cd apps/api && VOICE_EVAL_DIR=/private/tmp/voice-eval VOICE_EVAL_PULL=1 node --import tsx scripts/evaluate-speech-prior.ts
// VOICE_EVAL_DIR/references.tsv は1行ごとに utteranceId<TAB>正解の文。録音はリポジトリに入れない。
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../src/services/assembly/procedure-speech-hints.js';
import { buildReadingIndex, matchReadings, PRIOR_MARGIN, speechCandidates, type ReadingIndex } from '../src/services/assembly/procedure-speech-reading.js';
import { addSpeechVocabulary } from '../src/services/assembly/procedure-speech-vocabulary.js';

import * as main from './procedure-speech-reading-main.js';
import { evaluateUnderstanding, fieldCases, load, metrics, pull, readCases, understandOnMain, type Understand } from './voice-field-eval.js';

// 画面の語彙と部署名だけで評価する。履歴や台本の文は索引に入れない。
const words = new Set(getSpeechHintWords(SPEECH_CHAT_CONTEXT).filter(w => [...w].length >= 2));
words.add('機械課');
// 更新失敗を握りつぶさず、子プロセスの理由をそのまま出す。
const index = await buildReadingIndex(words);
const sentences = new Set<string>();
const department = {
  questions: ['機械課の最近の不適合を教えて。', '機械化を進める。'],
  holdout: ['機械課の担当者は誰？', '作業を機械化できる？']
};
console.log({ words: words.size, priorThreshold: PRIOR_MARGIN });
for (const name of ['questions', 'holdout'] as const) {
  const url = new URL(`../../../scripts/analysis/voice-homophone/${name}.tsv`, import.meta.url);
  const cases = readFileSync(url, 'utf8').trim().split(/\r?\n/).map(line => {
    const [id, kind, expected] = line.split('\t');
    sentences.add(expected);
    for (const form of ['検索', 'けんさく', 'ケンサク', '献策']) sentences.add(expected.replaceAll('研削', form));
    return { id, kind, expected, heard: kind === 'pos' ? expected.replaceAll('研削', '検索') : expected };
  });
  department[name].forEach((expected, i) => cases.push({
    id: `dept${i}`, kind: 'dept', expected, heard: expected.replaceAll('機械課', '機械化')
  }));
  for (const { expected, heard } of cases) {
    sentences.add(expected);
    sentences.add(heard);
  }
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

// 6ab84e24 との差分。正解ラベルとの一致率とは別に、候補の順番・文字位置と言い直しも比較する。
const examples = [
  '検索の着手', '検索の完成', '検索の着手時刻を教えて', '今日の検索の予定は',
  'デンピョウを教えて', 'セイバンを教えて', 'けんさの結果を教えて', '砥石の好感はいつ',
  '取り付けていました', '交感神経', '遅れている', 'しゅっかがある', 'のうきはいつ', '今日のぶひんの予定は',
  'きかいの予定は', 'ほんたいの予定は', 'といしの予定は', 'せいそうの予定は', '今日のけんすうは',
  'ゆうせんの予定は', 'こうさの結果を教えて', 'せいどの結果を教えて', 'こうどの結果を教えて',
  '今日していの部品', 'ひんしつほしょうかはいつ'
];
const kana = [
  ['検査', 'けんさ'], ['出荷', 'しゅっか'], ['納期', 'のうき'], ['部品', 'ぶひん'],
  ['機械', 'きかい'], ['本体', 'ほんたい'], ['砥石', 'といし'], ['清掃', 'せいそう'],
  ['件数', 'けんすう'], ['優先', 'ゆうせん'], ['公差', 'こうさ'], ['精度', 'せいど'],
  ['硬度', 'こうど'], ['指定', 'してい'], ['品質保証課', 'ひんしつほしょうか']
];
const confirmed = ['伝票を教えて', '製番を教えて', '検査の結果を教えて', '砥石の交換はいつ', 'A123の研削はいつ終わる'];
for (const [word, reading] of kana) {
  examples.push(reading, reading + 'を教えて');
  confirmed.push(word + 'を教えて');
}
for (const text of examples) sentences.add(text);

const history = [
  '今日の研削の予定は？', '研削の進捗を教えて', '機械課の最近の不適合を教えて。', '今日の研削盤の加工は何件？',
  '製番で検索して', '昨日の研削の実績を見せて', '第二工場の研削は終わった？', 'A123の研削はいつ終わる',
  '山田さんの研削の担当分は', '明日の研削予定を出して', '研削待ちの部品は何件ある', '次に研削する製番は',
  '砥石の交換はいつ', '検査の結果を教えて', '出荷前の検査は終わった？', '精度の確認をお願い',
  '機械課の担当者は誰', '急ぎの研削はある？', '午後から研削を開始する', '外注に出した研削品の納期は'
];
const substitutions = [
  ['研削', '検索'], ['研削', 'けんさく'], ['研削', 'ケンサク'], ['研削', '献策'], ['機械課', '機械化'],
  ['検査', 'けんさ'], ['交換', '好感'], ['交換', 'こうかん'], ['精度', '制度'], ['砥石', 'といし'],
  ['納期', 'のうき'], ['出荷', 'しゅっか']
];
const misheard: string[] = [];
for (const text of history) {
  for (const [from, to] of substitutions) {
    if (!text.includes(from)) continue;
    const heard = text.replaceAll(from, to);
    misheard.push(heard, heard.replace(/[？。]$/, '') + 'ですか');
  }
}

let total = 0;
let differences = 0;
async function compare(label: string, vocabulary: Set<string>, questions: string[], texts: Iterable<string>,
  hints?: string[], current?: ReadingIndex) {
  const before = await main.buildReadingIndex(vocabulary, questions, hints);
  const after = current ?? await buildReadingIndex(vocabulary, questions, hints);
  let count = 0;
  let mismatches = 0;
  for (const text of texts) {
    count++;
    const oldCandidates = main.speechCandidates(text, before);
    const newCandidates = speechCandidates(text, after);
    const oldCanonical = main.matchReadings(text, before, true);
    const newCanonical = matchReadings(text, after, true);
    function answer(result: typeof oldCandidates, canonical: typeof oldCanonical) {
      return {
        chosen: result.chosen.text, pairs: result.pairs, priorMargin: result.priorMargin,
        canonical: canonical.render(canonical.pairs), toScore: result.toScore.length
      };
    }
    const expected = answer(oldCandidates, oldCanonical);
    const actual = answer(newCandidates, newCanonical);
    if (isDeepStrictEqual(expected, actual)) continue;
    if (++mismatches <= 5) console.error('DIFF', label, JSON.stringify({ text, expected, actual }));
  }
  console.log(label, { words: vocabulary.size, count, matched: count - mismatches, mismatches });
  total += count;
  differences += mismatches;
}

async function evaluate(label: string, vocabulary: Set<string>, current?: ReadingIndex) {
  await compare(label, vocabulary, [], sentences, undefined, current);
  await compare(label + ' history', vocabulary, history, [...history, ...misheard]);
  const extended = new Set([...vocabulary, ...kana.map(([word]) => word), '交換', '取付', '遅れ']);
  await compare(label + ' examples', extended, confirmed, examples);
}

await evaluate('hints', words, index);
// 本番の写しはリポジトリ外。API と同じ正規化・文字数制限で読み込む。
const path = process.env.SPEECH_VOCAB_TSV;
const fieldWords = new Set(words);
if (path) {
  const production = new Set<string>();
  for (const hint of getSpeechHintWords(SPEECH_CHAT_CONTEXT)) addSpeechVocabulary(production, hint);
  // 先頭の列は空でもよい(psql の chr(9)||値 の出力)。先頭のタブを trim で消さない。
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/).filter(line => line.trim())) {
    const [, value] = line.split('\t');
    if (!value) throw new Error('語彙 TSV の第2列が空です');
    addSpeechVocabulary(production, value);
    if (production.size >= 50_000) break;
  }
  await evaluate('pi5', production);
  for (const word of production) fieldWords.add(word);
} else {
  console.warn('SPEECH_VOCAB_TSV 未指定のため本番語彙の比較は未実施');
}

await compare('review katakana', new Set(['伝票', '製番']), ['伝票を教えて', '製番を教えて'],
  ['デンピョウを教えて', 'セイバンを教えて']);
await compare('review exchange', new Set(['砥石', '交換', '研削']), ['砥石の交換はいつ', 'A123の研削はいつ終わる'],
  ['砥石の好感はいつ']);
const reviewWords = new Set([...words, ...'研削盤 検査 出荷 納期 工程 加工 切削 組立 部品 製番 進捗 交換 砥石 機械 優先 精度 開始 予定 担当'.split(' ')]);
await compare('review history', reviewWords, history, misheard);
await compare('review neighbors', new Set(['研削', '交換', '砥石', '検査', '納期', '検索条件']),
  ['A123の研削はいつ終わる', '砥石の交換はいつ', '急ぎの研削はある？'],
  ['砥石の交換はいつ', '砥石の好感はいつ', '急ぎの検索はあるですか', '急ぎの検索はある？'], []);
console.log('main 6ab84e24', { total, matched: total - differences, mismatches: differences });
if (differences) process.exitCode = 1;

const dir = process.env.VOICE_EVAL_DIR;
let field;
if (dir) {
  if (process.env.VOICE_EVAL_PULL === '1') await pull(dir);
  const rows = load(dir);
  field = fieldCases(dir, rows);
  const { b1, b2, heard } = metrics(rows, fieldWords);
  console.log('B-1', JSON.stringify(b1));
  console.log('B-1 直す前との比べ', JSON.stringify(heard));
  console.log('B-2', JSON.stringify(b2));
  if (process.env.VOICE_EVAL_SHOW_TEXT === '1') {
    for (const { utteranceId, transcript, heardTranscript, referenceText } of rows) {
      if (b1.mismatches.includes(utteranceId)) console.log({ utteranceId, heardTranscript, transcript, referenceText });
    }
  }
} else {
  console.log('現場の録音の評価は未実施');
}

const modulePath = process.env.VOICE_UNDERSTAND_MODULE;
const db = !modulePath && process.env.DATABASE_URL ? (await import('../src/lib/prisma.js')).prisma : undefined;
try {
  const understand: Understand = modulePath
    ? (await import(pathToFileURL(resolve(modulePath)).href)).understand
    : await understandOnMain(db, path ? fieldWords : undefined);
  console.log('understanding', { adapter: modulePath ?? 'main', db: modulePath ? 'external' : Boolean(db), vocabulary: path ? 'pi5' : 'hints' });
  const cases = readCases(new URL('../../../scripts/analysis/voice-homophone/cases.jsonl', import.meta.url));
  // 読みの無い業務語は読み照合で直せない(成盤→製番 など)。直しの候補として数える。
  const gaps = async (label: string, vocabulary: Set<string>) => {
    const read = new Set([...(await buildReadingIndex(vocabulary)).readings.values()].flat());
    const missing = [...vocabulary].filter(word => !read.has(word));
    const inCases = missing.filter(word => cases.some(c => c.text.includes(word)));
    console.log('読みの無い業務語', label, JSON.stringify({ words: vocabulary.size, missing: missing.length, inCases, sample: missing.slice(0, 50) }));
  };
  await gaps('hints', words);
  if (path) await gaps('pi5', fieldWords);
  console.log('cases.jsonl', JSON.stringify(await evaluateUnderstanding(cases, understand)));
  if (field) {
    const result = await evaluateUnderstanding(field, understand);
    console.log('field', JSON.stringify(result, process.env.VOICE_EVAL_SHOW_TEXT === '1' ? undefined
      : (key, value) => key === 'text' || key === 'heard' ? undefined : value));
  }
} finally {
  await db?.$disconnect();
}
