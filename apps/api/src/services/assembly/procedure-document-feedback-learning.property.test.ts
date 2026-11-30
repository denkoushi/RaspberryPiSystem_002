import { createHash } from 'node:crypto';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { feedbackRatedThrough, feedbackSplit, isBetterFeedback, parseAdditions, parseMatchedItems, scoreFeedbackCases, selectFeedbackCases } from './procedure-document-feedback-learning.js';
import { buildProcedureDocumentFeedbackPrompt, parseFeedback, PROMPT_VERSION } from './procedure-document-feedback.prompt.js';

const modelInput = '文書名: テスト要領書\n\n=== 文書の文字(ページごと)\n1ページ目\n組み立てる\n\n=== 貼ってある写真を読んだ結果\n写真の説明\n\n=== 文書の文字を含む例';
const identity = (text: string) => text;

describe('感想学習の組み立てと比較', () => {
  it('追加が空なら既存メッセージの全バイトと版が一致する', () => {
    const prompt = buildProcedureDocumentFeedbackPrompt(modelInput, []);
    expect(PROMPT_VERSION).toBe('4ec8977c7ffb');
    expect(prompt?.promptVersion).toBe('4ec8977c7ffb');
    expect(createHash('sha256').update(JSON.stringify(prompt?.messages)).digest('hex'))
      .toBe('c27447da8c05dd5b891d0c5c905ea7bcc4fcb790ff3b5f3643e49f8736b1fea1');
  });

  it('追加は専門知識の末尾に入り、保存済み入力の並びを保って版が変わる', () => {
    const original = buildProcedureDocumentFeedbackPrompt(modelInput)!;
    const updated = buildProcedureDocumentFeedbackPrompt(modelInput, ['追加の知識。'])!;
    expect(updated.messages[0]).toEqual(original.messages[0]);
    expect(updated.messages[1]!.content.replace('\n追加の知識。', '')).toBe(original.messages[1]!.content);
    expect(updated.messages[1]!.content).toContain('追加の知識。\n\n=== 文書の文字(ページごと)');
    expect(updated.promptVersion).not.toBe(original.promptVersion);
    expect(buildProcedureDocumentFeedbackPrompt('保存形式外')).toBeNull();
  });

  it('上限内で古い順に選び、同じ改訂系列を同じ側にまとめる', () => {
    const rows = [
      { id: 'old', revisionRootId: 'root-c', latest: new Date(1) },
      { id: 'new-1', revisionRootId: 'root-a', latest: new Date(3) },
      { id: 'new-2', revisionRootId: 'root-a', latest: new Date(2) },
    ];
    expect(feedbackSplit('root-a')).toBe('improve');
    expect(feedbackSplit('root-c')).toBe('holdout');
    expect(selectFeedbackCases(rows, 2).map(row => row.id)).toEqual(['old', 'new-2']);
    expect(selectFeedbackCases(rows.slice(1), 2)).toEqual([]);
  });

  it('選ばれなかった候補の評価を飛ばさず、読んだ位置は必ず進む', () => {
    fc.assert(fc.property(fc.array(fc.tuple(fc.uuid(), fc.integer({ min: 1, max: 1_000 }))), fc.integer({ min: 2, max: 10 }), (extra, limit) => {
      const rows = [['root-a', 1], ['root-c', 2], ...extra].map(([root, time], i) => ({
        id: String(i), revisionRootId: String(root), latest: new Date(Number(time)),
      }));
      const selected = selectFeedbackCases(rows, limit);
      const through = feedbackRatedThrough(rows, selected);
      const oldest = Math.min(...rows.map(row => row.latest.getTime()));
      expect(through.getTime()).toBeGreaterThanOrEqual(oldest);
      for (const row of rows.filter(row => !selected.includes(row) && row.latest.getTime() > oldest)) {
        expect(row.latest.getTime()).toBeGreaterThan(through.getTime());
      }
      if (selected.length === rows.length) expect(through.getTime()).toBe(Math.max(...rows.map(row => row.latest.getTime())));
    }));
  });

  it('候補の入力順に関係なく、両側を含む同じ選択を返す', () => {
    fc.assert(fc.property(fc.uniqueArray(fc.uuid()), fc.integer({ min: 2, max: 10 }), (roots, limit) => {
      const rows = ['root-a', 'root-c', ...roots].map((revisionRootId, i) => ({ id: String(i), revisionRootId, latest: new Date(i) }));
      const result = selectFeedbackCases(rows, limit);
      expect(result).toEqual(selectFeedbackCases([...rows].reverse(), limit));
      expect(result.length).toBe(Math.min(rows.length, limit));
      expect(new Set(result.map(row => feedbackSplit(row.revisionRootId))).size).toBe(2);
    }));
  });

  it('保持した件数は分母以内で、全体と確認用の条件をともに満たすときだけ改善とする', () => {
    const judgement = (verdict: 'miss' | 'useful', before: boolean, after: boolean) => ({ verdict, before, after });
    const improve = { split: 'improve' as const, judgement: [judgement('miss', true, false), judgement('useful', false, true)] };
    const holdout = { split: 'holdout' as const, judgement: [judgement('useful', true, true)] };
    const score = scoreFeedbackCases([improve, holdout]);
    expect(score.improve.miss).toEqual({ count: 1, before: 1, after: 0 });
    expect(isBetterFeedback(score)).toBe(true);
    expect(isBetterFeedback(scoreFeedbackCases([improve, { ...holdout, judgement: [judgement('useful', true, false)] }]))).toBe(false);
    expect(isBetterFeedback(scoreFeedbackCases([{ ...improve, judgement: [judgement('miss', true, true)] }, holdout]))).toBe(false);
  });

  it('JSONの形を確認し、重複と範囲外の値を除く', () => {
    const raw = JSON.stringify({ additions: [' 既知の知識 ', ' あ'.repeat(121), '新しい知識。', ' 新しい知識 ', '別の知識。', 'さらに別の知識。', '四つ目。'] });
    expect(parseAdditions(raw, '既知の知識。', identity)).toEqual(['新しい知識。', '別の知識。', 'さらに別の知識。']);
    expect(parseAdditions('{"additions":{}}', '', identity)).toEqual([]);
    expect(parseMatchedItems('{"matched":[2,1,2,-1,0,"3",1.5,4]}', 3)).toEqual(new Set([2, 1]));
    expect(parseMatchedItems('{"matched":[]}', 3)).toEqual(new Set());
    expect(parseMatchedItems('{"matched":', 3)).toBeNull();
    expect(parseMatchedItems('{"matched":1}', 3)).toBeNull();
    const empty = { questions: [], missing: [], unclear: [], ideas: [] };
    expect(parseFeedback(JSON.stringify(empty), identity, true)).toEqual(empty);
    expect(parseFeedback(JSON.stringify(empty), identity)).toBeNull();
  });
});
