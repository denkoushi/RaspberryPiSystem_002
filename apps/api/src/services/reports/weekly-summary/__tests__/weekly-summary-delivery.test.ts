import type { WeeklySummaryDelivery } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../../lib/errors.js';
import { recoverWeeklySummaryDeliveries, requestWeeklySummaryRetry, runWeeklySummary } from '../weekly-summary-delivery.js';
import { WEEKLY_SUMMARY_ATTACHMENT_LIMIT } from '../weekly-summary-mail.js';
import { makePageData, NORMAL } from './page-fixture.js';

const mocks = vi.hoisted(() => ({
  env: {
    LOG_LEVEL: 'silent',
    WEEKLY_SUMMARY_ENABLED: 'true',
    WEEKLY_SUMMARY_CRON: '0 7 * * 1',
    WEEKLY_SUMMARY_RECIPIENTS: '',
    ASSEMBLY_PROCEDURE_MAIL_DOMAIN: 'example.com',
  },
  findUnique: vi.fn(), findMany: vi.fn(), createMany: vi.fn(), update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(),
  findSettings: vi.fn(), enabledRoots: vi.fn(), buildZip: vi.fn(),
  ingests: vi.fn(), load: vi.fn(), render: vi.fn(), send: vi.fn(), notice: vi.fn(),
}));
vi.mock('../../../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../../../lib/prisma.js', () => ({
  prisma: {
    weeklySummarySendSettings: { findUnique: mocks.findSettings },
    weeklySummaryDelivery: {
      findUnique: mocks.findUnique, findMany: mocks.findMany, createMany: mocks.createMany,
      update: mocks.update, updateMany: mocks.updateMany, deleteMany: mocks.deleteMany,
    },
    assemblyProcedureDocumentMailDelivery: { findMany: mocks.enabledRoots },
    csvDashboardIngestRun: { findMany: mocks.ingests },
  },
}));
vi.mock('../../../assembly/procedure-manual-weekly-zip.service.js', () => ({
  ProcedureManualWeeklyZipService: class { build = mocks.buildZip; },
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
const manualKind = 'procedure-manuals';
const manual = { name: '段取交換', revisionNumber: 5, documentId: 'doc', revisionRootId: 'root', kind: '改訂' };
const part = { filename: 'part.zip', buffer: Buffer.from('zip'), documents: [manual] };
const manualSettings = { enabled: true, weekday: 1, time: '7:00', recipients: [{ localPart: 'assembly', kind: 'to' }] };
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
    mocks.env.WEEKLY_SUMMARY_CRON = '0 7 * * 1';
    mocks.env.WEEKLY_SUMMARY_RECIPIENTS = 'one@EXAMPLE.COM, two@example.com';
    mocks.findSettings.mockResolvedValue(null);
    mocks.findUnique.mockImplementation(async () => row && { ...row });
    mocks.createMany.mockImplementation(async ({ data }) => {
      if (row) return { count: 0 };
      row = { pdfSha256: null, jsonSha256: null, pageCount: null, pdfByteSize: null, jsonByteSize: null, documentCount: null, zipByteSize: null, ...data, gmailMessageId: null, createdAt: new Date(), updatedAt: new Date() };
      return { count: 1 };
    });
    mocks.updateMany.mockImplementation(async ({ where, data }) => {
      if (!row || where.status !== row.status || where.attemptCount !== row.attemptCount
        || (where.updatedAt && +where.updatedAt !== +row.updatedAt)
        || ('manualRetryRequestedAt' in where && where.manualRetryRequestedAt !== row.manualRetryRequestedAt)) return { count: 0 };
      const attemptCount = typeof data.attemptCount === 'object'
        ? row.attemptCount + data.attemptCount.increment : data.attemptCount ?? row.attemptCount;
      row = { ...row, ...data, attemptCount, updatedAt: data.updatedAt ?? new Date() };
      return { count: 1 };
    });
    mocks.update.mockImplementation(async ({ data }) => {
      expect(row?.status).toBe('SENDING');
      row = { ...row!, ...data, updatedAt: new Date() };
      return row;
    });
    mocks.deleteMany.mockImplementation(async ({ where }) => {
      if (row?.status !== where.status || row?.attemptCount !== where.attemptCount) return { count: 0 };
      row = null;
      return { count: 1 };
    });
    mocks.findMany.mockImplementation(async ({ where }) => {
      if (!row) return [];
      return where.OR.some((branch: {
        status: string; attemptCount?: { lt: number }; lastError?: null | { notIn: string[] }; updatedAt?: { lte: Date }; periodEnd?: { gte: Date };
        manualRetryRequestedAt?: { not: null };
      }) => branch.status === row!.status && (!branch.updatedAt || row!.updatedAt <= branch.updatedAt.lte)
        && (!branch.manualRetryRequestedAt || row!.manualRetryRequestedAt !== null)
        && (!branch.attemptCount || row!.attemptCount < branch.attemptCount.lt)
        && (!branch.periodEnd || row!.periodEnd >= branch.periodEnd.gte)
        && (branch.lastError === undefined || (branch.lastError === null
          ? row!.lastError === null : !branch.lastError.notIn.includes(row!.lastError ?? '')))) ? [{ ...row }] : [];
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

  it('無効時は定期送信や自動再送を実行しない', async () => {
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'false';
    await runWeeklySummary(signal);
    await recoverWeeklySummaryDeliveries(signal);
    for (const dependency of [mocks.findUnique, mocks.ingests, mocks.render, mocks.send, mocks.notice]) {
      expect(dependency).not.toHaveBeenCalled();
    }
  });

  it('DB 設定を env より優先し、宛先と Cc を別々に渡す', async () => {
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'false';
    mocks.findSettings.mockResolvedValue({ enabled: true, weekday: 1, time: '7:00', scheduleEffectiveFrom: new Date(+monday - 1), recipients: [
      { localPart: 'worker', kind: 'to' }, { localPart: 'supervisor', kind: 'cc' },
    ] });
    await runWeeklySummary(signal);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: ['worker@example.com'], cc: ['supervisor@example.com'],
    }), expect.any(Function));
    expect(row).toMatchObject({ recipients: ['worker@example.com', 'supervisor@example.com'] });
  });

  it('有効時刻より前の予定は回復処理で遡って送信しない', async () => {
    const afterSchedule = new Date(+monday + 60_000);
    mocks.findSettings.mockResolvedValue({ enabled: true, weekday: 1, time: '7:00', scheduleEffectiveFrom: afterSchedule,
      recipients: [{ localPart: 'worker', kind: 'to' }],
    });
    await recoverWeeklySummaryDeliveries(signal, afterSchedule);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('予定時刻の後に宛先だけが更新されても回復処理で送信する', async () => {
    const afterSchedule = new Date(+monday + 60_000);
    mocks.findSettings.mockResolvedValue({
      enabled: true, weekday: 1, time: '7:00',
      scheduleEffectiveFrom: new Date(+monday - 60_000), updatedAt: afterSchedule,
      recipients: [{ localPart: 'worker', kind: 'to' }],
    });
    await recoverWeeklySummaryDeliveries(signal, afterSchedule);
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: ['worker@example.com'] }), expect.any(Function));
    expect(row).toMatchObject({ periodEnd, status: 'SENT' });
  });

  it('古い失敗週を自動送信オフでも手動で一度だけ送り直す', async () => {
    mocks.send.mockRejectedValueOnce(new Error('Gmail unavailable'));
    await runWeeklySummary(signal);
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'false';
    vi.setSystemTime(new Date('2026-12-16T00:00:00Z'));
    const requests = await Promise.allSettled([requestWeeklySummaryRetry(periodEnd), requestWeeklySummaryRetry(periodEnd)]);
    expect(requests.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(row).toMatchObject({ status: 'FAILED', manualRetryRequestedAt: new Date(), attemptCount: 1 });

    await Promise.all([recoverWeeklySummaryDeliveries(signal), recoverWeeklySummaryDeliveries(signal)]);
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.load.mock.calls).toEqual([['2026-12-07'], ['2026-12-07']]);
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(row).toMatchObject({ status: 'SENT', manualRetryRequestedAt: null, attemptCount: 2 });
  });

  it('同じ期間を同時または再度実行しても1通だけ送り、添付の監査情報を保存する', async () => {
    await Promise.all([runWeeklySummary(signal), runWeeklySummary(signal)]);
    await runWeeklySummary(signal);
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.load).toHaveBeenCalledWith('2026-12-07');
    expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
      to: ['one@example.com', 'two@example.com'],
      subject: '週次サマリー_検査点検記録_2026-12-06',
      attachments: [expect.objectContaining({ contentType: 'application/pdf' }), expect.objectContaining({ contentType: 'application/json' })],
    }), expect.any(Function));
    expect(row).toMatchObject({
      periodEnd, status: 'SENT', attemptCount: 1, gmailMessageId: 'gmail-id',
      recipients: ['one@example.com', 'two@example.com'], pageCount: 1, pdfByteSize: pdf.length,
      jsonByteSize: expect.any(Number), pdfSha256: expect.stringMatching(/^[a-f0-9]{64}$/), jsonSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(mocks.notice).not.toHaveBeenCalled();
  });

  it('要領書はJSTで選び、CSVを確認せず、ZIPごとに送信して冊数を記録する', async () => {
    mocks.findSettings.mockResolvedValue(manualSettings);
    mocks.enabledRoots.mockResolvedValue([{ revisionRootId: 'root' }]);
    mocks.buildZip.mockResolvedValue({
      zips: [part, { ...part, filename: 'part2.zip' }],
      skipped: [{ ...manual, name: '破損した冊', reason: '画像がありません' }],
    });

    await runWeeklySummary(signal, monday, undefined, manualKind);

    expect(mocks.ingests).not.toHaveBeenCalled();
    expect(mocks.enabledRoots).toHaveBeenCalledExactlyOnceWith({
      where: { enabled: true }, select: { revisionRootId: true },
    });
    expect(mocks.buildZip).toHaveBeenCalledExactlyOnceWith({
      period: { start: new Date('2026-11-29T15:00:00Z'), end: new Date('2026-12-06T15:00:00Z') },
      enabledRevisionRootIds: new Set(['root']), asOf: '2026-12-06',
    }, signal);
    expect(mocks.findUnique).toHaveBeenCalledWith({ where: { kind_periodEnd: { kind: manualKind, periodEnd } } });
    expect(mocks.send.mock.calls.map(([mail]) => mail)).toEqual(['part.zip', 'part2.zip'].map((filename, index) => ({
      to: ['assembly@example.com'],
      subject: `週次サマリー_要領書_2026-12-06 (${index + 1}/2)`,
      text: '先週分の要領書(1件)を添付しました。\n・段取交換 第5版',
      attachments: [{ filename, content: part.buffer, contentType: 'application/zip' }],
    })));
    expect(row).toMatchObject({ kind: manualKind, status: 'SENT', documentCount: 2, zipByteSize: 6 });
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      body: expect.stringContaining('破損した冊：画像がありません'),
    }));
  });

  it.each([false, true])('ZIPが0個なら対象の有無で送らず・失敗を区別する（対象あり=%s）', async (hasManual) => {
    mocks.findSettings.mockResolvedValue(manualSettings);
    mocks.enabledRoots.mockResolvedValue([]);
    mocks.buildZip.mockResolvedValue({
      zips: [], skipped: hasManual ? [{ ...manual, reason: '画像がありません' }] : [],
    });

    await runWeeklySummary(signal, monday, undefined, manualKind);
    await runWeeklySummary(signal, monday, undefined, manualKind);

    expect(row).toMatchObject({ kind: manualKind, status: hasManual ? 'FAILED' : 'SKIPPED', attemptCount: 1 });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledTimes(hasManual ? 2 : 0);
  });

  it('分割の途中で送信が拒否された場合は同じ週の全通を送り直す', async () => {
    mocks.findSettings.mockResolvedValue(manualSettings);
    mocks.enabledRoots.mockResolvedValue([{ revisionRootId: 'root' }]);
    mocks.buildZip.mockResolvedValue({ zips: [part, part], skipped: [] });
    mocks.send.mockResolvedValueOnce({ id: 'first' }).mockImplementationOnce(async (mail, callback) => {
      await beforeSend(mail, callback);
      throw new ApiError(502, 'rejected', undefined, 'GMAIL_SEND_REJECTED');
    });

    await runWeeklySummary(signal, monday, undefined, manualKind);
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 1 });
    vi.setSystemTime(new Date(+monday + 30 * 60_000));
    await recoverWeeklySummaryDeliveries(signal, new Date(), undefined, manualKind);
    expect(row).toMatchObject({ status: 'SENT', attemptCount: 2 });
    expect(mocks.send.mock.calls.map(([mail]) => mail.subject.slice(-5))).toEqual(['(1/2)', '(2/2)', '(1/2)', '(2/2)']);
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
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 1 });

    const delayed = new Date(+monday + 30 * 60_000);
    vi.setSystemTime(delayed);
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.ingests.mock.lastCall?.[0].where.completedAt.lte).toEqual(delayed);
    expect(row).toMatchObject({ status: 'SENT', attemptCount: 2 });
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
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 1 });
    vi.setSystemTime(new Date(+monday + 30 * 60_000));
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.render).toHaveBeenCalledOnce();
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('14 MB') }));
  });

  it('描画に失敗すると詳細を通知に含めず、失敗記録を30分後に再送する', async () => {
    mocks.render.mockRejectedValueOnce(new Error('private-path'));
    await runWeeklySummary(signal);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ body: '週次サマリーの PDF と JSON を作成できませんでした。' }));
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 1, pdfSha256: null, jsonSha256: null });
    vi.setSystemTime(new Date(+monday + 30 * 60_000 - 1));
    await recoverWeeklySummaryDeliveries(signal);
    expect(mocks.send).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(+monday + 30 * 60_000));
    await recoverWeeklySummaryDeliveries(signal);
    expect(row).toMatchObject({ status: 'SENT', attemptCount: 2, pdfSha256: expect.any(String) });
    const key = 'weekly-summary:2026-12-06:delivery';
    expect(mocks.notice).toHaveBeenCalledWith(expect.objectContaining({ key, body: expect.stringContaining('届きました') }));
    expect(mocks.notice).toHaveBeenLastCalledWith(expect.objectContaining({ key, state: 'recovered' }));
  });

  it('残留した送信中は人に確認を依頼し、自動で再送しない', async () => {
    const insert = mocks.createMany.getMockImplementation()!;
    mocks.createMany.mockImplementationOnce(async (args) => {
      await insert(args);
      throw new Error('Lost connection after committing');
    });
    await expect(runWeeklySummary(signal)).rejects.toThrow('Lost connection');
    await recoverWeeklySummaryDeliveries(signal, new Date(+monday + 10 * 60_000 - 1));
    expect(mocks.notice).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(+monday + 10 * 60_000));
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
    expect(mocks.notice).toHaveBeenLastCalledWith(expect.objectContaining({ body: expect.stringContaining('送り直しを打ち切りました') }));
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

  it('設定された予定時刻から24時間以内なら、日付が変わっても元の対象期間を拾う', async () => {
    mocks.env.WEEKLY_SUMMARY_CRON = '15 30 8 * * mon';
    const resumed = new Date('2026-12-07T16:01:00Z');
    await recoverWeeklySummaryDeliveries(signal, resumed);
    await recoverWeeklySummaryDeliveries(signal, resumed);
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith('2026-12-07');
    expect(row).toMatchObject({ periodEnd, status: 'SENT', attemptCount: 1 });
  });

  it('直近の予定時刻から24時間を過ぎたら拾わない', async () => {
    await recoverWeeklySummaryDeliveries(signal, new Date(+monday + 86_400_001));
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('期間の最終日から7日を過ぎた失敗は再送しない', async () => {
    mocks.send.mockRejectedValueOnce(new Error('Gmail unavailable'));
    await runWeeklySummary(signal);
    await recoverWeeklySummaryDeliveries(signal, new Date('2026-12-13T15:00:00Z'));
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(row).toMatchObject({ status: 'FAILED', attemptCount: 1 });
  });

  it.each([false, true])('アップロード前に停止したら試行を消費しない（再送=%s）', async (retry) => {
    if (retry) {
      mocks.render.mockRejectedValueOnce(new Error('PDF unavailable'));
      await runWeeklySummary(signal);
      vi.setSystemTime(new Date(+monday + 30 * 60_000));
    }
    const previous = row;
    const controller = new AbortController();
    mocks.send.mockImplementationOnce(async (mail, callback) => {
      controller.abort();
      await beforeSend(mail, callback);
    });

    await (retry ? recoverWeeklySummaryDeliveries(controller.signal) : runWeeklySummary(controller.signal));

    expect(row).toEqual(previous);
    expect(mocks.notice).toHaveBeenCalledTimes(retry ? 1 : 0);
  });

  it('描画が戻らなくても停止でき、記録も試行も残らない', async () => {
    const controller = new AbortController();
    mocks.render.mockImplementationOnce(() => {
      controller.abort();
      return new Promise(() => {});
    });
    await runWeeklySummary(controller.signal);
    expect(row).toBeNull();
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('回復処理は最初の記録で例外が出ても次の記録を処理する', async () => {
    const firstEnd = new Date('2026-11-29T00:00:00Z');
    mocks.findMany.mockResolvedValueOnce([firstEnd, periodEnd].map((date) => ({
      periodEnd: date, status: 'SENDING', attemptCount: 1,
    })));
    mocks.notice.mockRejectedValueOnce(new Error('Notice unavailable'));
    await recoverWeeklySummaryDeliveries(signal, new Date(+monday + 86_400_001));
    expect(mocks.notice).toHaveBeenCalledTimes(2);
    expect(mocks.notice).toHaveBeenLastCalledWith(expect.objectContaining({ key: 'weekly-summary:2026-12-06:review' }));
  });

});
