import { fork } from 'node:child_process';
import { hiraganaToKatakana } from '@raspi-system/part-search-core';

import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from './procedure-speech-hints.js';

type Surface = { pos: string; reading?: string };
type Token = Surface & { surface_form: string };

export type ReadingIndex = {
  surfaces: Map<string, Surface>;
  maxSurfaceLength: number;
  hiragana: Set<string>;
  words: Set<string>;
  readings: Map<string, Set<string>>;
  maxReadingLength: number;
  screen: Map<string, number>;
  sequences: Set<string>;
  history: Map<string, number>;
};

// 助詞だけの一致には点を付けない。助詞とその先の語を一緒に照合し、句読点で止める。
export function neighbor(tokens: Token[], i: number, step: 1 | -1) {
  let value = '';
  for (; tokens[i] && tokens[i].pos !== '記号'; i += step) {
    const t = tokens[i];
    value = step === 1 ? value + t.surface_form : t.surface_form + value;
    if (t.pos !== '助詞' && t.pos !== '助動詞') return value;
  }
  return '';
}

export function buildReadingIndex(words: Set<string>, questions: string[] = [],
  hints = getSpeechHintWords(SPEECH_CHAT_CONTEXT)): Promise<ReadingIndex> {
  const source = import.meta.url.endsWith('.ts');
  const entry = new URL(source ? './procedure-speech-reading-builder.ts' : './procedure-speech-reading-builder.js', import.meta.url);
  return new Promise((resolve, reject) => {
    const child = fork(entry, {
      execArgv: source ? ['--import', 'tsx'] : [],
      serialization: 'advanced'
    });
    let result: ReadingIndex | undefined;
    // 止まった子が次の更新と重なって辞書のメモリを積み上げないよう、時間で打ち切る。
    const timer = setTimeout(() => child.kill('SIGKILL'), 10 * 60 * 1000);
    child.once('message', (index: ReadingIndex) => { result = index; });
    child.once('error', reject);
    child.once('close', code => {
      clearTimeout(timer);
      if (code === 0 && result) resolve(result);
      else reject(new Error(`Speech reading index build failed (${code})`));
    });
    child.send({ words, questions, hints });
  });
}

// 語彙・履歴と同音語の表記を最長一致で区切る。未知のカタカナ語はまとめて読みとして使う。
function lookupSurfaces(text: string, index: ReadingIndex) {
  const tokens: Token[] = [];
  for (let i = 0; i < text.length;) {
    let end = Math.min(text.length, i + index.maxSurfaceLength);
    while (end > i && !index.surfaces.has(text.slice(i, end))) end--;
    if (end > i) {
      const form = text.slice(i, end);
      tokens.push({ surface_form: form, ...index.surfaces.get(form)! });
      i = end;
      continue;
    }
    const katakana = /^[ァ-ヺー]+/u.exec(text.slice(i))?.[0];
    const form = katakana ?? String.fromCodePoint(text.codePointAt(i)!);
    const pos = katakana ? '名詞' : /[\p{P}\p{S}\s]/u.test(form) ? '記号' : 'その他';
    tokens.push({ surface_form: form, pos });
    i += form.length;
  }
  return tokens;
}

const kana = /^[ぁ-ゖァ-ヺー]+$/u;

// Only nouns and prefixes join a span: kana verbs and particles (とっ+て) must never become a business word.
// Unknown kana have no IPADIC reading, but their surface gives the reading directly.
function heardReading(token: Token) {
  const form = token.surface_form;
  const isKana = kana.test(form);
  if (token.pos !== '名詞' && token.pos !== '接頭詞') return '';
  if (token.reading && token.reading !== '*') return token.reading;
  return isKana ? hiraganaToKatakana(form) : '';
}

type Span = { start: number; end: number };
type Hit = Span & { from: string; forms: string[] };
export type SpeechReplacement = { start: number; from: string; to: string };

export function matchReadings(text: string, index: ReadingIndex, canonical = false) {
  const tokens = lookupSurfaces(text, index);
  // Spans are character offsets in the heard text.
  const offsets: number[] = [0];
  for (const t of tokens) offsets.push(offsets[offsets.length - 1] + t.surface_form.length);
  const exact: Span[] = [];
  const hits: Hit[] = [];
  for (let start = 0; start < tokens.length; start++) {
    // Protect exact terms even with digits, missing readings or more than four tokens.
    let surface = '';
    for (let i = start; i < tokens.length; i++) {
      surface += tokens[i].surface_form;
      if (surface.length > 40) break; // At most 20 Unicode code points.
      if (index.words.has(surface)) exact.push({ start: offsets[start], end: offsets[i + 1] });
    }
    let from = '';
    let reading = '';
    for (let i = start; i < Math.min(start + 4, tokens.length); i++) {
      const part = heardReading(tokens[i]);
      if (!part) break;
      from += tokens[i].surface_form;
      reading += part;
      // A heard business word is still offered its same-reading business words; the score decides.
      const business = index.readings.get(reading);
      if (!business) continue;
      const forms = canonical ? [reading] : [...business].filter(form => form !== from);
      if (forms.length) hits.push({ start: offsets[start], end: offsets[i + 1], from, forms });
    }
  }
  // ひらがなの読みは表記の境界をまたぐため、作成時に品詞を確認したものを直接引く。
  for (const run of text.matchAll(/[ぁ-ゖー]{3,}/gu)) {
    const kanaRun = hiraganaToKatakana(run[0]);
    for (let i = 0; i <= kanaRun.length - 3; i++) {
      for (let j = i + 3; j <= Math.min(kanaRun.length, i + index.maxReadingLength); j++) {
        const reading = kanaRun.slice(i, j);
        const set = index.readings.get(reading);
        if (!set || !index.hiragana.has(reading)) continue;
        const heard = run[0].slice(i, j);
        const span = { start: run.index! + i, end: run.index! + j };
        hits.push({ ...span, from: heard, forms: canonical ? [reading] : [...set].filter(form => form !== heard) });
      }
    }
  }

  // An exact term protects only against shorter hits: 検索結果 keeps 検索, but 機械 does not block 機械化→機械課.
  const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
  const length = (a: Span) => a.end - a.start;
  const selected: Hit[] = [];
  for (const hit of hits.sort((a, b) => length(b) - length(a) || a.start - b.start)) {
    if (!canonical && exact.some(e => length(e) > length(hit) && overlaps(e, hit))) continue;
    if (selected.some(s => overlaps(s, hit))) continue;
    selected.push(hit);
  }
  // 言い直しの比較は両表記を同じ読みに揃え、候補の上限を適用しない。
  const deltas = new Map<SpeechReplacement, number>();
  const positions = selected.map(hit => {
    const left = neighbor(tokens, offsets.indexOf(hit.start) - 1, -1);
    const right = neighbor(tokens, offsets.indexOf(hit.end), 1);
    function score(word: string) {
      const n = index.history.get(JSON.stringify([left, word, right])) ?? 0;
      return (index.screen.get(word) ?? 0)
        + (left && index.sequences.has(left + word) ? 4 : 0)
        + (right && index.sequences.has(word + right) ? 4 : 0)
        + (n ? 4 + Math.min(2, n) : 0);
    }
    const base = score(hit.from);
    const options = hit.forms.map(to => {
      const pair = { start: hit.start, from: hit.from, to };
      deltas.set(pair, score(to) - base);
      return pair;
    }).sort((a, b) => deltas.get(b)! - deltas.get(a)!);
    const scores = [0, ...options.map(p => deltas.get(p)!)].sort((a, b) => b - a);
    return { start: hit.start, options: options.slice(0, 3), best: scores[0], margin: scores[0] - scores[1] };
  }).filter(p => p.options.length);
  positions.sort((a, b) => b.margin - a.margin || a.start - b.start);
  if (!canonical && positions.length > 3) positions.length = 3;
  positions.sort((a, b) => a.start - b.start);
  const pairs = positions.flatMap(p => p.options);

  function render(subset: readonly SpeechReplacement[]) {
    let result = '';
    let pos = 0;
    for (const pair of subset) {
      if (pair.start < pos) continue;
      result += text.slice(pos, pair.start) + pair.to;
      pos = pair.start + pair.from.length;
    }
    return result + text.slice(pos);
  }
  return { pairs, render, deltas, positions };
}

// 画面の一致（2点）だけでは置換しない。
export const PRIOR_MARGIN = 3;

export function speechCandidates(text: string, index: ReadingIndex) {
  const { pairs, render, deltas, positions } = matchReadings(text, index);
  const candidates = [{ text, replacements: [] as SpeechReplacement[], prior: 0 }];
  const decided: SpeechReplacement[] = [];
  for (const { options, best, margin } of positions) {
    if (margin >= PRIOR_MARGIN && best > 0) decided.push(options[0]);
    const previous = candidates.slice();
    for (const pair of options) {
      for (const candidate of previous) {
        const replacements = [...candidate.replacements, pair];
        const value = render(replacements);
        if (candidates.some(c => c.text === value)) continue;
        candidates.push({ text: value, replacements, prior: candidate.prior + deltas.get(pair)! });
      }
    }
  }
  candidates.sort((a, b) => a.replacements.length - b.replacements.length);
  const ranked = [...candidates].sort((a, b) => b.prior - a.prior);
  const returned = render(decided);
  const chosen = candidates.find(c => c.text === returned)!;
  const priorMargin = positions.length ? Math.min(...positions.map(p => p.margin)) : undefined;
  const toScore = priorMargin !== undefined && priorMargin < PRIOR_MARGIN
    ? candidates.filter(c => positions.every(({ start, best }) => {
      const pair = c.replacements.find(p => p.start === start);
      return best - (pair ? deltas.get(pair)! : 0) < PRIOR_MARGIN;
    })) : [];
  return { pairs, ranked, chosen, toScore, priorMargin };
}
