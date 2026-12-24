import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installPopStateGuards } from '../../../navigation/popStateGuards';
import { useInspectionDrawingUnsavedChangesGuard } from '../useInspectionDrawingUnsavedChangesGuard';

// 本番(main.tsx)と同じく、BrowserRouter より先に登録する。
installPopStateGuards();

function GuardFixture({ shouldBlock }: { shouldBlock: boolean }) {
  useInspectionDrawingUnsavedChangesGuard(shouldBlock);
  return <a href="/kiosk/part-measurement/inspection">一覧へ戻る</a>;
}

function renderGuard(shouldBlock: boolean) {
  render(<MemoryRouter><GuardFixture shouldBlock={shouldBlock} /></MemoryRouter>);
}

describe('useInspectionDrawingUnsavedChangesGuard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prevents internal navigation when the user cancels', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderGuard(true);
    const event = fireEvent.click(screen.getByRole('link', { name: '一覧へ戻る' }));

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(event).toBe(false);
  });

  it('allows internal navigation when the user confirms', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderGuard(true);
    let defaultPreventedBeforeTestHandler: boolean | null = null;
    const link = screen.getByRole('link', { name: '一覧へ戻る' });
    link.addEventListener('click', (event) => {
      defaultPreventedBeforeTestHandler = event.defaultPrevented;
      event.preventDefault();
    });
    fireEvent.click(link);

    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(defaultPreventedBeforeTestHandler).toBe(false);
  });

  it('does not prompt when disabled', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderGuard(false);
    let defaultPreventedBeforeTestHandler: boolean | null = null;
    const link = screen.getByRole('link', { name: '一覧へ戻る' });
    link.addEventListener('click', (event) => {
      defaultPreventedBeforeTestHandler = event.defaultPrevented;
      event.preventDefault();
    });
    fireEvent.click(link);

    expect(confirmSpy).not.toHaveBeenCalled();
    expect(defaultPreventedBeforeTestHandler).toBe(false);
  });

  it.each([true, false])('handles browser Back with dirty=%s', async (shouldBlock) => {
    const { state } = window.history;
    const url = window.location.href;
    window.history.replaceState({ idx: 0 }, '', '/library');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const view = render(
      <BrowserRouter>
        <Routes>
          <Route path="/library" element={<Link to="/edit">図面を編集</Link>} />
          <Route path="/edit" element={<GuardFixture shouldBlock={shouldBlock} />} />
        </Routes>
      </BrowserRouter>
    );
    try {
      fireEvent.click(screen.getByRole('link', { name: '図面を編集' }));
      window.history.back();

      if (shouldBlock) {
        await waitFor(() => {
          expect(confirm).toHaveBeenCalledExactlyOnceWith('保存されていない変更があります。保存せずに移動しますか？');
          expect(window.location.pathname).toBe('/edit');
          expect(screen.getByRole('link', { name: '一覧へ戻る' })).toBeVisible();
        });
        confirm.mockReturnValue(true);
        window.history.back();
      }
      expect(await screen.findByRole('link', { name: '図面を編集' })).toBeVisible();
      expect(confirm).toHaveBeenCalledTimes(shouldBlock ? 2 : 0);
    } finally {
      view.unmount();
      window.history.replaceState(state, '', url);
    }
  });
});
