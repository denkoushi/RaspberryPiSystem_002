import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { hiraganaToKatakana, katakanaToHiragana } from '@raspi-system/part-search-core';
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';

import { getSpeechHintWords } from './procedure-speech-hints.js';
import { GRINDING_SITE_CONTEXT } from './procedure-site-context.js';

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
  screen: Map<string, number>;
  sequences: Map<string, number>;
};

// 履歴が空のときにも使える既存の画面案内。評価台本・音声プロンプトとは分ける。
const guidance = [
  GRINDING_SITE_CONTEXT,
  'この品番で検索できます', // HermesFloatingChat
  '製造order・製番・品番は 2 文字以上で検索してください（資源CD のみでも可）。', // KioskSelfInspectionPage
  '検索結果（開始 / 再開候補）',
  '該当する部品番号を検索しています。' // WorkInstructionPartCandidateDialog
];

export async function buildReadingIndex(words: Set<string>, questions: string[] = []): Promise<ReadingIndex> {
  const tokenizer = await loadDictionary();
  const readings = new Map<string, Set<string>>();
  const hints = getSpeechHintWords('grinding-chat');
  const related = [...hints, ...getSpeechHintWords('procedure-grinding')].filter(h => h.length >= 2);
  const screen = new Map(hints.map(h => [h, 2]));
  const sequences = new Map<string, number>();
  // 候補（最長4形態素）と隣の1語を、語彙更新時にまとめて数える。文をまたいでつながない。
  function countSequences(tokens: IpadicFeatures[]) {
    for (let i = 0; i < tokens.length; i++) {
      let key = tokens[i].surface_form;
      for (let j = i + 1; j < Math.min(i + 5, tokens.length); j++) {
        key += tokens[j].surface_form;
        sequences.set(key, (sequences.get(key) ?? 0) + 1);
      }
    }
  }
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
  }
  for (const text of new Set([...hints, ...guidance, ...questions])) {
    if (words.has(text)) continue;
    if (++count % 25 === 0) await setImmediate();
    countSequences(tokenizer.tokenize(text));
  }
  return { tokenizer, words, readings, screen, sequences };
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

export function matchReadings(text: string, index: ReadingIndex) {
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
      const forms = [...(index.readings.get(reading) ?? [])].filter(form => form !== from);
      if (forms.length) hits.push({ start: offsets[start], end: offsets[i + 1], from, forms });
    }
  }
  // Hiragana is split unreliably (今日のけんさく → 今日/のけん/さく), so it is also matched as text.
  // Kana that reads as a verb with a particle or auxiliary (とっ+て) and no noun never becomes a business word;
  // a split into bare verbs (けん+さく) is kept, as hiragana nouns are often split that way.
  for (const [reading, set] of index.readings) {
    const heard = katakanaToHiragana(reading);
    for (let at = text.indexOf(heard); at !== -1; at = text.indexOf(heard, at + 1)) {
      const span = { start: at, end: at + heard.length };
      const parts = tokens.filter((_, i) => offsets[i] < span.end && span.start < offsets[i + 1]);
      const noun = parts.some(t => t.pos === '名詞' || t.pos === '接頭詞');
      const inflected = parts.some(t => t.pos === '助詞' || t.pos === '助動詞');
      if (noun || !inflected) hits.push({ ...span, from: heard, forms: [...set] });
    }
  }

  // An exact term protects only against shorter hits: 検索結果 keeps 検索, but 機械 does not block 機械化→機械課.
  const overlaps = (a: Span, b: Span) => a.start < b.end && b.start < a.end;
  const length = (a: Span) => a.end - a.start;
  const selected: Hit[] = [];
  for (const hit of hits.sort((a, b) => length(b) - length(a) || a.start - b.start)) {
    if (exact.some(e => length(e) > length(hit) && overlaps(e, hit))) continue;
    if (selected.some(s => overlaps(s, hit))) continue;
    selected.push(hit);
  }
  selected.sort((a, b) => a.start - b.start);
  const pairs: SpeechReplacement[] = [];
  const deltas = new Map<SpeechReplacement, number>();
  for (const hit of selected) {
    if (pairs.length === 3) break;
    const left = tokens[offsets.indexOf(hit.start) - 1]?.surface_form;
    const right = tokens[offsets.indexOf(hit.end)]?.surface_form;
    // 画面のヒント一致2点、関連する業務語1点。隣接の実例は画面だけの推測より強く、
    // 左右それぞれ初出4点、2回以上5点で打ち切り、繰り返す誤認識の影響を抑える。
    function evidence(key: string) {
      const n = index.sequences.get(key) ?? 0;
      return n ? 3 + Math.min(2, n) : 0;
    }
    const score = (word: string) => (index.screen.get(word) ?? 0)
      + (left ? evidence(left + word) : 0) + (right ? evidence(word + right) : 0);
    for (const to of hit.forms) {
      if (pairs.length === 3) break;
      if (to === hit.from) continue;
      const pair = { start: hit.start, from: hit.from, to };
      pairs.push(pair);
      // 全候補で共通の聞き取り文を0点とし、変更した位置だけ差を足す。
      deltas.set(pair, score(to) - score(hit.from));
    }
  }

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
  return { pairs, render, deltas };
}

// KB-466 の「今日の検索の予定は」は +7、「製番で検索して」は -8（履歴なし）。
// 台本58文（事前点57正解）のうち差2点が20文、差3点以上が25文、候補なし13文。
// 差が3点未満の位置だけ、事前の決定と比較するために裏で採点する。
export const PRIOR_MARGIN = 3;

export function speechCandidates(text: string, index: ReadingIndex) {
  const { pairs, render, deltas } = matchReadings(text, index);
  const candidates = [{ text, replacements: [] as SpeechReplacement[], prior: 0 }];
  for (const pair of pairs) {
    for (const candidate of candidates.slice()) {
      if (candidate.replacements.some(p => p.start === pair.start)) continue;
      const replacements = [...candidate.replacements, pair];
      const value = render(replacements);
      if (candidates.some(c => c.text === value)) continue;
      candidates.push({ text: value, replacements, prior: candidate.prior + deltas.get(pair)! });
    }
  }
  // 同点では変更の少ない文を優先。LLMに送る順序は従来どおり聞き取り文から。
  candidates.sort((a, b) => a.replacements.length - b.replacements.length);
  const ranked = [...candidates].sort((a, b) => b.prior - a.prior);
  const priorMargin = ranked.length > 1 ? ranked[0].prior - ranked[1].prior : undefined;
  const uncertain = priorMargin !== undefined && priorMargin < PRIOR_MARGIN;
  const toScore = uncertain ? candidates.filter(candidate => pairs.every(({ start }) => {
    const delta = (c: typeof candidate) => {
      const pair = c.replacements.find(p => p.start === start);
      return pair ? deltas.get(pair)! : 0;
    };
    return delta(ranked[0]) - delta(candidate) < PRIOR_MARGIN;
  })) : [];
  return { pairs, ranked, toScore, priorMargin };
}
