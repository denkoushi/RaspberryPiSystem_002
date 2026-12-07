import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { mailStocktakePdf } from '../../../api/domains/stocktake';

import { clearStocktakeMailError, startStocktakeMail, useStocktakeMailSend } from './stocktakeMailSend';


vi.mock('../../../api/domains/stocktake', () => ({
  mailStocktakePdf: vi.fn(),
  stocktakeErrorMessage: (_error: unknown, fallback: string) => fallback
}));

const mail = vi.mocked(mailStocktakePdf);

describe('stocktakeMailSend', () => {
  beforeEach(() => { mail.mockReset(); });

  it('ignores a second start while sending, then counts the success', async () => {
    let finish!: () => void;
    mail.mockReturnValue(new Promise<void>(resolve => { finish = resolve; }));
    const { result } = renderHook(() => useStocktakeMailSend());
    const before = result.current.sent;
    startStocktakeMail('a', 'all');
    startStocktakeMail('b', 'all');
    expect(mail).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(result.current.sending).toBe(true));
    finish();
    await waitFor(() => expect(result.current.sending).toBe(false));
    expect(result.current.sent).toBe(before + 1);
    expect(result.current.error).toBeUndefined();
  });

  it('keeps the failure until it is cleared', async () => {
    mail.mockRejectedValue(new Error('x'));
    const { result } = renderHook(() => useStocktakeMailSend());
    const before = result.current.sent;
    startStocktakeMail('a', 'todo');
    await waitFor(() => expect(result.current.error).toBe('送信できませんでした'));
    expect(result.current.sending).toBe(false);
    expect(result.current.sent).toBe(before);
    clearStocktakeMailError();
    await waitFor(() => expect(result.current.error).toBeUndefined());
  });
});
