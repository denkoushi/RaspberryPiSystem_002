import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { WeeklySummarySendCard } from './WeeklySummarySendCard';

import type { WeeklySummaryDelivery, WeeklySummarySettings } from '../../../api/domains/weekly-summary';

const mocks = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), send: vi.fn(), history: vi.fn(), retry: vi.fn() }));
vi.mock('../../../api/domains/weekly-summary', () => ({
  getWeeklySummarySettings: mocks.get, saveWeeklySummarySettings: mocks.save, sendWeeklySummaryTest: mocks.send,
  getWeeklySummaryDeliveries: mocks.history, retryWeeklySummaryDelivery: mocks.retry,
}));

const settings: WeeklySummarySettings = {
  enabled: true, weekday: 1, time: '7:00', recipients: [{ localPart: 'worker', kind: 'to' }],
};
const domain = 'example.com';
const failed: WeeklySummaryDelivery = {
  periodStart: '2026-11-23', periodEnd: '2026-11-29', status: 'failed', canRetry: true,
  reason: '前日に取り込みが成功した CSV がありません', attemptedAt: '2026-11-29T23:00:00Z',
  attachmentBytes: null, attemptCount: 3,
};

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><WeeklySummarySendCard summaryKind="default" /></QueryClientProvider>);
  await screen.findByRole('switch', { name: '自動送信' });
  return client;
}

const saveButton = () => screen.getByRole('button', { name: '保存', exact: true });

describe('週次サマリーの送信カード', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.setSystemTime(new Date('2026-12-06T21:59:00Z'));
    mocks.get.mockResolvedValue({ settings, domain });
    mocks.history.mockResolvedValue([]);
    mocks.save.mockImplementation(async (_kind, submitted: WeeklySummarySettings) => ({ settings: submitted, domain }));
  });

  it('編集を保存済みの値に戻すと、その後の再取得を表示する', async () => {
    const client = await open();
    const time = screen.getByRole('combobox', { name: '時刻' });
    fireEvent.change(time, { target: { value: '12:30' } });
    expect(saveButton()).toBeEnabled();
    fireEvent.change(time, { target: { value: settings.time } });
    expect(saveButton()).toBeDisabled();

    mocks.get.mockResolvedValue({ settings: { ...settings, time: '8:30' }, domain });
    await client.invalidateQueries({ queryKey: ['weekly-summary', 'settings'] });
    await waitFor(() => expect(time).toHaveValue('8:30'));
    expect(saveButton()).toBeDisabled();
  });

  it.each(['worker.', 'work..er@example.com'])('ドットの並びが不正な宛先 %s を拒否する', async (value) => {
    await open();
    const input = screen.getByRole('textbox', { name: '追加する宛先' });
    fireEvent.change(input, { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '追加' }));
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(saveButton()).toBeDisabled();
  });

  afterEach(() => vi.useRealTimers());

  it('JSTで次回と直前7日を表示し、曜日・時刻の変更だけを保存できる', async () => {
    await open();
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText('11/30(月)〜12/6(日) 分', { exact: false })).toBeInTheDocument();
    const time = screen.getByRole('combobox', { name: '時刻' });
    const options = within(time).getAllByRole('option');
    expect(options).toHaveLength(16);
    expect(options[0]).toHaveTextContent('5:00');
    expect(options[15]).toHaveTextContent('12:30');
    fireEvent.click(screen.getByRole('button', { name: '水' }));
    fireEvent.change(time, { target: { value: '12:30' } });
    expect(screen.getByText('12/2(水)〜12/8(火) 分', { exact: false })).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.save).toHaveBeenCalledExactlyOnceWith('default', { ...settings, weekday: 3, time: '12:30' }));
    expect(await screen.findByRole('button', { name: '保存しました' })).toBeDisabled();
  });

  it('宛先を検証し、Ccの追加と切替、オンで宛先0件の場合の保存抑止ができる', async () => {
    await open();
    const input = screen.getByRole('textbox', { name: '追加する宛先' });
    const add = screen.getByRole('button', { name: '追加' });
    fireEvent.change(input, { target: { value: '全角' } });
    fireEvent.click(add);
    expect(screen.getByText('@より前の部分を半角で入れてください')).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'WORKER@EXAMPLE.COM' } });
    fireEvent.click(add);
    expect(screen.getByText('もう入っています')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: '宛先か Cc か' }), { target: { value: 'cc' } });
    fireEvent.change(input, { target: { value: 'Quality+Team@EXAMPLE.COM' } });
    fireEvent.click(add);
    expect(screen.getByText('宛先 1件 ・ Cc 1件')).toBeInTheDocument();

    const worker = screen.getByRole('group', { name: 'worker の送り方' });
    fireEvent.click(within(worker).getByRole('button', { name: 'Cc' }));
    expect(screen.getByText('自動送信には宛先が1件以上要ります')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: 'worker@example.com を外す' }));
    fireEvent.click(screen.getByRole('switch', { name: '自動送信' }));
    expect(screen.getByText('停止中')).toBeInTheDocument();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.save).toHaveBeenCalledExactlyOnceWith('default', { ...settings, enabled: false,
      recipients: [{ localPart: 'quality+team', kind: 'cc' }],
    }));
  });

  it('2枚のカードで設定と履歴を共有せず、要領書の送らずと冊数を表示する', async () => {
    const manualSettings = { ...settings, enabled: false, time: '8:00', recipients: [] };
    mocks.get.mockImplementation(async (kind) => ({ settings: kind === 'default' ? settings : manualSettings, domain }));
    mocks.history.mockImplementation(async (kind) => kind === 'default' ? [] : [
      { ...failed, status: 'skipped', canRetry: false, reason: '配信する要領書なし' },
      { ...failed, periodEnd: '2026-12-06', status: 'sent', canRetry: false, reason: null, documentCount: 2 },
    ]);
    const client = new QueryClient();
    render(<QueryClientProvider client={client}>
      <section aria-label="検査点検記録"><WeeklySummarySendCard summaryKind="default" /></section>
      <section aria-label="要領書"><WeeklySummarySendCard summaryKind="procedure-manuals" /></section>
    </QueryClientProvider>);
    const inspections = within(screen.getByRole('region', { name: '検査点検記録' }));
    const manuals = within(screen.getByRole('region', { name: '要領書' }));
    expect(await inspections.findByRole('combobox', { name: '時刻' })).toHaveValue('7:00');
    const time = await manuals.findByRole('combobox', { name: '時刻' });
    expect(time).toHaveValue('8:00');
    expect(await manuals.findByText('送らず')).toBeInTheDocument();
    expect(manuals.getByText('配信する要領書なし')).toBeInTheDocument();
    expect(manuals.getByText(/^2件 ・ /)).toBeInTheDocument();
    expect(inspections.queryByText('送らず')).not.toBeInTheDocument();

    fireEvent.change(time, { target: { value: '9:00' } });
    fireEvent.click(manuals.getByRole('button', { name: '保存' }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalledExactlyOnceWith('procedure-manuals', { ...manualSettings, time: '9:00' }));
    expect(inspections.getByRole('combobox', { name: '時刻' })).toHaveValue('7:00');
  });

  it('試し送信の結果を表示し、履歴の送り直しは待ち状態に更新する', async () => {
    mocks.get.mockResolvedValue({ settings: { ...settings, recipients: [...settings.recipients, { localPart: 'quality', kind: 'cc' }] }, domain });
    mocks.history.mockResolvedValue([failed]);
    mocks.send.mockResolvedValue({ recipient: 'quality@example.com', sentAt: '2026-12-07T03:04:00Z' });
    mocks.retry.mockImplementation(async () => {
      mocks.history.mockResolvedValue([{ ...failed, status: 'waiting', canRetry: false, reason: '次の1分以内に送ります' }]);
    });
    await open();
    fireEvent.change(screen.getByRole('combobox', { name: '試し送信の宛先' }), { target: { value: 'quality' } });
    fireEvent.click(screen.getByRole('button', { name: '先週分を送る' }));
    expect(await screen.findByText('quality@example.com に送りました 12:04')).toBeInTheDocument();
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith('default', 'quality');
    expect(mocks.save).not.toHaveBeenCalled();
    expect(screen.getByText(failed.reason!)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '送り直す' }));
    expect(await screen.findByText('送り直し待ち')).toBeInTheDocument();
    expect(mocks.retry).toHaveBeenCalledExactlyOnceWith('default', failed.periodEnd);
    expect(screen.queryByRole('button', { name: '送り直す' })).not.toBeInTheDocument();
  });
});
