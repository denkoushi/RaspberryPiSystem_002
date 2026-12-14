import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';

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
};

export async function buildReadingIndex(words: Set<string>): Promise<ReadingIndex> {
  const tokenizer = await loadDictionary();
  const readings = new Map<string, Set<string>>();
  let count = 0;
  for (const word of words) {
    if (++count % 250 === 0) await setImmediate();
    const tokens = tokenizer.tokenize(word);
    if (tokens.some(t => !t.reading || t.reading === '*')) continue;
    const reading = tokens.map(t => t.reading).join('');
    if (reading.replace(/[ャュョァィゥェォヮ]/g, '').length < 3) continue;
    const forms = readings.get(reading) ?? new Set<string>();
    forms.add(word);
    readings.set(reading, forms);
  }
  return { tokenizer, words, readings };
}

const kana = /^[ぁ-ゖァ-ヺー]+$/u;

// Only nouns and prefixes join a span: kana verbs and particles (とっ+て) must never become a business word.
// Unknown kana have no IPADIC reading, but their surface gives the reading directly.
function heardReading(token: IpadicFeatures) {
  const form = token.surface_form;
  const isKana = kana.test(form);
  if (token.pos !== '名詞' && token.pos !== '接頭詞') return '';
  if (token.reading && token.reading !== '*') return token.reading;
  return isKana ? form.replace(/[ぁ-ゖ]/gu, c => String.fromCharCode(c.charCodeAt(0) + 96)) : '';
}

type Span = { start: number; end: number };
type Hit = Span & { from: string; forms: string[] };
type Pair = { from: string; to: string };

const toHiragana = (reading: string) => reading.replace(/[ァ-ヶ]/gu, c => String.fromCharCode(c.charCodeAt(0) - 96));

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
    const heard = toHiragana(reading);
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
  const pairs: Pair[] = [];
  for (const hit of selected) {
    for (const to of hit.forms) {
      if (pairs.length === 3) break;
      if (!pairs.some(p => p.from === hit.from && p.to === to)) pairs.push({ from: hit.from, to });
    }
  }

  function render(subset: readonly Pair[]) {
    let result = '';
    let pos = 0;
    for (const hit of selected) {
      const pair = subset.find(p => p.from === hit.from && hit.forms.includes(p.to));
      if (!pair) continue;
      result += text.slice(pos, hit.start) + pair.to;
      pos = hit.end;
    }
    return result + text.slice(pos);
  }
  return { pairs, render };
}
