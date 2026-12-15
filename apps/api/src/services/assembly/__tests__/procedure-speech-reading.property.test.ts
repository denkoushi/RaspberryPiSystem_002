import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import { buildReadingIndex, matchReadings, speechCandidates } from '../procedure-speech-reading.js';

it('keeps the decision for each occurrence independent of the other occurrences', async () => {
  const index = await buildReadingIndex(new Set(['研削', '検索']));
  fc.assert(fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 3 }), schedule => {
    const heard = schedule.map(s => s ? 'ケンサクの予定' : '製番でケンサクして').join('、');
    const expected = schedule.map(s => s ? '研削の予定' : '製番でケンサクして').join('、');
    const { ranked, chosen, toScore } = speechCandidates(heard, index);
    expect(chosen.text).toBe(expected);
    expect(ranked).toHaveLength(3 ** schedule.length);
    expect(toScore).toHaveLength(schedule.every(Boolean) ? 0 : 3 ** schedule.filter(s => !s).length);
  }));
}, 15_000);

it('uses the utterance boundaries for screen hints and confirmed neighbors', async () => {
  const kana = [
    ['しゅっかがある', '出荷'], ['のうきはいつ', '納期'], ['今日のぶひんの予定は', '部品'],
    ['きかいの予定は', '機械'], ['ほんたいの予定は', '本体'], ['といしの予定は', '砥石'],
    ['せいそうの予定は', '清掃'], ['今日のけんすうは', '件数'], ['ゆうせんの予定は', '優先'],
    ['こうさの結果を教えて', '公差'], ['せいどの結果を教えて', '精度'], ['こうどの結果を教えて', '硬度'],
    ['今日していの部品', '指定'], ['ひんしつほしょうかはいつ', '品質保証課']
  ];
  const index = await buildReadingIndex(
    new Set(['研削', '伝票', '製番', '検査', '交換', '取付', '遅れ', ...kana.map(([, word]) => word)]),
    ['伝票を教えて', '製番を教えて', '検査の結果を教えて', '砥石の交換はいつ', 'A123の研削はいつ終わる']
  );
  for (const [heard, expected, margin] of [
    ['検索の着手', '検索の着手', 2],
    ['検索の完成', '検索の完成', 2],
    ['検索の着手時刻を教えて', '検索の着手時刻を教えて', 2],
    ['今日の検索の予定は', '今日の研削の予定は', 6],
    ['デンピョウを教えて', '伝票を教えて', 7],
    ['セイバンを教えて', '製番を教えて', 7],
    ['けんさの結果を教えて', '検査の結果を教えて', 7],
    ['砥石の好感はいつ', '砥石の交換はいつ', 5]
  ] as const) {
    const { chosen, priorMargin } = speechCandidates(heard, index);
    expect([chosen.text, priorMargin], heard).toEqual([expected, margin]);
  }
  for (const [heard, word] of kana) {
    expect(speechCandidates(heard, index).pairs.map(pair => pair.to), heard).toContain(word);
  }
  for (const text of ['取り付けていました', '交感神経']) {
    expect(speechCandidates(text, index).pairs).toEqual([]);
  }
  const canonical = matchReadings('遅れている', index, true);
  expect(canonical.render(canonical.pairs)).toBe('遅れている');
}, 15_000);

it('uses alternate readings without treating a dictionary word as fragments', async () => {
  const index = await buildReadingIndex(new Set(['何件', '製番', '研削', '研削工程', '機械課']));
  for (const [heard, expected] of [
    ['今日の分は何県ですか', '今日の分は何件ですか'],
    ['成盤を確認', '製番を確認'],
    ['検索工程の確認', '研削工程の確認']
  ]) {
    const result = speechCandidates(heard, index);
    expect(result.chosen.text, heard).toBe(expected);
    expect(result.toScore).toEqual([]);
    expect(result.priorMargin).toBe(3);
  }
  for (const text of ['製番で検索して', '作業を機械化できる', '何件']) {
    expect(speechCandidates(text, index).chosen.text).toBe(text);
  }
}, 15_000);
