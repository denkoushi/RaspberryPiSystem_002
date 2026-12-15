import { fork } from 'node:child_process';
import { hiraganaToKatakana } from '@raspi-system/part-search-core';

import { getSpeechHintWords, SPEECH_CHAT_CONTEXT } from './procedure-speech-hints.js';
import { speechTokens, type SpeechLexicon, type SpeechToken as Token } from './procedure-speech-lattice.js';

export type ReadingIndex = {
  lexicon: SpeechLexicon;
  words: Set<string>;
  readings: Map<string, string[]>;
  prefixes: Set<string>;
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
      stdio: ['ignore', 'inherit', 'pipe', 'ipc'],
      serialization: 'advanced'
    });
    let result: Omit<ReadingIndex, 'words'> | undefined;
    let stderr = '';
    child.stderr?.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-1024); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 10 * 60 * 1000);
    child.once('message', (index: Omit<ReadingIndex, 'words'>) => { result = index; });
    child.once('error', error => {
      clearTimeout(timer);
      reject(new Error(`Speech reading index build failed (timeout=${timedOut}): ${error.message} ${stderr}`));
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0 && result && !timedOut) resolve({ ...result, words });
      else reject(new Error(`Speech reading index build failed (code=${code}, signal=${signal}, timeout=${timedOut}): ${stderr}`));
    });
    child.once('spawn', () => child.send({ words, questions, hints }));
  });
}

const kana = /^[ぁ-ゖァ-ヺー]+$/u;

// Only nouns and prefixes join a span: kana verbs and particles (とっ+て) must never become a business word.
// Unknown kana have no IPADIC reading, but their surface gives the reading directly.
function heardReading(token: Token) {
  const form = token.surface_form;
  // 既知語の空文字は照合対象外。未知語だけが読み未定義。
  if (token.reading !== undefined) return token.reading;
  return kana.test(form) ? hiraganaToKatakana(form) : '';
}

type Span = { start: number; end: number };
type Hit = Span & { from: string; forms: string[]; fragmented?: boolean };
export type SpeechReplacement = { start: number; from: string; to: string };

export function matchReadings(text: string, index: ReadingIndex, canonical = false) {
  const tokens = speechTokens(text, index.lexicon);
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
    let primary = '';
    let prefixes = [''];
    for (let i = start; i < Math.min(start + 4, tokens.length) && prefixes.length; i++) {
      const token = tokens[i];
      if (token.pos !== '名詞' && token.pos !== '接頭詞') break;
      const part = heardReading(token);
      primary += part || '*';
      const parts = [part, ...(token.alternatives ?? [])];
      from += token.surface_form;
      const exactWord = index.words.has(from);
      const next = new Set<string>();
      const forms = new Set<string>();
      for (const prefix of prefixes) {
        for (const piece of parts) {
          if (!piece) continue;
          const reading = prefix + piece;
          if (index.prefixes.has(reading)) next.add(reading);
          const business = index.readings.get(reading);
          // 既に業務語なら最良経路の同音語だけを残す。
          if (!business || (exactWord && reading !== primary)) continue;
          if (canonical) {
            if (!forms.size) forms.add(reading);
          } else {
            for (const form of business) if (form !== from) forms.add(form);
          }
        }
      }
      prefixes = [...next];
      if (!forms.size) continue;
      const fragmented = i > start && /^\p{Script=Han}+$/u.test(from)
        && !tokens[start].knownLengths?.has(from.length) && !exactWord;
      hits.push({ start: offsets[start], end: offsets[i + 1], from, forms: [...forms], fragmented });
    }
  }
  // ひらがなは語の境界をまたぐため、発話中で重なる語の品詞で判定する。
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
        if (noun || !inflected) hits.push({ ...span, from: heard, forms: canonical ? [reading] : set.filter(form => form !== heard) });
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
      // 一語の見出しがない漢字列と画面語全体の読みが一致した場合だけ、分割を弱い根拠にする。
      const evidence = hit.fragmented && index.screen.get(to) === 2 ? 1 : 0;
      deltas.set(pair, score(to) + evidence - base);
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
