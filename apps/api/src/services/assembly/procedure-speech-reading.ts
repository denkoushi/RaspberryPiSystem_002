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

type Hit = { start: number; end: number; from: string; forms: string[] };
type Pair = { from: string; to: string };

export function matchReadings(text: string, index: ReadingIndex) {
  const tokens = index.tokenizer.tokenize(text);
  // Exact business terms in the heard text, as token spans.
  const exact: { start: number; end: number }[] = [];
  const hits: Hit[] = [];
  for (let start = 0; start < tokens.length; start++) {
    // Protect exact terms even with digits, missing readings or more than four tokens.
    let surface = '';
    for (let i = start; i < tokens.length; i++) {
      surface += tokens[i].surface_form;
      if (surface.length > 40) break; // At most 20 Unicode code points.
      if (index.words.has(surface)) exact.push({ start, end: i + 1 });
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
      if (forms.length) hits.push({ start, end: i + 1, from, forms });
    }
  }

  // An exact term protects only against shorter hits: 検索結果 keeps 検索, but 機械 does not block 機械化→機械課.
  const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;
  const length = (a: { start: number; end: number }) => a.end - a.start;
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
    const parts = tokens.map(t => t.surface_form);
    for (const hit of selected) {
      const pair = subset.find(p => p.from === hit.from && hit.forms.includes(p.to));
      if (!pair) continue;
      parts[hit.start] = pair.to;
      parts.fill('', hit.start + 1, hit.end);
    }
    return parts.join('');
  }
  return { pairs, render };
}
