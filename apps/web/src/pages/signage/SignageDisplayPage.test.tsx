import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SignageDisplayPage } from './SignageDisplayPage';
import { SignageLiteDisplayPage } from './SignageLiteDisplayPage';

const state = vi.hoisted(() => ({
  query: {} as { data?: unknown; error?: Error; isLoading?: boolean },
  key: 'screen'
}));
vi.mock('../../api/hooks', () => ({ useSignageContent: () => state.query }));
vi.mock('../../api/client', () => ({ getSignageCurrentImageUrl: (tick: number) => '/frame-' + tick }));
vi.mock('../../lib/client-key', () => ({ resolveClientKey: () => ({ key: state.key }) }));
vi.mock('../../components/common/ProtectedImage', () => ({ ProtectedImage: () => null }));

beforeEach(() => {
  vi.useFakeTimers();
  state.query = {};
  state.key = 'screen';
});
afterEach(() => vi.useRealTimers());

const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const pdf = { id: 'left', name: '左', pages: ['/a', '/b'], slideInterval: 2 };

describe('SignageDisplayPage', () => {
  it.each([
    [{ isLoading: true }, '読み込み中...'],
    [{ error: new Error() }, 'コンテンツを取得できません'],
    [{}, '表示できるコンテンツがありません'],
    [{ data: { contentType: 'PDF', pdf: { pages: [] } } }, 'PDFが設定されていません']
  ] as const)('shows a state screen without rotating %s', (query, label) => {
    state.query = query;
    render(<SignageDisplayPage />);
    expect(screen.getByText(label)).toBeVisible();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('wraps, resets on replacement and stops on switching to a static PDF', () => {
    state.query.data = { contentType: 'PDF', displayMode: 'SLIDESHOW', pdf };
    const view = render(<SignageDisplayPage />);
    advance(2000);
    expect(screen.getByAltText('PDF Page 2')).toHaveAttribute('src', '/b');
    advance(2000);
    expect(screen.getByAltText('PDF Page 1')).toHaveAttribute('src', '/a');
    advance(2000);
    state.query.data = { contentType: 'PDF', displayMode: 'SINGLE', pdf: { ...pdf, pages: ['/new'] } };
    view.rerender(<SignageDisplayPage />);
    expect(screen.getByAltText('PDF')).toHaveAttribute('src', '/new');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('tries the fallback only once and accepts a new PDF afterwards', () => {
    state.query.data = { contentType: 'PDF', displayMode: 'SINGLE', pdf };
    const view = render(<SignageDisplayPage />);
    const image = screen.getByAltText('PDF') as HTMLImageElement;
    const setter = vi.spyOn(image, 'src', 'set');
    fireEvent.error(image);
    fireEvent.error(image);
    expect(setter).toHaveBeenCalledExactlyOnceWith('/placeholder-pdf.png');
    setter.mockRestore();
    state.query.data = { contentType: 'PDF', displayMode: 'SINGLE', pdf: { ...pdf, pages: ['/next'] } };
    view.rerender(<SignageDisplayPage />);
    expect(screen.getByAltText('PDF')).toHaveAttribute('src', '/next');
  });

  it('runs two slots at their own speeds and releases both timers', () => {
    state.query.data = {
      contentType: 'SPLIT', displayMode: 'SLIDESHOW', pdf,
      pdfsById: { left: pdf, right: { ...pdf, id: 'right', pages: ['/c', '/d', '/e'] } },
      layoutConfig: { layout: 'SPLIT', slots: [
        { position: 'LEFT', kind: 'pdf', config: { pdfId: 'left', displayMode: 'SLIDESHOW', slideInterval: 3 } },
        { position: 'RIGHT', kind: 'pdf', config: { pdfId: 'right', displayMode: 'SLIDESHOW', slideInterval: 2 } }
      ] }
    };
    const view = render(<SignageDisplayPage />);
    const sources = () => screen.getAllByRole('img').map(img => img.getAttribute('src'));
    advance(2000);
    expect(sources()).toEqual(['/a', '/d']);
    advance(2000);
    expect(sources()).toEqual(['/b', '/e']);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('uses one canvas refresh timer through repeated renders and releases it', () => {
    state.query.data = { contentType: 'TOOLS', layoutConfig: { layout: 'CANVAS' } };
    const view = render(<SignageDisplayPage />);
    for (let i = 0; i < 10; i++) view.rerender(<SignageDisplayPage />);
    advance(60_000);
    expect(screen.getByRole('img')).toHaveAttribute('src', '/frame-12');
    expect(vi.getTimerCount()).toBe(1);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('advances the right slideshow independently of a static left PDF', () => {
    state.query.data = {
      contentType: 'SPLIT', displayMode: 'SINGLE', pdf,
      pdfsById: { left: pdf, right: { ...pdf, id: 'right', name: '右', pages: ['/c', '/d'] } },
      layoutConfig: { layout: 'SPLIT', slots: [
        { position: 'LEFT', kind: 'pdf', config: { pdfId: 'left', displayMode: 'SINGLE' } },
        { position: 'RIGHT', kind: 'pdf', config: { pdfId: 'right', displayMode: 'SLIDESHOW', slideInterval: 2 } }
      ] }
    };
    render(<SignageDisplayPage />);
    advance(2000);
    expect(screen.getAllByRole('img').map(img => img.getAttribute('src'))).toEqual(['/a', '/d']);
  });
});

describe('SignageLiteDisplayPage', () => {
  it('does not request an image without a client key', () => {
    state.key = '';
    const { container } = render(<SignageLiteDisplayPage />);
    expect(screen.getByText(/clientKey が未設定/)).toBeVisible();
    expect(container.querySelector('img')).toBeNull();
  });

  it('recovers on the next successful image and stops polling when closed', () => {
    const view = render(<SignageLiteDisplayPage />);
    const image = screen.getByAltText('');
    fireEvent.error(image);
    expect(screen.getByRole('alert')).toHaveTextContent('画像を取得できません');
    advance(29_999);
    expect(image).toHaveAttribute('src', '/frame-0');
    advance(1);
    expect(image).toHaveAttribute('src', '/frame-1');
    fireEvent.load(image);
    expect(screen.queryByRole('alert')).toBeNull();
    advance(3_600_000);
    expect(image).toHaveAttribute('src', '/frame-121');
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
