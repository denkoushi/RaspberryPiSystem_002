import type { WeeklySummaryDelivery } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/errors.js';
import { recoverWeeklySummaryDeliveries, runWeeklySummary } from '../weekly-summary-delivery.js';
import { WEEKLY_SUMMARY_ATTACHMENT_LIMIT } from '../weekly-summary-mail.js';
import { makePageData, NORMAL } from './page-fixture.js';

const mocks = vi.hoisted(() => ({
  env: {
    LOG_LEVEL: 'silent',
    WEEKLY_SUMMARY_ENABLED: 'true',
    WEEKLY_SUMMARY_RECIPIENTS: '',
    ASSEMBLY_PROCEDURE_MAIL_DOMAIN: 'example.com',
  },
  findUnique: vi.fn(), findMany: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  ingests: vi.fn(), load: vi.fn(), render: vi.fn(), send: vi.fn(), notice: vi.fn(),
}));
vi.mock('../../../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../../../lib/prisma.js', () => ({
  prisma: {
    weeklySummaryDelivery: {
      findUnique: mocks.findUnique, findMany: mocks.findMany, createMany: mocks.createMany,
      update: mocks.update, updateMany: mocks.updateMany,
    },
    csvDashboardIngestRun: { findMany: mocks.ingests },
  },
}));
vi.mock('../../../kiosk-inquiry/system-notice.service.js', () => ({ deliverSystemNotice: mocks.notice }));
vi.mock('../../../signage/loan-grid/playwright/playwright-browser-pool.js', () => ({ getSharedChromium: vi.fn() }));
vi.mock('../../../assembly/procedure-manual-gmail-send.js', () => ({ procedureManualGmailSender: { send: mocks.send } }));
vi.mock('../weekly-summary-report.service.js', () => ({ loadWeeklySummaryPageData: mocks.load }));
vi.mock('../weekly-summary-pdf.js', async (load) => ({
  ...await load<typeof import('../weekly-summary-pdf.js')>(),
  renderWeeklySummaryPdf: mocks.render,
}));

const monday = new Date('2026-12-06T22:00:00Z');
const periodEnd = new Date('2026-12-06T00:00:00Z');
const signal = new AbortController().signal;
const pdf = Buffer.from('%PDF-1.4\n<< /Type /Page >>');
const beforeSend = async (_mail: unknown, callback: () => Promise<void>) => { await callback(); };

describe('週次サマリーの定期送信', () => {
  let row: WeeklySummaryDelivery | null;

  beforeEach(() => {
    vi.resetAllMocks();
    vi.setSystemTime(monday);
    row = null;
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'true';
    mocks.env.WEEKLY_SUMMARY_RECIPIENTS = 'one@EXAMPLE.COM, two@example.com';
    mocks.findUnique.mockImplementation(async () => row && { ...row });
    mocks.createMany.mockImplementation(async ({ data }) => {
      if (row) return { count: 0 };
      row = { ...data, gmailMessageId: null, createdAt: new Date(), updatedAt: new Date() };
      return { count: 1 };
    });
    mocks.updateMany.mockImplementation(async ({ where, data }) => {
      if (!row || where.status !== row.status || where.attemptCount !== row.attemptCount
        || (where.updatedAt && +where.updatedAt !== +row.updatedAt)) return { count: 0 };
      const attemptCount = typeof data.attemptCount === 'object'
        ? row.attemptCount + data.attemptCount.increment : data.attemptCount ?? row.attemptCount;
      row = { ...row, ...data, attemptCount, updatedAt: new Date() };
      return { count: 1 };
    });
    mocks.update.mockImplementation(async ({ data }) => {
      expect(row?.status).toBe('SENDING');
      row = { ...row!, ...data, updatedAt: new Date() };
      return row;
    });
    mocks.findMany.mockImplementation(async ({ where }) => {
      if (!row) return [];
      return where.OR.some((branch: {
        status: string; attemptCount?: { lt: number }; lastError?: null; updatedAt: { lte: Date };
      }) => branch.status === row!.status && row!.updatedAt <= branch.updatedAt.lte
        && (!branch.attemptCount || row!.attemptCount < branch.attemptCount.lt)
        && (branch.lastError === undefined || row!.lastError === branch.lastError)) ? [{ ...row }] : [];
    });
    mocks.ingests.mockImplementation(async ({ where }) =>
      where.csvDashboardId.in.map((csvDashboardId: string) => ({ csvDashboardId })));
    mocks.load.mockResolvedValue(makePageData(NORMAL));
    mocks.render.mockResolvedValue(pdf);
    mocks.send.mockImplementation(async (mail, callback) => {
      expect(row?.status).toBe('SENDING');
      await beforeSend(mail, callback);
      return { id: 'gmail-id' };
    });
  });

  afterEach(() => vi.useRealTimers());

  it('無効時は新規送信も再送・残留確認も実行しない', async () => {
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'false';
    await runWeeklySummary(signal);
    await recoverWeeklySummaryDeliveries(signal);
    for (const dependency of [mocks.findUnique, mocks.findMany, mocks.ingests, mocks.render, mocks.send, mocks.notice]) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });

  it('同じ期間を同時または再度実行しても1通だけ送り、添付の監査情報を保存する', async () => {
    await Promise.all([runWeeklySummary(signal), runWeeklySummary(signal)]);
    await runWeeklySummary(signal);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.load).toHaveBeenCalledWith('2026-12-07');
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      to: ['one@example.com', 'two@example.com'],
      attachments: [expect.objectContaining({ contentType: 'application/pdf' }), expect.objectContaining({ contentType: 'application/json' })],
    }), expect.any(Function));
    expect(row).toMatchObject({
      periodEnd, status: 'SENT', attemptCount: 1, gmailMessageId: 'gmail-id',
      recipients: ['one@example.com', 'two@example.com'], pageCount: 1, pdfByteSize: pdf.length,
      jsonByteSize: expect.any(Number), pdfSha256: expect.stringMatching(/^[a-f0-9]{64}$/), jsonSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it('取り込み完了を前日のJST 0時以上、当日0時未満で確認し、1件欠けたら止める', async () => {
    mocks.ingests.mockImplementationOnce(async ({ where }) => where.csvDashboardId.in.slice(0, 2)
      .map((csvDashboardId: string) => ({ csvDashboardId })));
    await runWeeklySummary(signal);
    expect(mocks.ingests).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        csvDashboardId: { in: [
          '7d193f27-52f2-4c5f-be96-071a7208ac4a',
          'c4e8a1b2-3d6f-7890-abcd-ef1234567891',
          'a1b2c3d4-e5f6-7890-abcd-ef1234567890',
        ] },
        status: 'COMPLETED',
        completedAt: { gte: new Date('2026-12-05T15:00:00Z'), lt: new Date('2026-12-06T15:00:00Z') },
      },
    }));
    expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('計測機器') }));
    expect(mocks.render).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it.each(['one@example.com, other@outside.example', 'one@sub.example.com', 'one@example.com,', 'foo@example.com@else.test'])(
    '不正な宛先を1件でも含むと止める（%s）', async (recipients) => {
      mocks.env.WEEKLY_SUMMARY_RECIPIENTS = recipients;
      await runWeeklySummary(signal);
      expect(mocks.ingests).not.toHaveBeenCalled();
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('許可ドメイン') }));
    },
  );

  it('PDF単体が上限以下でも、JSONとの合計が14MBを超えると止める', async () => {
    mocks.render.mockResolvedValueOnce(Buffer.alloc(WEEKLY_SUMMARY_ATTACHMENT_LIMIT));
    await runWeeklySummary(signal);
    expect(mocks.createMany).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('14 MB') }));
  });

  it('描画に失敗すると詳細を通知に含めず止める', async () => {
    mocks.render.mockRejectedValueOnce(new Error('private-path'));
    await runWeeklySummary(signal);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ body: '週次サマリーの PDF と JSON を作成できませんでした。' }));
  });

  it('残留した送信中は人に確認を依頼し、自動で再送しない', async () => {
    const insert = mocks.createMany.getMockImplementation()!;
    mocks.createMany.mockImplementationOnce(async (args) => {
      await insert(args);
      throw new Error('Lost connection after committing');
    });
    await expect(runWeeklySummary(signal)).rejects.toThrow('Lost connection');
    vi.setSystemTime(new Date(+monday + 120_000));
    await runWeeklySummary(signal);
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      once: true, body: expect.stringContaining('送信済みメールを確認'),
    }));
    expect(row).toMatchObject({ status: 'SENDING', attemptCount: 1 });
  });

  it('送信の開始後に結果が不明なら通知し、時間が経っても再送しない', async () => {
    mocks.send.mockImplementationOnce(async (mail, callback) => {
      await beforeSend(mail, callback);
      throw new Error('private-data');
    });
    await runWeeklySummary(signal);
    await recoverWeeklySummaryDeliveries(signal, new Date(+monday + 60 * 60_000));
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(row).toMatchObject({ status: 'SENDING', lastError: expect.stringContaining('送信済みメールを確認') });
    expect(mocks.notice).toHaveBeenCalledOnce();
  });

  it('送信開始前の失敗と明示的な拒否は、30分間隔で最大2回再送する', async () => {
    mocks.send.mockRejectedValueOnce(new Error('preflight-secret'));
    mocks.send.mockImplementation(async (mail, callback) => {
      await beforeSend(mail, callback);
      throw new ApiError(502, 'Gmail が送信を拒否しました', undefined, 'GMAIL_SEND_REJECTED');
    });
    await runWeeklySummary(signal);
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 1, lastError: 'Gmail で送信できませんでした。' });
    vi.setSystemTime(new Date(+monday + 30 * 60_000 - 1));
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.send).toHaveBeenCalledOnce();

    for (const minutes of [30, 60, 90]) {
      vi.setSystemTime(new Date(+monday + minutes * 60_000));
      await Promise.all([recoverWeeklySummaryDeliveries(signal), recoverWeeklySummaryDeliveries(signal)]);
    }
    expect(mocks.send).toHaveBeenCalledTimes(3);
    expect(mocks.notice).toHaveBeenCalledTimes(3);
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 3, periodEnd });
  });

  it('再起動後に再送しても元の期間を使い、成功すれば次の再送を行わない', async () => {
    mocks.send.mockRejectedValueOnce(new Error('preflight failure'));
    await runWeeklySummary(signal);
    vi.setSystemTime(new Date('2026-12-07T15:01:00Z'));
    await recoverWeeklySummaryDeliveries(signal);
    vi.setSystemTime(new Date('2026-12-07T16:01:00Z'));
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.load.mock.calls).toEqual([['2026-12-07'], ['2026-12-07']]);
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(row).toMatchObject({ status: 'SENT', attemptCount: 2, periodEnd });
  });
});
