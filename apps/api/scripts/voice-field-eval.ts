import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import type { PrismaClient } from '@prisma/client';
import { env } from '../src/config/env.js';
import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../src/services/assembly/procedure-speech-hints.js';
import { buildReadingIndex } from '../src/services/assembly/procedure-speech-reading.js';
import { correctSpeech, MATCH_BUDGET_MS } from '../src/services/assembly/procedure-speech-to-text.service.js';
import { addSpeechVocabulary, getSpeechIndex, readSpeechVocabulary, refreshSpeechVocabulary } from '../src/services/assembly/procedure-speech-vocabulary.js';

type Row = {
  utteranceId: string;
  transcript: string | null;
  heardTranscript?: string | null;
  referenceText: string | null;
  marks: {
    lastVoiceMs: number | null;
    recordStopMs: number | null;
    endReason: string;
    endRule: string | null;
  } | null;
};

function checkDir(dir: string) {
  if (!dir.trim()) throw new Error('VOICE_EVAL_DIR を指定してください');
  const root = realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());
  let parent = resolve(dir);
  while (!existsSync(parent)) parent = dirname(parent);
  const path = realpathSync(parent);
  if (path === root || path.startsWith(root + sep) || (parent === resolve(dir) &&
    (root.startsWith(path + sep) || path === '/' || path === homedir() || path === '/private/tmp'))) {
    throw new Error('録音の保存先にはリポジトリ外の専用フォルダを指定してください');
  }
}

export async function pull(dir: string) {
  checkDir(dir);
  const audio = join(dir, 'audio');
  const rows = join(dir, 'rows.jsonl');
  for (const path of [dir, audio]) {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!lstatSync(path).isDirectory()) throw new Error('保存先には実ディレクトリを指定してください');
    chmodSync(path, 0o700);
  }
  const file = lstatSync(rows, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('rows.jsonl が独立した通常ファイルではありません');

  const ssh = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'raspi5-tailscale'];
  const psql = "docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on -c statement_timeout=20s' " +
    'docker-db-1 psql -U postgres -d borrow_return -q -v ON_ERROR_STOP=1 -At';
  const input = `BEGIN READ ONLY;
    SELECT row_to_json(r) FROM voice_utterance_records r WHERE context = '${SPEECH_CHAT_CONTEXT}' ORDER BY "createdAt";
    COMMIT;`;
  const result = spawnSync('ssh', [...ssh, psql], { input, maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) throw new Error('録音行の取得に失敗しました');
  const storage = '/app/storage/voice-eval';
  const command = `set -e
    for name in $(docker ps --format '{{.Names}}'); do
      if docker inspect --format '{{range .Mounts}}{{println .Destination}}{{end}}' "$name" | grep -Fxq '${storage}'; then
        exec docker exec "$name" tar -C ${storage} -cf - .
      fi
    done
    exit 1`;
  const source = spawn('ssh', [...ssh, command], { stdio: ['ignore', 'pipe', 'inherit'] });
  const mask = process.umask(0o077);
  try {
    const tar = spawn('tar', ['--no-same-permissions', '-xf', '-', '-C', audio], { stdio: ['pipe', 'ignore', 'inherit'] });
    const [[remote], [local]] = await Promise.all([
      once(source, 'close'), once(tar, 'close'), pipeline(source.stdout, tar.stdin)
    ]);
    if (remote !== 0 || local !== 0) throw new Error('録音の取得または展開に失敗しました');
    writeFileSync(rows, result.stdout, { mode: 0o600 });
    chmodSync(rows, 0o600);
  } finally {
    process.umask(mask);
  }
}

export function load(dir: string): Row[] {
  checkDir(dir);
  const references = new Map<string, string>();
  const path = join(dir, 'references.tsv');
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean)) {
      const [id, text] = line.split('\t');
      if (!id || text === undefined) throw new Error('references.tsv の形式が不正です');
      references.set(id, text);
    }
  }
  return readFileSync(join(dir, 'rows.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean).map((line, i) => {
    let row: Row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`rows.jsonl の ${i + 1} 行目が不正です`);
    }
    row.referenceText = references.get(row.utteranceId) ?? row.referenceText;
    return row;
  });
}

function normalize(text: string | null) {
  return (text ?? '').normalize('NFKC').replace(/[\s。、!?,.]/gu, '');
}

/** 最近傍順位法。昇順の n 件から ceil(n × p) 番目（1 始まり）を取る。 */
function percentile(sorted: number[], p: number) {
  return sorted[Math.ceil(sorted.length * p) - 1] ?? null;
}

export function metrics(rows: Row[], words: Iterable<string>) {
  const vocabulary = new Set([...words].map(normalize).filter(word => [...word].length >= 2));
  const mismatches: string[] = [];
  const misses: string[] = [];
  const extras: string[] = [];
  const cuts: string[] = [];
  const limits: string[] = [];
  const delays: number[] = [];
  const rules = new Map<string, number>();
  let labeled = 0;
  let business = 0;
  const wrong: string[] = [];
  let expected = 0;
  let missed = 0;
  let extra = 0;
  let marked = 0;
  // 業務語の取りこぼしも誤った置き換えも無ければ正しいとみなす（B-1 と同じ物差し）。
  const wordsOk = (ref: string, text: string) => [...vocabulary].every(word => ref.includes(word) === text.includes(word));
  const outcomes = { alreadyRight: [] as string[], fixed: [] as string[], broken: [] as string[], stillWrong: [] as string[] };
  let noHeard = 0;
  for (const { utteranceId, transcript, heardTranscript, referenceText, marks } of rows) {
    if (marks) {
      marked++;
      const { lastVoiceMs, recordStopMs, endReason, endRule } = marks;
      if (lastVoiceMs != null && recordStopMs != null) delays.push(recordStopMs - lastVoiceMs);
      if (endReason === 'LIMIT') limits.push(utteranceId);
      const rule = endRule ?? '未記録';
      rules.set(rule, (rules.get(rule) ?? 0) + 1);
    }
    if (!referenceText?.trim()) continue;
    labeled++;
    const ref = normalize(referenceText);
    const actual = normalize(transcript);
    if (ref !== actual) mismatches.push(utteranceId);
    if (heardTranscript == null) {
      noHeard++;
    } else {
      const before = wordsOk(ref, normalize(heardTranscript));
      const after = wordsOk(ref, actual);
      outcomes[before ? (after ? 'alreadyRight' : 'broken') : (after ? 'fixed' : 'stillWrong')].push(utteranceId);
    }
    const before = missed + extra;
    let hasWord = false;
    for (const word of vocabulary) {
      if (ref.includes(word)) hasWord = true;
      if (ref.includes(word)) {
        expected++;
        if (!actual.includes(word)) {
          missed++;
          if (misses.at(-1) !== utteranceId) misses.push(utteranceId);
        }
      } else if (actual.includes(word)) {
        extra++;
        if (extras.at(-1) !== utteranceId) extras.push(utteranceId);
      }
    }
    // 業務語を含む質問で、業務語の取りこぼしも誤った置き換えも無ければ正しく返したとみなす。
    if (hasWord) {
      business++;
      if (missed + extra > before) wrong.push(utteranceId);
    }
    const target = [...ref];
    const heard = [...actual];
    if (heard.length < target.length * 0.85 && !heard.slice(-4).join('').includes(target.slice(-2).join(''))) {
      cuts.push(utteranceId);
    }
  }
  delays.sort((a, b) => a - b);
  const medianMs = percentile(delays, 0.5);
  const p90Ms = percentile(delays, 0.9);
  const b2 = delays.length < 50 || labeled < 50 ? '件数不足'
    : medianMs <= 500 && p90Ms <= 800 && !limits.length && cuts.length / labeled <= 0.02 ? '合格' : '不合格';
  const correctRate = business ? (business - wrong.length) / business : 0;
  const b1 = business < 50 ? '件数不足' : correctRate >= 0.95 && !extra ? '合格' : '不合格';
  const rate = (n: number, total: number) => total ? `${(100 * n / total).toFixed(2)}%` : null;
  const matched = labeled - mismatches.length;
  const { alreadyRight, fixed, broken, stillWrong } = outcomes;
  return {
    heard: {
      '分け方（正解付きで直す前の文がある行。業務語の取りこぼし・誤置換の有無で比べる）':
        '最初から正しい / 直しで正しくなった / 直しで誤った / 直しても誤ったまま',
      compared: labeled - noHeard, noHeard,
      alreadyRightCount: alreadyRight.length, fixedCount: fixed.length, brokenCount: broken.length,
      stillWrongCount: stillWrong.length, fixed, broken, stillWrong
    },
    b1: {
      '判定（業務語を含む質問50件以上、正しく返した割合95%以上、誤置換0件）': b1,
      business, businessCorrect: business - wrong.length, businessRate: rate(business - wrong.length, business), wrong,
      labeled, unlabeled: rows.length - labeled, matched, matchRate: rate(matched, labeled), mismatches,
      expected, hits: expected - missed, recall: rate(expected - missed, expected), missed, misses, extra, extras
    },
    b2: {
      '判定（時間・正解各50件以上、中央値≤500ms、p90≤800ms、LIMIT 0件、途中切れ≤2%）': b2,
      marked, timed: delays.length, medianMs, p90Ms, limitCount: limits.length, limits,
      endRule: Object.fromEntries(rules), labeled, unlabeled: rows.length - labeled,
      cutCount: cuts.length, cutRate: rate(cuts.length, labeled), cuts
    }
  };
}

export type Understanding = {
  text: string;
  outcome: 'answer' | 'clarify' | 'decline' | 'llm';
  type?: string;
  conditions?: Record<string, unknown>;
  options?: string[];
  ms: number;
};
export type Understand = (input: { heard: string; previousQuestion?: string }) => Promise<Understanding>;

type Label = {
  text: string;
  expect: Exclude<Understanding['outcome'], 'llm'>;
  type?: string;
  conditions?: Record<string, unknown>;
  must?: string[];
  mustNot?: string[];
};
type Case = Label & { id: string; heard: string[] };

export function readCases(path: URL): Case[] {
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

export function fieldCases(dir: string, rows: Row[]): Case[] {
  const path = join(dir, 'labels.jsonl');
  if (!existsSync(path)) return [];
  const labels = new Map<string, Label>();
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const { utteranceId, ...label } = JSON.parse(line);
    labels.set(utteranceId, label);
  }
  return rows.flatMap(({ utteranceId: id, heardTranscript, transcript }) => {
    const label = labels.get(id);
    return label ? [{ ...label, id, heard: [heardTranscript ?? transcript ?? ''] }] : [];
  });
}

// 本番と同じく語彙索引と質問例は発話ごとの計測外で用意する。
export async function understandOnMain(db?: PrismaClient, vocabulary?: Set<string>): Promise<Understand> {
  const { BusinessHermesVoiceUnderstanding, localVoiceRoute } =
    await import('../src/services/business-hermes/business-hermes-voice-understanding.js');
  const reader = new BusinessHermesVoiceUnderstanding(db);
  const words = new Set<string>();
  for (const hint of getSpeechHintWords(SPEECH_CHAT_CONTEXT)) addSpeechVocabulary(words, hint);
  // 本番の語の一覧の写し(SPEECH_VOCAB_TSV)があれば、本番と同じ索引で直す。
  for (const word of vocabulary ?? []) words.add(word);
  if (db) await refreshSpeechVocabulary(() => readSpeechVocabulary(db), db);
  const index = db ? getSpeechIndex() : await buildReadingIndex(words);
  return async ({ heard, previousQuestion }) => {
    const start = performance.now();
    const original = heard.trim();
    let message = original;
    let speechAlternatives;
    if (env.PROCEDURE_SPEECH_TO_TEXT_HINTS_ENABLED && index?.readings.size) {
      const correction = correctSpeech(original, index);
      if ('alternatives' in correction) {
        message = correction.chosen.text;
        speechAlternatives = correction.alternatives;
      }
    }
    const { question, route, reading } = await localVoiceRoute({ message, speechAlternatives, previousQuestion }, reader);
    const type = route?.type;
    const department = reading?.resolution?.fields.find(f => f.field === 'originDepartmentName');
    const options = (type === 'nonconformity' || type === 'record_search') && department?.status === 'ambiguous'
      ? department.candidates.map(c => c.value) : undefined;
    const outcome = !route ? 'llm' : type === 'unsupported' ? 'decline' : type === 'unclear' || options ? 'clarify' : 'answer';
    return { text: question, outcome, type, conditions: reading?.conditions, options, ms: performance.now() - start };
  };
}

export async function evaluateUnderstanding(cases: Case[], understand: Understand, budgetMs = MATCH_BUDGET_MS) {
  const expected = { answer: 0, clarify: 0, decline: 0 };
  const outcomes = { ...expected, llm: 0 };
  const times: number[] = [];
  const errors = [];
  let correct = 0;
  let answered = 0;
  let correctAnswers = 0;
  let clarified = 0;
  // 業務語の直しだけを見る: 正解の語が入ったか、入れてはいけない語を入れたか。
  const words = { total: 0, right: 0, fixed: 0, broken: 0, still: [] as string[], brokenHeard: [] as string[] };
  const compact = (value: string) => normalize(value).replace(/\p{P}/gu, '');
  for (const item of cases) {
    for (const heard of item.heard) {
      const { text, outcome, type, conditions, ms } = await understand({ heard });
      times.push(ms);
      expected[item.expect]++;
      outcomes[outcome]++;
      const interpreted = compact(text);
      const wordsRight = (value: string) => (item.must ?? []).every(word => value.includes(compact(word)))
        && !(item.mustNot ?? []).some(word => value.includes(compact(word)));
      if (item.must?.length || item.mustNot?.length) {
        const before = wordsRight(compact(heard));
        const after = wordsRight(interpreted);
        words.total++;
        if (after) words.right++;
        if (after && !before) words.fixed++;
        if (!after && before) { words.broken++; words.brokenHeard.push(heard); }
        if (!after && !before) words.still.push(heard);
      }
      const matches = outcome === item.expect
        && (outcome !== 'answer' || (type === item.type &&
          Object.entries(item.conditions ?? {}).every(([key, value]) => conditions?.[key] === value)))
        && (item.must ?? []).every(word => interpreted.includes(compact(word)))
        && !(item.mustNot ?? []).some(word => interpreted.includes(compact(word)));
      if (item.expect === 'answer' && outcome === 'answer') {
        answered++;
        if (matches) correctAnswers++;
      }
      if (item.expect === 'clarify' && outcome === 'clarify') clarified++;
      if (matches) correct++;
      else if (errors.length < 20) errors.push({ id: item.id, heard, text, outcome, type: type ?? null });
    }
  }
  times.sort((a, b) => a - b);
  const rate = (n: number, total: number) => total ? n / total : null;
  return {
    total: times.length, correct, accuracy: rate(correct, times.length), expected, outcomes,
    answered, answerRate: rate(answered, expected.answer), correctAnswers, correctAnswerRate: rate(correctAnswers, expected.answer),
    clarified, recall: rate(clarified, expected.clarify), precision: rate(clarified, outcomes.clarify),
    unnecessary: outcomes.clarify - clarified, words,
    p95Ms: percentile(times, 0.95), maxMs: times.at(-1) ?? null, budgetMs, overBudget: times.filter(t => t > budgetMs).length,
    errors
  };
}
