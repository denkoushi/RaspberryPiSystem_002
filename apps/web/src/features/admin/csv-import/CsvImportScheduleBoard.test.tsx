import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { CsvImportScheduleBoard } from './CsvImportScheduleBoard';
import { CsvImportScheduleInspector } from './CsvImportScheduleInspector';
import { useCsvImportScheduleBoard } from './useCsvImportScheduleBoard';

import type { CsvImportSchedule } from '../../../api/backup';

const { mutateAsync } = vi.hoisted(() => ({ mutateAsync: vi.fn() }));
vi.mock('../../../api/hooks', () => ({
  useCsvImportScheduleMutations: () => ({ update: { mutateAsync } }),
  useRecentCsvImportHistory: () => ({}),
}));

const row: CsvImportSchedule = {
  id: 'test-import', name: '取込A', schedule: '5,35 * * * 6', enabled: true, replaceExisting: false
};

function ScheduleBoard() {
  const board = useCsvImportScheduleBoard([row]);
  return (
    <CsvImportScheduleBoard board={board} actions={null} inspector={
      <CsvImportScheduleInspector board={board} scheduleId={row.id} cron={row.schedule} subjects={[]}
        showDScheduleMinutesRuns={false} isRunning={false} runDisabled={false} onRun={vi.fn()} onOpenDetail={vi.fn()} />
    } />
  );
}

it('edits and saves the night band from the board without replacing the daytime cron', async () => {
  render(<ScheduleBoard />);
  const button = (name: string) => screen.getByRole('button', { name, exact: true });
  fireEvent.click(within(screen.getAllByRole('group', { name: '曜日' })[0]).getByRole('button', { name: '土' }));
  fireEvent.click(button('20時'));
  expect(button('取込A 20:05')).toBeVisible();

  fireEvent.click(button('あり'));
  expect(button('20時 夜')).toBeVisible();
  expect(screen.queryByRole('button', { name: /^取込A 20:/ })).not.toBeInTheDocument();
  fireEvent.click(within(screen.getByRole('group', { name: '夜の間隔（分）' })).getByRole('button', { name: '20' }));
  fireEvent.click(button('夜の開始の分を1つ遅く'));
  expect(button('取込A 20:01 夜')).toBeVisible();
  expect(button('取込A 20:21 夜')).toBeVisible();
  fireEvent.click(button('夜の始まりを1つ遅く'));
  expect(button('20時')).toBeVisible();
  expect(button('取込A 20:05')).toBeVisible();
  expect(button('21時 夜')).toBeVisible();
  fireEvent.click(button('保存'));
  await waitFor(() => expect(mutateAsync).toHaveBeenCalledExactlyOnceWith({
    id: row.id, schedule: { night: { startHour: 21, endHour: 8, intervalMinutes: 20, startMinute: 1 } }
  }));
  await screen.findByText('保存しました');

  fireEvent.click(button('1日1回'));
  expect(screen.queryByRole('group', { name: '夜' })).not.toBeInTheDocument();
});
