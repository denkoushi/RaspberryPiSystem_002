import { describe, expect, it } from 'vitest';

import { resolveSelfInspectionSessionNotice } from '../selfInspectionSessionNotice';

describe('resolveSelfInspectionSessionNotice', () => {
  const allInputs = {
    actionError: '操作エラー',
    nfcMessage: 'NFCエラー',
    guideHint: 'ガイド通知',
    saveReason: '保存不可',
    completeHint: '完了案内'
  };

  it.each([
    [{}, '操作エラー', 'amber'],
    [{ actionError: null }, 'NFCエラー', 'amber'],
    [{ actionError: null, nfcMessage: null }, 'ガイド通知', 'cyan'],
    [{ actionError: null, nfcMessage: null, guideHint: null }, '保存不可', 'neutral'],
    [{ actionError: null, nfcMessage: null, guideHint: null, saveReason: null }, '完了案内', 'cyan']
  ] as const)('uses the fixed priority for %o', (overrides, message, tone) => {
    expect(resolveSelfInspectionSessionNotice({ ...allInputs, ...overrides })).toEqual({ message, tone });
  });

  it('uses red only for the out-of-tolerance save reason', () => {
    expect(resolveSelfInspectionSessionNotice({ saveReason: '公差外未確認', saveReasonIsOutOfTolerance: true }))
      .toEqual({ message: '公差外未確認', tone: 'red' });
  });

  it('shows the complete hint instead of a no-changes save reason, but keeps other save reasons first', () => {
    expect(
      resolveSelfInspectionSessionNotice({
        saveReason: '保存する変更がありません。',
        saveReasonIsNoChanges: true,
        completeHint: '完了できない理由'
      })
    ).toEqual({ message: '完了できない理由', tone: 'cyan' });
    expect(
      resolveSelfInspectionSessionNotice({ saveReason: '保存する変更がありません。', saveReasonIsNoChanges: true })
    ).toEqual({ message: '保存する変更がありません。', tone: 'neutral' });
    expect(resolveSelfInspectionSessionNotice({ saveReason: '未入力あり', completeHint: '完了できない理由' }))
      .toEqual({ message: '未入力あり', tone: 'neutral' });
  });

  it('returns null when no notice exists', () => {
    expect(resolveSelfInspectionSessionNotice({})).toBeNull();
  });
});
