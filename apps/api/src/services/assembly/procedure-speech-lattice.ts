import { inflateRawSync } from 'node:zlib';

export type PackedRows = {
  offsets: Uint32Array;
  data: Uint8Array;
  cache: Map<number, Int16Array>;
  cachedBytes: number;
};

// 展開は発話に出た先頭文字と連接 ID の行だけ。辞書更新までの間も表ごとに 512 KiB までに抑える。
function row(table: PackedRows, key: number) {
  const cached = table.cache.get(key);
  if (cached) return cached;
  const start = table.offsets[key];
  const end = table.offsets[key + 1];
  if (start === end) return new Int16Array();
  const bytes = inflateRawSync(table.data.subarray(start, end));
  const values = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2).slice();
  if (table.cachedBytes + values.byteLength > 512 * 1024) {
    table.cache.clear();
    table.cachedBytes = 0;
  }
  table.cache.set(key, values);
  table.cachedBytes += values.byteLength;
  return values;
}

// 見出し語の区切りには、置換候補にならない動詞や複合語のコストも必要。
export type SpeechLexicon = {
  entries: PackedRows;
  costs: PackedRows;
  pos: string[];
  categories: Uint8Array;
  unknown: { always: boolean; group: boolean; entries: { id: number; cost: number }[] }[];
};

export type SpeechToken = {
  surface_form: string;
  pos: string;
  reading?: string;
  alternatives?: string[];
  knownLengths?: Set<number>;
};
type Path = { start: number; id: number; cost: number; previous?: Path; token?: SpeechToken };

function segment(sentence: string, lexicon: SpeechLexicon): SpeechToken[] {
  const { costs, categories } = lexicon;
  const chars = [...sentence];
  const ends: Path[][] = [[{ start: 0, id: 0, cost: 0 }]];
  // 同点は先着順。開始位置順、同一見出しでは IPADIC の登録順を維持する。
  function connect(start: number, end: number, id: number, cost: number, token?: SpeechToken) {
    let best = Infinity;
    let previous: Path | undefined;
    for (const path of ends[start] ?? []) {
      const total = path.cost + row(costs, path.id)[id] + cost;
      if (total < best) {
        best = total;
        previous = path;
      }
    }
    (ends[end] ??= []).push({ start, id, cost: best, previous, token });
  }

  for (let start = 0; start < chars.length; start++) {
    const first = chars[start].charCodeAt(0);
    const lengths = new Set<number>();
    // 先頭文字別の可変長レコード。長さ各8bit、連接ID、符号付きコスト、残りの表記、読み。
    const entries = row(lexicon.entries, first);
    for (let p = 0; p < entries.length;) {
      const length = entries[p] & 255;
      const size = (entries[p] & 0xffff) >>> 8;
      const id = entries[p + 1];
      const cost = entries[p + 2];
      const suffix = p + 3;
      p = suffix + length + size;
      let j = 0;
      while (j < length && chars[start + 1 + j]?.charCodeAt(0) === (entries[suffix + j] & 0xffff)) j++;
      if (j !== length) continue;
      const end = start + 1 + length;
      lengths.add(length + 1);
      connect(start, end, id, cost, {
        surface_form: chars.slice(start, end).join(''), pos: lexicon.pos[id],
        knownLengths: lengths, reading: String.fromCharCode(...entries.subarray(p - size, p))
      });
    }

    const category = categories[first];
    const unknown = lexicon.unknown[category];
    if (lengths.size && !unknown.always) continue;
    let end = start + 1;
    if (unknown.group) {
      while (end < chars.length && categories[chars[end].charCodeAt(0)] === category) end++;
    }
    const surface_form = chars.slice(start, end).join('');
    // kuromoji の未知語は単独なら1文字、連結したときだけ UTF-16 の長さで格納される。
    const last = end === start + 1 ? end : start + surface_form.length;
    for (const { id, cost } of unknown.entries) {
      connect(start, last, id, cost, { surface_form, pos: lexicon.pos[id], knownLengths: lengths });
    }
  }
  const eos = ends.length;
  connect(eos - 1, eos, 0, 0);
  const tokens: SpeechToken[] = [];
  let end = eos - 1;
  for (let path = ends[eos][0].previous; path?.token; path = path.previous) {
    const token = path.token;
    // 最良経路の境界は固定し、同じ終端・表記の名詞と接頭詞の読みだけを拾う。
    const alternatives = new Set<string>();
    for (const other of ends[end]) {
      const t = other.token;
      if (other.start === path.start && t?.reading && t.surface_form === token.surface_form && t.reading !== token.reading) {
        alternatives.add(t.reading);
      }
    }
    if (alternatives.size) token.alternatives = [...alternatives];
    tokens.push(token);
    end = path.start;
  }
  return tokens.reverse();
}

export function speechTokens(text: string, lexicon: SpeechLexicon) {
  return text.split(/(?<=[、。])/u).flatMap(sentence => segment(sentence, lexicon));
}
