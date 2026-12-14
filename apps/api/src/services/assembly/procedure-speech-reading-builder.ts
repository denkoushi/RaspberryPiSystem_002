import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { katakanaToHiragana } from '@raspi-system/part-search-core';
import kuromoji, { type IpadicFeatures, type Tokenizer } from 'kuromoji';

import { neighbor, type ReadingIndex } from './procedure-speech-reading.js';

// 語彙更新専用。IPADIC と tokenizer はこのプロセスの終了時にまとめて解放する。
async function build(words: Set<string>, questions: string[], hints: string[]): Promise<ReadingIndex> {
  const pkg = createRequire(import.meta.url).resolve('kuromoji/package.json');
  const tokenizer = await new Promise<Tokenizer<IpadicFeatures>>((resolve, reject) => {
    kuromoji.builder({ dicPath: join(dirname(pkg), 'dict') }).build((err, result) => {
      if (err) reject(err);
      else resolve(result);
    });
  });
  const surfaces: ReadingIndex['surfaces'] = new Map();
  let maxSurfaceLength = 0;
  function remember({ surface_form: form, pos, reading }: Pick<IpadicFeatures, 'surface_form' | 'pos' | 'reading'>) {
    if (!form || surfaces.has(form)) return;
    surfaces.set(form, { pos, reading });
    maxSurfaceLength = Math.max(maxSurfaceLength, form.length);
  }
  const readings = new Map<string, Set<string>>();
  const related = hints.filter(h => h.length >= 2);
  const screen = new Map(hints.map(h => [h, 2]));
  const sequences = new Set<string>();
  const history = new Map<string, number>();
  // 業務語・画面ヒントの中の並びと、左右の文脈が揃った確定履歴を分ける。
  function countSequences(tokens: IpadicFeatures[], confirmed = false) {
    for (const token of tokens) remember(token);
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
    const forms = readings.get(reading) ?? new Set<string>();
    forms.add(word);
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
  const parts = new Set<string>();
  const hiragana = new Set<string>();
  for (const reading of readings.keys()) {
    for (let i = 0; i < reading.length; i++) {
      for (let j = i + 1; j <= reading.length; j++) parts.add(reading.slice(i, j));
    }
    // ひらがなは単独でも分割が不安定。名詞を含むか、助詞・助動詞がない場合だけ許す。
    const tokens = tokenizer.tokenize(katakanaToHiragana(reading));
    const noun = tokens.some(t => t.pos === '名詞' || t.pos === '接頭詞');
    const inflected = tokens.some(t => t.pos === '助詞' || t.pos === '助動詞');
    if (noun || !inflected) hiragana.add(reading);
  }

  // kuromoji の IPADIC は trie ID → 単語 ID 群。getFeatures の 0/1/8 列は表記・品詞・読み。
  const dict = tokenizer.token_info_dictionary;
  const { target_map } = dict as typeof dict & { target_map: Record<number, number[]> };
  for (const ids of Object.values(target_map)) {
    let candidate: string | undefined;
    for (const id of ids) {
      const features = dict.getFeatures(String(id)).split(',');
      const [form, pos] = features;
      if (surfaces.has(form)) break;
      if (pos === '助詞' || pos === '助動詞' || pos === '記号') {
        remember({ surface_form: form, pos });
        candidate = undefined;
        break;
      }
      if ((pos === '名詞' || pos === '接頭詞') && parts.has(features[8])) candidate = form;
    }
    if (candidate) {
      // 同じ表記に複数の読み・品詞がある場合は辞書の格納順で選ばない。
      const tokens = tokenizer.tokenize(candidate);
      if (tokens.length === 1) remember(tokens[0]);
    }
  }
  return { surfaces, maxSurfaceLength, hiragana, words, readings, maxReadingLength, screen, sequences, history };
}

process.once('message', async ({ words, questions, hints }: {
  words: Set<string>; questions: string[]; hints: string[];
}) => {
  const index = await build(words, questions, hints);
  process.send!(index, undefined, undefined, () => process.disconnect());
});
