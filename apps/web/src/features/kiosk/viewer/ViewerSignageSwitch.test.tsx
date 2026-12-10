import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import ViewerMoreMenu from './ViewerMoreMenu';
import ViewerSignageSwitch from './ViewerSignageSwitch';

const api = vi.hoisted(() => ({ post: vi.fn(), get: vi.fn() }));
vi.mock('../../../api/http', () => ({ api }));
const kiosk = '/signage/switcher/kiosk';

function enterPin() {
  for (const digit of ['1', '2', '3', '4']) fireEvent.click(screen.getByRole('button', { name: digit }));
}

describe('tablet signage switch', () => {
  it('has a signage tile in the other screens menu', () => {
    const onSelect = vi.fn();
    render(<ViewerMoreMenu onClose={vi.fn()} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'サイネージ' }));
    expect(onSelect).toHaveBeenCalledWith('signage');
  });

  it('opens after PIN verification and uses the verified token for list and switch', async () => {
    api.post.mockReset().mockResolvedValueOnce({ data: { success: false } })
      .mockResolvedValueOnce({ data: { success: true, token: 'verified' } }).mockResolvedValue({ data: { success: true } });
    api.get.mockReset().mockResolvedValue({ data: {
      clients: [{ id: 'c1', name: 'マコ部屋' }],
      schedules: [], webCaptures: [], pdfs: [], csvDashboards: [], visualizationDashboards: [],
    } });
    const onBack = vi.fn();
    render(<ViewerSignageSwitch onBack={onBack} />);
    enterPin();
    expect(await screen.findByRole('alert')).toHaveTextContent('パスワードが違います');
    expect(api.get).not.toHaveBeenCalled();
    enterPin();
    const content = await screen.findByRole('checkbox', { name: '持出一覧' });
    expect(api.post).toHaveBeenCalledWith(`${kiosk}/verify`, { password: '1234' });
    const headers = { 'x-signage-switch-token': 'verified' };
    expect(api.get).toHaveBeenCalledWith(`${kiosk}/options`, { headers });
    fireEvent.click(content);
    fireEvent.click(screen.getByRole('button', { name: '切り替える' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '切り替える' }));
    expect(await screen.findByText('切り替えました')).toBeInTheDocument();
    expect(api.post).toHaveBeenLastCalledWith(`${kiosk}/replace`, expect.objectContaining({
      clientDeviceIds: ['c1'], contents: [{ type: 'builtin', kind: 'loans' }], displaySeconds: 30,
    }), { headers });
    fireEvent.click(screen.getByRole('button', { name: '‹ 戻る' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
