/**
 * 小書きかなを通常サイズへ（濁点・半濁点・長音は後段の fold で吸収する）。
 * 促音は {@link mapSokuonToTsuForComparable} で「ツ」へ写像する（削除しない）。
 * ひらがな/カタカナは {@link hiraganaToKatakana} でカタカナへ統一する。
 */
/** ひらがなの小書きのみ（カタカナ小書きは拗音・外来語表記を壊すため含めない）。 */
const SMALL_KANA_MAP: ReadonlyMap<string, string> = new Map([
  ['ぁ', 'あ'],
  ['ぃ', 'い'],
  ['ぅ', 'う'],
  ['ぇ', 'え'],
  ['ぉ', 'お'],
  ['ゃ', 'や'],
  ['ゅ', 'ゆ'],
  ['ょ', 'よ'],
  ['ゎ', 'わ'],
  ['ゕ', 'か'],
  ['ゖ', 'け']
]);

function mapSmallKanaToOrdinary(s: string): string {
  return [...s].map((ch) => SMALL_KANA_MAP.get(ch) ?? ch).join('');
}

/**
 * ひらがなの拗音（2文字）を対応するカタカナ1文字へ（検索の表記ゆれ吸収）。
 * 長いキーを先に置換する。
 */
const HIRAGANA_YOON_TO_KATAKANA: Record<string, string> = {
  きゃ: 'キャ',
  きゅ: 'キュ',
  きょ: 'キョ',
  ぎゃ: 'ギャ',
  ぎゅ: 'ギュ',
  ぎょ: 'ギョ',
  しゃ: 'シャ',
  しゅ: 'シュ',
  しょ: 'ショ',
  じゃ: 'ジャ',
  じゅ: 'ジュ',
  じょ: 'ジョ',
  ちゃ: 'チャ',
  ちゅ: 'チュ',
  ちょ: 'チョ',
  にゃ: 'ニャ',
  にゅ: 'ニュ',
  にょ: 'ニョ',
  ひゃ: 'ヒャ',
  ひゅ: 'ヒュ',
  ひょ: 'ヒョ',
  びゃ: 'ビャ',
  びゅ: 'ビュ',
  びょ: 'ビョ',
  ぴゃ: 'ピャ',
  ぴゅ: 'ピュ',
  ぴょ: 'ピョ',
  みゃ: 'ミャ',
  みゅ: 'ミュ',
  みょ: 'ミョ',
  りゃ: 'リャ',
  りゅ: 'リュ',
  りょ: 'リョ',
  ぢゃ: 'ヂャ',
  ぢゅ: 'ヂュ',
  ぢょ: 'ヂョ'
};

const HIRAGANA_YOON_ENTRIES = Object.entries(HIRAGANA_YOON_TO_KATAKANA).sort((a, b) => b[0].length - a[0].length);

function replaceHiraganaYoonWithKatakana(s: string): string {
  let out = s;
  for (const [k, rep] of HIRAGANA_YOON_ENTRIES) {
    out = out.split(k).join(rep);
  }
  return out;
}

/**
 * 促音（ひらがな `っ` / カタカナ `ッ`）を比較用の通常サイズへ写像する。
 * {@link hiraganaToKatakana} の後に呼ぶので、クエリ側は `ツ` に統一する。
 * DB 側の `REPLACE` チェーンは {@link PART_SEARCH_SOKUON_COMPARABLE_REPLACEMENTS} と同期すること。
 */
export function mapSokuonToTsuForComparable(s: string): string {
  return s.replace(/っ/g, 'ツ').replace(/ッ/g, 'ツ');
}

/**
 * PostgreSQL `REPLACE` 用。API の SQL と必ず同じ順序・文字で保つこと。
 */
export const PART_SEARCH_SOKUON_COMPARABLE_REPLACEMENTS: readonly Readonly<{ from: string; to: string }>[] = [
  { from: 'ッ', to: 'ツ' },
  { from: 'っ', to: 'つ' }
] as const;

/** PostgreSQL translate() と共有する、同じ位置同士のかな写像。 */
export const PART_SEARCH_KANA_FOLD_TRANSLATION = {
  from: 'がぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽゔゞガギグゲゴザジズゼゾダヂヅデドバビブベボパピプペポヴヷヸヹヺヾ',
  to: 'かきくけこさしすせそたちつてとはひふへほはひふへほうゝカキクケコサシスセソタチツテトハヒフヘホハヒフヘホウワヰヱヲヽ'
} as const;

const SPACING_VOICE_MARKS = '゛゜';
const SPACING_VOICE_MARK_PATTERN = new RegExp(`[${SPACING_VOICE_MARKS}]`, 'g');

/** 長音と、分離した濁点・半濁点（結合文字、全角、半角）。 */
export const PART_SEARCH_KANA_FOLD_DELETE = `ーｰ\u3099\u309a${SPACING_VOICE_MARKS}ﾞﾟ` as const;

const KANA_FOLD_MAP = new Map([...PART_SEARCH_KANA_FOLD_TRANSLATION.from]
  .map((ch, i) => [ch, [...PART_SEARCH_KANA_FOLD_TRANSLATION.to][i]]));

export function foldPartSearchKana(value: string): string {
  return [...value].map((ch) => PART_SEARCH_KANA_FOLD_DELETE.includes(ch) ? '' : (KANA_FOLD_MAP.get(ch) ?? ch)).join('');
}

/**
 * ひらがな（U+3041–U+3096）を対応するカタカナへ。
 */
export function hiraganaToKatakana(s: string): string {
  return [...s]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      if (code >= 0x3041 && code <= 0x3096) {
        return String.fromCodePoint(code + 0x60);
      }
      return ch;
    })
    .join('');
}

/**
 * カタカナ（U+30A1–U+30F6）を対応するひらがなへ。
 */
export function katakanaToHiragana(s: string): string {
  return [...s]
    .map((ch) => {
      const code = ch.codePointAt(0)!;
      if (code >= 0x30a1 && code <= 0x30f6) {
        return String.fromCodePoint(code - 0x60);
      }
      return ch;
    })
    .join('');
}

/**
 * 画面内の絞り込み用の比較値。1文字ずつ正規化するので、拗音の中の小書きかな(カタカナも)も畳み込む。
 */
const comparableCharCache = new Map<string, string>();

function toComparableChar(ch: string): string {
  let out = comparableCharCache.get(ch);
  if (out === undefined) {
    out = normalizePartSearchQuery(ch);
    comparableCharCache.set(ch, out);
  }
  return out;
}

export function toPartSearchComparable(value: string): string {
  return [...katakanaToHiragana(value.normalize('NFKC'))].map(toComparableChar).join('').toUpperCase();
}

/** 独立した濁点・半濁点を除いてから NFKC にする（NFKC はそれらを空白＋結合文字に変えるため）。 */
export function normalizeNfkcWithoutSpacingVoiceMarks(input: string): string {
  return input.replace(SPACING_VOICE_MARK_PATTERN, '').normalize('NFKC');
}

/**
 * 部品名検索用の正規化（表記ゆれ吸収の前処理）。
 * DB ILIKE とクライアント剪定で同一の前提にする。
 *
 * - Unicode NFKC
 * - trim
 * - 小書きかなを通常文字へ
 * - ひらがなをカタカナへ統一
 * - 促音を `ツ` へ写像（DB `REPLACE` と対）
 * - 濁点・半濁点・長音を吸収（DB `translate` と対）
 */
export function normalizePartSearchQuery(input: string): string {
  let s = normalizeNfkcWithoutSpacingVoiceMarks(input).trim();
  s = replaceHiraganaYoonWithKatakana(s);
  s = mapSmallKanaToOrdinary(s);
  s = hiraganaToKatakana(s);
  s = mapSokuonToTsuForComparable(s);
  return foldPartSearchKana(s);
}

/**
 * ILIKE 用に、正規化済みトークンを DB 側のひらがな/カタカナ混在に合わせて展開する。
 * （正規化カタカナと、そのひらがな版の両方で部分一致させる）
 */
export function partSearchTermVariantsForIlike(term: string): string[] {
  const n = normalizePartSearchQuery(term);
  if (n.length === 0) {
    return [];
  }
  const h = katakanaToHiragana(n);
  if (h === n) {
    return [n];
  }
  return [...new Set([n, h])];
}

/**
 * 全角英数字→半角・全角スペース→半角スペース・ASCII は大文字化。
 * 先に {@link normalizePartSearchQuery} でかなを統一する（登録製番ボタン下段の機種名と整合）。
 */
export function normalizeMachineNameForPartSearch(value: string | null | undefined): string {
  if (value == null) {
    return '';
  }
  const kanaUnified = normalizePartSearchQuery(String(value).trim());
  const half = kanaUnified
    .replace(/[\uFF01-\uFF5E]/g, (char) => String.fromCharCode(char.codePointAt(0)! - 0xfee0))
    .replace(/\u3000/g, ' ');
  return half.toUpperCase();
}
