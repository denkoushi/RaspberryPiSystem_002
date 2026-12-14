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
      if (err) reject(err);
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

type Hit = { start: number; end: number; from: string; forms: Set<string>; instant: boolean };
type Pair = { from: string; to: string };

export function matchReadings(text: string, index: ReadingIndex) {
  const tokens = index.tokenizer.tokenize(text);
  const occupied = new Set<number>();
  const hits: Hit[] = [];
  for (let start = 0; start < tokens.length; start++) {
    // Protect exact terms even with digits, missing readings or more than four tokens.
    let surface = '';
    for (let i = start; i < tokens.length; i++) {
      surface += tokens[i].surface_form;
      if (surface.length > 40) break; // At most 20 Unicode code points.
      if (index.words.has(surface)) {
        for (let j = start; j <= i; j++) occupied.add(j);
      }
    }
    let from = '';
    let reading = '';
    let unknown = true;
    for (let i = start; i < Math.min(start + 4, tokens.length); i++) {
      const token = tokens[i];
      const part = heardReading(token);
      if (!part) break;
      from += token.surface_form;
      reading += part;
      unknown &&= token.word_type === 'UNKNOWN';
      const forms = index.readings.get(reading);
      if (forms && !forms.has(from)) {
        hits.push({ start, end: i + 1, from, forms, instant: forms.size === 1 && (unknown || kana.test(from)) });
      }
    }
  }

  const selected: Hit[] = [];
  for (const hit of hits.sort((a, b) => (b.end - b.start) - (a.end - a.start))) {
    if (tokens.slice(hit.start, hit.end).some((_, i) => occupied.has(hit.start + i))) continue;
    selected.push(hit);
    for (let i = hit.start; i < hit.end; i++) occupied.add(i);
  }
  selected.sort((a, b) => a.start - b.start);
  const instant: Pair[] = [];
  const pairs: Pair[] = [];
  for (const hit of selected) {
    const list = hit.instant ? instant : pairs;
    for (const to of hit.forms) {
      if (list === pairs && pairs.length === 3) break;
      if (!list.some(p => p.from === hit.from && p.to === to)) list.push({ from: hit.from, to });
    }
  }

  function render(subset: readonly Pair[]) {
    const parts = tokens.map(t => t.surface_form);
    for (const hit of selected) {
      const pair = (hit.instant ? instant : subset).find(p => p.from === hit.from && hit.forms.has(p.to));
      if (!pair) continue;
      parts[hit.start] = pair.to;
      parts.fill('', hit.start + 1, hit.end);
    }
    return parts.join('');
  }
  return { instant, pairs, render };
}
