/* 評価専用。6ab84e24 の procedure-speech-reading.ts（ヒントの import 先のみ変更）。 */
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { hiraganaToKatakana } from '@raspi-system/part-search-core';
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';

import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from '../src/services/assembly/procedure-speech-hints.js';

type Dictionary = Tokenizer<IpadicFeatures>;
let dictionary: Promise<Dictionary> | undefined;

function loadDictionary() {
  return dictionary ??= new Promise<Dictionary>((resolve, reject) => {
    const pkg = createRequire(import.meta.url).resolve('kuromoji/package.json');
    kuromoji.builder({ dicPath: join(dirname(pkg), 'dict') }).build((err, tokenizer) => {
      // A failed load must not stick: the next vocabulary refresh tries again.
      if (err) { dictionary = undefined; reject(err); }
      else resolve(tokenizer);
    });
  });
}

export type ReadingIndex = {
  tokenizer: Dictionary;
  words: Set<string>;
  readings: Map<string, Set<string>>;
  maxReadingLength: number;
  screen: Map<string, number>;
  sequences: Set<string>;
  history: Map<string, number>;
};

// 助詞だけの一致には点を付けない。助詞とその先の語を一緒に照合し、句読点で止める。
function neighbor(tokens: IpadicFeatures[], i: number, step: 1 | -1) {
  let value = '';
  for (; tokens[i] && tokens[i].pos !== '記号'; i += step) {
    const t = tokens[i];
    value = step === 1 ? value + t.surface_form : t.surface_form + value;
    if (t.pos !== '助詞' && t.pos !== '助動詞') return value;
  }
  return '';
}

export async function buildReadingIndex(words: Set<string>, questions: string[] = [],
  hints = getSpeechHintWords(SPEECH_CHAT_CONTEXT)): Promise<ReadingIndex> {
  const tokenizer = await loadDictionary();
  const readings = new Map<string, Set<string>>();
  const related = hints.filter(h => h.length >= 2);
  const screen = new Map(hints.map(h => [h, 2]));
  const sequences = new Set<string>();
  const history = new Map<string, number>();
  // 業務語・画面ヒントの中の並びと、左右の文脈が揃った確定履歴を分ける。
  function countSequences(tokens: IpadicFeatures[], confirmed = false) {
    for (let i = 0; i < tokens.length; i++) {
      const left = neighbor(tokens, i - 1, -1);
      let word = '';
      for (let j = i; j < Math.min(i + 4, tokens.length); j++) {
        word += tokens[j].surface_form;
        const right = neighbor(tokens, j + 1, 1);
        if (confirmed) {
          const key = JSON.stringify([left, word, right]);
          history.set(key, (history.get(key) ?? 0) + 1);
        } else {
          if (left) sequences.add(left + word);
          if (right) sequences.add(word + right);
        }
      }
    }
  }
  let maxReadingLength = 0;
  let count = 0;
  for (const word of words) {
    if (++count % 250 === 0) await setImmediate();
    if (!screen.has(word) && related.some(h => word.includes(h) || h.includes(word))) screen.set(word, 1);
    const tokens = tokenizer.tokenize(word);
    countSequences(tokens);
    if (tokens.some(t => !t.reading || t.reading === '*')) continue;
    const reading = tokens.map(t => t.reading).join('');
    if (reading.replace(/[ャュョァィゥェォヮ]/g, '').length < 3) continue;
    const forms = readings.get(reading) ?? new Set<string>();
    forms.add(word);
    readings.set(reading, forms);
    maxReadingLength = Math.max(maxReadingLength, reading.length);
  }
  for (const text of hints) {
    if (words.has(text)) continue;
    if (++count % 25 === 0) await setImmediate();
    countSequences(tokenizer.tokenize(text));
  }
  for (const text of questions) {
    if (++count % 25 === 0) await setImmediate();
    countSequences(tokenizer.tokenize(text), true);
  }
  return { tokenizer, words, readings, maxReadingLength, screen, sequences, history };
}

const kana = /^[ぁ-ゖァ-ヺー]+$/u;

// Only nouns and prefixes join a span: kana verbs and particles (とっ+て) must never become a business word.
// Unknown kana have no IPADIC reading, but their surface gives the reading directly.
function heardReading(token: IpadicFeatures) {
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
  const tokens = index.tokenizer.tokenize(text);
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
  // Hiragana is split unreliably (今日のけんさく → 今日/のけん/さく), so it is also matched as text.
  // Kana that reads as a verb with a particle or auxiliary (とっ+て) and no noun never becomes a business word;
  // a split into bare verbs (けん+さく) is kept, as hiragana nouns are often split that way.
  // 全辞書の走査を避け、発話中のひらがなだけを索引で引く。
  for (const run of text.matchAll(/[ぁ-ゖー]{3,}/gu)) {
    const kanaRun = hiraganaToKatakana(run[0]);
    for (let i = 0; i <= kanaRun.length - 3; i++) {
      for (let j = i + 3; j <= Math.min(kanaRun.length, i + index.maxReadingLength); j++) {
        const reading = kanaRun.slice(i, j);
        const set = index.readings.get(reading);
        if (!set) continue;
        const heard = run[0].slice(i, j);
        const span = { start: run.index! + i, end: run.index! + j };
        const parts = tokens.filter((_, i) => offsets[i] < span.end && span.start < offsets[i + 1]);
        const noun = parts.some(t => t.pos === '名詞' || t.pos === '接頭詞');
        const inflected = parts.some(t => t.pos === '助詞' || t.pos === '助動詞');
        if (noun || !inflected) hits.push({ ...span, from: heard, forms: canonical ? [reading] : [...set].filter(form => form !== heard) });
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
