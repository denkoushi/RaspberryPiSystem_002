import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import kuromoji, { type ByteBuffer, type IpadicFeatures, type TokenInfoDictionary, type Tokenizer } from 'kuromoji';

import type { PackedRows, SpeechLexicon } from './procedure-speech-lattice.js';
import { neighbor, type ReadingIndex } from './procedure-speech-reading.js';

// @types/kuromoji には辞書のバイナリ列と未知語の分類が宣言されていない。
type Dictionary = TokenInfoDictionary & {
  target_map: Record<number, number[]>;
  dictionary: ByteBuffer;
};

function packRows(rows: (number[] | Int16Array)[]): PackedRows {
  const offsets = new Uint32Array(rows.length + 1);
  const chunks: Buffer[] = [];
  for (let i = 0; i < rows.length; i++) {
    offsets[i + 1] = offsets[i];
    if (!rows[i]) continue;
    const chunk = deflateRawSync(Int16Array.from(rows[i]), { chunkSize: 1024 });
    chunks.push(chunk);
    offsets[i + 1] += chunk.length;
  }
  return { offsets, data: Buffer.concat(chunks), cache: new Map(), cachedBytes: 0 };
}

function compactLexicon(tokenizer: Tokenizer<IpadicFeatures>, parts: Set<string>): SpeechLexicon {
  const dict = tokenizer.token_info_dictionary as Dictionary;
  const unk = tokenizer.unknown_dictionary as Dictionary & {
    lookup(ch: string): { class_id: number; is_always_invoke: number; is_grouping: number };
  };
  const pos: string[] = [];
  function entry(source: Dictionary, offset: number, tag: string) {
    const id = source.dictionary.getShort(offset);
    // 同梱の IPADIC は左右の連接 ID が同じで、ID ごとに品詞が一意。
    if (id !== source.dictionary.getShort(offset + 2) || (pos[id] && pos[id] !== tag)) {
      throw new Error('Incompatible IPADIC connection ID');
    }
    pos[id] = tag;
    return { id, cost: source.dictionary.getShort(offset + 4) };
  }
  const categories = new Uint8Array(65536);
  const unknown: SpeechLexicon['unknown'] = [];
  for (let i = 0; i < categories.length; i++) {
    const category = unk.lookup(String.fromCharCode(i));
    const id = category.class_id;
    categories[i] = id;
    unknown[id] ??= {
      always: category.is_always_invoke === 1, group: category.is_grouping === 1,
      entries: unk.target_map[id].map(offset => entry(unk, offset, unk.getFeatures(String(offset)).split(',')[1]))
    };
  }
  const groups: number[][] = new Array(categories.length);
  for (const ids of Object.values(dict.target_map)) {
    for (const offset of ids) {
      const features = dict.getFeatures(String(offset)).split(',');
      const [form, tag] = features;
      const { id, cost } = entry(dict, offset, tag);
      const reading = (tag === '名詞' || tag === '接頭詞') && parts.has(features[8]) ? features[8] : '';
      if (form.length > 256 || reading.length > 255) throw new Error('IPADIC entry too long');
      const group = groups[form.charCodeAt(0)] ??= [];
      group.push((reading.length << 8) | (form.length - 1), id, cost);
      for (let i = 1; i < form.length; i++) group.push(form.charCodeAt(i));
      for (let i = 0; i < reading.length; i++) group.push(reading.charCodeAt(i));
    }
  }
  // 先頭の2要素は連接行列の行数と列数。
  const matrix = tokenizer.viterbi_searcher.connection_costs.buffer;
  const costs = packRows(Array.from({ length: matrix[0] }, (_, i) =>
    matrix.subarray(2 + i * matrix[1], 2 + (i + 1) * matrix[1])));
  return { entries: packRows(groups), costs, pos, categories, unknown };
}

// 語彙更新専用。IPADIC と tokenizer はこのプロセスの終了時にまとめて解放する。
async function build(words: Set<string>, questions: string[], hints: string[]): Promise<Omit<ReadingIndex, 'words'>> {
  const pkg = createRequire(import.meta.url).resolve('kuromoji/package.json');
  const tokenizer = await new Promise<Tokenizer<IpadicFeatures>>((resolve, reject) => {
    kuromoji.builder({ dicPath: join(dirname(pkg), 'dict') }).build((err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
  const readings = new Map<string, string[]>();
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

  for (const word of words) {
    if (!screen.has(word) && related.some(h => word.includes(h) || h.includes(word))) screen.set(word, 1);
    const tokens = tokenizer.tokenize(word);
    countSequences(tokens);
    if (tokens.some(t => !t.reading || t.reading === '*')) continue;
    const reading = tokens.map(t => t.reading).join('');
    if (reading.replace(/[ャュョァィゥェォヮ]/g, '').length < 3) continue;
    const forms = readings.get(reading) ?? [];
    forms.push(word);
    readings.set(reading, forms);
    maxReadingLength = Math.max(maxReadingLength, reading.length);
  }
  for (const text of hints) {
    if (words.has(text)) continue;
    countSequences(tokenizer.tokenize(text));
  }
  for (const text of questions) {
    countSequences(tokenizer.tokenize(text), true);
  }

  // 「機械 + 化」などの直積は作らず、業務語の読みを構成できる部分だけを引く。
  const prefixes = new Set<string>();
  const parts = new Set<string>();
  for (const reading of readings.keys()) {
    for (let i = 0; i < reading.length; i++) {
      if (i) prefixes.add(reading.slice(0, i));
      for (let j = i + 1; j <= reading.length; j++) parts.add(reading.slice(i, j));
    }
  }
  return { lexicon: compactLexicon(tokenizer, parts), prefixes, readings, maxReadingLength, screen, sequences, history };
}

process.once('message', async ({ words, questions, hints }: {
  words: Set<string>; questions: string[]; hints: string[];
}) => {
  const index = await build(words, questions, hints);
  process.send!(index, undefined, undefined, () => process.disconnect());
});
