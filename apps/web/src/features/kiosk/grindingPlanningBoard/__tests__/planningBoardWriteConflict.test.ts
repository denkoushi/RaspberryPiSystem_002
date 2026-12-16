import { describe, expect, it } from 'vitest';

import { planningBoardStaleWriteMessage, planningBoardWriteErrorMessage } from '../planningBoardWriteConflict';

const fallback = '保存できませんでした。時間をおいて再試行してください。';
const axiosError = (status: number, data?: { errorCode?: string; message?: unknown }) => ({ isAxiosError: true, response: { status, data } });

describe('planningBoardWriteErrorMessage', () => {
  it('shows the server reason for a rejected request (400)', () => {
    expect(planningBoardWriteErrorMessage(axiosError(400, { errorCode: 'PAST_DUE_DATE', message: '過去の日付は指定できません' }), fallback))
      .toBe('過去の日付は指定できません');
  });
  it('keeps the server reason for 409 and the stale message for stale writes', () => {
    expect(planningBoardWriteErrorMessage(axiosError(409, { message: '特別納期の帯が違います' }), fallback)).toBe('特別納期の帯が違います');
    expect(planningBoardWriteErrorMessage(axiosError(409, { errorCode: 'STALE_SESSAKU_PIECES', message: 'x' }), fallback)).toBe(planningBoardStaleWriteMessage);
  });
  it.each([
    ['400 without a message', axiosError(400)],
    ['400 with a non-string message', axiosError(400, { message: { detail: 'x' } })],
    ['500 with a message', axiosError(500, { message: 'Internal Server Error' })],
    ['403 with a message', axiosError(403, { message: 'forbidden' })],
    ['network error', new Error('Network Error')],
  ])('falls back for %s', (_name, error) => {
    expect(planningBoardWriteErrorMessage(error, fallback)).toBe(fallback);
  });
});
