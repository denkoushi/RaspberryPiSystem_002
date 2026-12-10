import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { buildContentLibrary } from './hubModel';
import { SignageSwitchForm } from './SignageSwitchForm';

vi.mock('./SignageSwitchThumbnail', () => ({
  SignageSwitchClientThumbnail: () => <span />,
  SignageSwitchThumbnail: ({ name }: { name: string }) => <span role="img" aria-label={name} />,
}));

const current = { id: 'old', name: '持出一覧', contentType: 'TOOLS', pdfId: null, layoutConfig: null, enabled: true } as const;
const schedules = [current];
const clients = [
  { id: 'c1', name: 'マコ部屋', rotation: { scheduleIds: ['old'], currentIndex: 0, secondsUntilSwitch: null, isFallback: false } },
  { id: 'c2', name: 'サイネージ2' },
];
const items = buildContentLibrary({ schedules, pdfs: [], webCaptures: [], csvDashboards: [], visualizationDashboards: [] });
const next = '配膳 部品棚 9枠';

function setup(onReplace = vi.fn().mockResolvedValue(undefined)) {
  render(<SignageSwitchForm items={items} schedules={schedules} clients={clients} onReplace={onReplace} />);
  return { onReplace, go: screen.getByRole('button', { name: '切り替える' }) };
}

describe('SignageSwitchForm', () => {
  it('shows the current assignment and confirms a dated, timed switch to multiple devices', async () => {
    const { onReplace, go } = setup();
    expect(go).toBeDisabled();
    expect(within(screen.getByRole('region', { name: '期間・表示間隔' })).getAllByRole('button', { name: /^\d+秒$/ })
      .map((button) => button.textContent)).toEqual(['30秒', '60秒', '120秒']);
    expect(screen.getByRole('checkbox', { name: 'キオスク進捗一覧' })).toBeDisabled();
    const currentCard = screen.getByRole('checkbox', { name: '持出一覧' }).closest('label')!;
    expect(within(currentCard).getByText(/マコ部屋/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('checkbox', { name: next }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'サイネージ2' }));
    fireEvent.click(screen.getByRole('button', { name: '時間を決める' }));
    fireEvent.click(screen.getByRole('button', { name: '月曜' }));
    fireEvent.change(screen.getByLabelText('始まりの時刻'), { target: { value: '10:30' } });
    fireEvent.change(screen.getByLabelText('始まりの日'), { target: { value: '2026-12-10' } });
    fireEvent.change(screen.getByLabelText('終わりの日'), { target: { value: '2026-12-12' } });
    fireEvent.click(screen.getByRole('button', { name: '60秒' }));
    fireEvent.click(go);
    const confirm = screen.getByRole('dialog', { name: '切り替えますか' });
    expect(within(confirm).getByRole('img', { name: '持出一覧' })).toBeInTheDocument();
    expect(within(confirm).getAllByRole('img', { name: next })).toHaveLength(2);
    expect(onReplace).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: '切り替える' }));
    expect(await screen.findByText('切り替えました')).toBeInTheDocument();
    expect(onReplace).toHaveBeenCalledExactlyOnceWith({
      contents: [{ type: 'builtin', kind: 'mobile_placement_parts_shelf_grid' }],
      clientDeviceIds: ['c1', 'c2'],
      startsOn: '2026-12-10', endsOn: '2026-12-12', displaySeconds: 60,
      when: { always: false, dayOfWeek: [2, 3, 4, 5], startTime: '10:30', endTime: '17:00' },
    });
    expect(go).toBeDisabled();
  });

  it('blocks reversed dates and lets the user cancel without sending changes', () => {
    const { onReplace, go } = setup();
    fireEvent.click(screen.getByRole('checkbox', { name: next }));
    fireEvent.change(screen.getByLabelText('始まりの日'), { target: { value: '2027-01-03' } });
    fireEvent.change(screen.getByLabelText('終わりの日'), { target: { value: '2027-01-01' } });
    expect(go).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('終わりの日は、始まりの日以降にしてください');
    fireEvent.change(screen.getByLabelText('始まりの日'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('終わりの日'), { target: { value: '' } });
    fireEvent.click(go);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'やめる' }));
    expect(onReplace).not.toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: next })).toBeChecked();
  });

  it('keeps the comparison open and preserves the selection on a write failure', async () => {
    const { go } = setup(vi.fn().mockRejectedValue(new Error('予定を保存できませんでした')));
    fireEvent.click(screen.getByRole('checkbox', { name: next }));
    fireEvent.click(go);
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('button', { name: '切り替える' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('予定を保存できませんでした');
    expect(screen.getByRole('checkbox', { name: next })).toBeChecked();
  });
});
