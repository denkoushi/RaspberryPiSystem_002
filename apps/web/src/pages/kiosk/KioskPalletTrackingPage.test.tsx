import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { KioskPalletTrackingPage } from './KioskPalletTrackingPage';

const timeline = vi.fn();
vi.mock('../../api/hooks', () => import('../../api/hooks/pallet-tracking'));
vi.mock('../../api/client', () => ({ getPalletTrackingTimeline: (range: unknown) => timeline(range) }));
vi.mock('@tanstack/react-query', () => ({
  useQuery: ({ enabled, queryFn }: { enabled?: boolean; queryFn: () => unknown }) =>
    enabled === false ? {} : queryFn()
}));
vi.mock('../../features/pallet-tracking/usePalletFrameImage', () => ({ usePalletFrameImage: () => null }));
vi.mock('../../features/pallet-tracking/usePalletPartLinks', () => ({ usePalletPartLinks: () => ({ parts: new Map() }) }));
vi.mock('../../features/pallet-tracking/PalletTrackingCanvas', () => ({ PalletTrackingCanvas: () => null }));
vi.mock('../../features/pallet-tracking/PalletTrackingLanes', () => ({ PalletTrackingLanes: () => null }));
vi.mock('../../features/pallet-tracking/PalletSeibanShelf', () => ({ PalletSeibanShelf: () => null }));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-30T01:01:29Z'));
  timeline.mockReset().mockReturnValue({});
});
afterEach(() => { vi.useRealTimers(); });

it('aligns the live range to 30 seconds and stops playback on range change', () => {
  render(<KioskPalletTrackingPage />);
  expect(timeline).toHaveBeenLastCalledWith({ from: '2026-12-30T00:01:00.000Z', to: '2026-12-30T01:01:00.000Z' });
  fireEvent.click(screen.getByText('再生'));
  expect(screen.getByText('停止')).toBeInTheDocument();
  fireEvent.click(screen.getByText('4時間'));
  expect(screen.getByText('再生')).toBeInTheDocument();
  expect(timeline).toHaveBeenLastCalledWith({ from: '2026-12-29T21:01:00.000Z', to: '2026-12-30T01:01:00.000Z' });
});

it('uses the selected JST working day and ignores shortcuts inside date input', () => {
  render(<KioskPalletTrackingPage />);
  const date = screen.getByLabelText('日付');
  fireEvent.change(date, { target: { value: '2026-12-01' } });
  expect(timeline).toHaveBeenLastCalledWith({ from: '2026-11-30T21:00:00.000Z', to: '2026-12-01T09:00:00.000Z' });
  fireEvent.keyDown(date, { key: ' ' });
  expect(screen.getByText('再生')).toBeInTheDocument();
  fireEvent.keyDown(document.body, { key: ' ' });
  expect(screen.getByText('停止')).toBeInTheDocument();
});

it('toggles shelf and trail independently', () => {
  render(<KioskPalletTrackingPage />);
  fireEvent.click(screen.getByText('軌跡'));
  fireEvent.click(screen.getByText('製番'));
  expect(screen.getByText('軌跡')).toHaveAttribute('aria-pressed', 'false');
  expect(screen.getByText('製番')).toHaveAttribute('aria-expanded', 'true');
});

it('waits for the first nonempty interval after JST midnight before requesting today', () => {
  vi.setSystemTime(new Date('2026-12-29T15:00:12Z'));
  render(<KioskPalletTrackingPage />);
  fireEvent.click(screen.getByRole('button', { name: '今日' }));
  expect(timeline).toHaveBeenCalledTimes(1); // initial hour only
  act(() => vi.advanceTimersByTime(30_000));
  expect(timeline).toHaveBeenLastCalledWith({ from: '2026-12-29T15:00:00.000Z', to: '2026-12-29T15:00:30.000Z' });
});
