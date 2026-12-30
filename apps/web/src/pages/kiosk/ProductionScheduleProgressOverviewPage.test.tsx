import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PROGRESS_OVERVIEW_SEIBAN_FILTER_SCHEMA_VERSION as schemaVersion,
  PROGRESS_OVERVIEW_SEIBAN_FILTER_STORAGE_KEY as key
} from '../../features/kiosk/productionSchedule/useProgressOverviewSeibanFilter';

import { ProductionScheduleProgressOverviewPage } from './ProductionScheduleProgressOverviewPage';

import type { ProductionScheduleProgressOverviewResult } from '../../api/client';

const overview = vi.hoisted(() => vi.fn());
vi.mock('../../api/hooks', () => ({ useKioskProductionScheduleProgressOverview: overview }));

const item = (fseiban: string) => ({ fseiban, seibanJoinKey: fseiban, machineName: null, dueDate: null, parts: [] });
const data: ProductionScheduleProgressOverviewResult = {
  updatedAt: null, registeredFseibans: ['A', 'B'], scheduled: [item('A')], unscheduled: [item('B')]
};
afterEach(() => { localStorage.removeItem(key); });

describe('ProductionScheduleProgressOverviewPage', () => {
  it.each([
    [[], '登録製番がありません'],
    [['A'], '進捗を表示できる製番がありません']
  ] as const)('distinguishes an empty registration from missing rows (%j)', (registeredFseibans, message) => {
    overview.mockReturnValue({ data: { ...data, registeredFseibans, scheduled: [], unscheduled: [] } });
    render(<ProductionScheduleProgressOverviewPage />);
    expect(screen.getByText(message, { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /製番フィルタ/ })).toBeDisabled();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });

  it('blocks duplicate refreshes, offers a retry on failure and returns to scheduled then unscheduled cards', () => {
    const refetch = vi.fn();
    overview.mockReturnValue({ isLoading: true, isFetching: true, refetch });
    const view = render(<ProductionScheduleProgressOverviewPage />);
    expect(screen.getByRole('button', { name: '更新中...' })).toBeDisabled();
    expect(screen.queryByText(/登録製番がありません/)).not.toBeInTheDocument();
    overview.mockReturnValue({ isError: true, refetch });
    view.rerender(<ProductionScheduleProgressOverviewPage />);
    expect(screen.getByText(/取得に失敗/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '手動更新' }));
    expect(refetch).toHaveBeenCalledOnce();
    overview.mockReturnValue({ data, refetch });
    view.rerender(<ProductionScheduleProgressOverviewPage />);
    expect(screen.getAllByRole('article').map(card => card.querySelector('header span')?.textContent)).toEqual(['A', 'B']);
  });

  it.each(['{', 'null', JSON.stringify({ schemaVersion: schemaVersion + 1, selectionBySeiban: { A: false } })])(
    'ignores broken or incompatible stored filters (%s)', raw => {
      localStorage.setItem(key, raw);
      overview.mockReturnValue({ data });
      render(<ProductionScheduleProgressOverviewPage />);
      expect(screen.getAllByRole('article')).toHaveLength(2);
    }
  );

  it('preserves all-off through loading and failure, but clears obsolete choices on a successful empty list', () => {
    const saved = JSON.stringify({ schemaVersion, selectionBySeiban: { A: false, B: false } });
    localStorage.setItem(key, saved);
    overview.mockReturnValue({ isLoading: true });
    const view = render(<ProductionScheduleProgressOverviewPage />);
    expect(localStorage.getItem(key)).toBe(saved);
    overview.mockReturnValue({ isError: true });
    view.rerender(<ProductionScheduleProgressOverviewPage />);
    expect(localStorage.getItem(key)).toBe(saved);
    overview.mockReturnValue({ data });
    view.rerender(<ProductionScheduleProgressOverviewPage />);
    expect(screen.getByText(/フィルタで非表示/)).toBeInTheDocument();
    overview.mockReturnValue({ data: { ...data, scheduled: [], unscheduled: [] } });
    view.rerender(<ProductionScheduleProgressOverviewPage />);
    expect(JSON.parse(localStorage.getItem(key)!).selectionBySeiban).toEqual({});
  });

  it('keeps a hidden item when a loaded list gains another seiban and allows restoring all cards', () => {
    localStorage.setItem(key, JSON.stringify({ schemaVersion, selectionBySeiban: { A: false, B: 'false' } }));
    overview.mockReturnValue({ data });
    const view = render(<ProductionScheduleProgressOverviewPage />);
    expect(screen.getByRole('article')).toHaveTextContent('B');
    overview.mockReturnValue({ data: { ...data, registeredFseibans: ['A', 'B', 'C'], unscheduled: [item('B'), item('C')] } });
    view.rerender(<ProductionScheduleProgressOverviewPage />);
    fireEvent.click(screen.getByRole('button', { name: '製番フィルタ (2/3)' }));
    fireEvent.click(screen.getByRole('button', { name: '全てOFF' }));
    expect(screen.getByText(/フィルタで非表示/)).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '全てON' }));
    expect(screen.getAllByRole('article')).toHaveLength(3);
  });
});
