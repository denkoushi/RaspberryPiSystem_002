import type { WeeklySummarySendSettings } from '@prisma/client';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../lib/errors.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { weeklySummaryCron } from '../../services/reports/weekly-summary/weekly-summary-send-settings.js';
import { weeklySummaryScheduler } from '../../services/reports/weekly-summary/weekly-summary.scheduler.js';
import { registerWeeklySummaryRoutes } from '../gmail/weekly-summary.js';

const mocks = vi.hoisted(() => ({
  env: {
    LOG_LEVEL: 'silent', WEEKLY_SUMMARY_ENABLED: 'false', WEEKLY_SUMMARY_CRON: '30 8 * * Wed',
    WEEKLY_SUMMARY_RECIPIENTS: '', ASSEMBLY_PROCEDURE_MAIL_DOMAIN: 'example.com',
  },
  findSettings: vi.fn(), upsertSettings: vi.fn(), updateSettings: vi.fn(), schedule: vi.fn(), load: vi.fn(), render: vi.fn(), send: vi.fn(),
  enabledRoots: vi.fn(), buildZip: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(),
}));

vi.mock('node-cron', () => ({ default: { schedule: mocks.schedule } }));
vi.mock('../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../lib/prisma.js', () => {
  const weeklySummarySendSettings = { findUnique: mocks.findSettings, upsert: mocks.upsertSettings, update: mocks.updateSettings };
  return { prisma: {
    weeklySummarySendSettings,
    assemblyProcedureDocumentMailDelivery: { findMany: mocks.enabledRoots },
    $transaction: (run: (tx: { weeklySummarySendSettings: typeof weeklySummarySendSettings }) => unknown) => run({ weeklySummarySendSettings }),
    weeklySummaryDelivery: { findMany: mocks.findMany, findUnique: mocks.findUnique, updateMany: mocks.updateMany },
  } };
});
vi.mock('../../lib/auth.js', () => ({
  authorizeRoles: (...roles: string[]) => async ({ headers }: { headers: Record<string, string> }) => {
    if (!roles.includes(headers['x-test-role'])) throw new ApiError(403, '操作権限がありません');
  },
}));
vi.mock('../../services/assembly/procedure-manual-weekly-zip.service.js', () => ({
  ProcedureManualWeeklyZipService: class { build = mocks.buildZip; },
}));
vi.mock('../../services/kiosk-inquiry/system-notice.service.js', () => ({ deliverSystemNotice: vi.fn() }));
vi.mock('../../services/reports/weekly-summary/weekly-summary-report.service.js', () => ({ loadWeeklySummaryPageData: mocks.load }));
vi.mock('../../services/reports/weekly-summary/weekly-summary-pdf.js', async (load) => ({
  ...await load<typeof import('../../services/reports/weekly-summary/weekly-summary-pdf.js')>(),
  renderWeeklySummaryPdf: mocks.render,
}));
vi.mock('../../services/reports/weekly-summary/weekly-summary-json.js', () => ({ buildWeeklySummaryJson: () => ({}) }));
vi.mock('../../services/signage/loan-grid/playwright/playwright-browser-pool.js', () => ({ getSharedChromium: vi.fn() }));
vi.mock('../../services/assembly/procedure-manual-gmail-send.js', () => ({ procedureManualGmailSender: { send: mocks.send } }));

const path = '/admin/weekly-summary';
const manualsPath = path + '/procedure-manuals';
const headers = { 'x-test-role': 'ADMIN' };
const now = new Date('2026-12-08T16:05:00Z');
const settings = { enabled: true, weekday: 5, time: '12:30', recipients: [{ localPart: 'to+test', kind: 'to' }] };
const failed = {
  kind: 'default', periodEnd: new Date('2026-11-29'), status: 'FAILED', updatedAt: new Date('2026-11-29T23:00:00Z'),
  lastError: 'CSV がありません', manualRetryRequestedAt: null, attemptCount: 3, pdfByteSize: null, jsonByteSize: null,
};

describe('週次サマリー管理 API', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    vi.setSystemTime(now);
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'false';
    mocks.env.WEEKLY_SUMMARY_RECIPIENTS = '';
    const rows = new Map<string, WeeklySummarySendSettings>();
    mocks.findSettings.mockImplementation(async ({ where: { key } } = { where: { key: 'default' } }) => rows.get(key) ?? null);
    mocks.upsertSettings.mockImplementation(async ({ where: { key }, create, update }) => {
      const previous = rows.get(key);
      const row = { ...(previous ? { ...previous, ...update } : create), updatedAt: new Date() };
      rows.set(key, row);
      return row;
    });
    mocks.updateSettings.mockImplementation(async ({ where: { key }, data }) => {
      const row = { ...rows.get(key), ...data, updatedAt: new Date() };
      rows.set(key, row);
      return row;
    });
    mocks.schedule.mockImplementation(() => ({ stop: vi.fn() }));
    app = Fastify();
    registerErrorHandler(app);
    registerWeeklySummaryRoutes(app);
    await app.ready();
  });

  afterEach(async () => {
    await weeklySummaryScheduler.stop();
    await app.close();
    vi.useRealTimers();
  });

  it.each([
    ['GET', '/settings'], ['PUT', '/settings'], ['POST', '/test-send'],
    ['GET', '/deliveries'], ['POST', '/deliveries/2026-11-29/retry'],
  ] as const)('%s %s は管理者だけ実行できる', async (method, suffix) => {
    for (const prefix of [path, manualsPath]) {
      const result = await app.inject({ method, url: prefix + suffix, headers: { 'x-test-role': 'VIEWER' } });
      expect(result.statusCode).toBe(403);
    }
  });

  it('DB が空なら env の曜日・時刻と無効状態を返す', async () => {
    const result = await app.inject({ url: path + '/settings', headers });
    expect(result.json()).toEqual({ domain: 'example.com', settings: { enabled: false, weekday: 3, time: '8:30', recipients: [] } });
    expect(mocks.upsertSettings).not.toHaveBeenCalled();
  });

  it.each([
    { recipients: [] },
    { recipients: [{ localPart: 'cc', kind: 'cc' }] },
    { recipients: [{ localPart: 'worker@example.com', kind: 'to' }] },
    { recipients: [{ localPart: 'worker.', kind: 'to' }] },
    { recipients: [{ localPart: 'work..er', kind: 'to' }] },
    { recipients: [...settings.recipients, { localPart: 'TO+TEST', kind: 'cc' }] },
    { weekday: 7 }, { time: '13:00' }, { time: '7:15' },
  ])('不正な設定 %j を拒否する', async (change) => {
    const result = await app.inject({ method: 'PUT', url: path + '/settings', headers, payload: { ...settings, ...change } });
    expect(result.statusCode).toBe(400);
    expect(mocks.upsertSettings).not.toHaveBeenCalled();
  });

  it.each([
    ['宛先変更', settings, { ...settings, recipients: [{ localPart: 'worker', kind: 'to' }] }, false],
    ['オン→オフ', settings, { ...settings, enabled: false }, false],
    ['オフ→オン', { ...settings, enabled: false }, settings, true],
    ['曜日変更', settings, { ...settings, weekday: 6 }, true],
    ['時刻変更', settings, { ...settings, time: '7:00' }, true],
  ] as const)('%s で予定の有効時刻を必要な場合だけ更新する', async (_label, initial, edited, advances) => {
    const save = (payload: typeof initial | typeof edited) => app.inject({ method: 'PUT', url: path + '/settings', headers, payload });
    expect((await save(initial)).statusCode).toBe(200);
    expect(await mocks.findSettings()).toMatchObject({ scheduleEffectiveFrom: now });
    const later = new Date(+now + 60_000);
    vi.setSystemTime(later);
    expect((await save(edited)).statusCode).toBe(200);
    expect(await mocks.findSettings()).toMatchObject({
      ...edited, updatedAt: later, scheduleEffectiveFrom: advances ? later : now,
    });
  });

  it.each([[0, '5:00', '0 5 * * 0'], [6, '12:30', '30 12 * * 6']] as const)(
    '曜日 %i と %s から cron を組み立てる', (weekday, time, expression) => {
      expect(weeklySummaryCron({ weekday, time })).toBe(expression);
    },
  );

  it('設定を保存すると予約を張り直し、オフにすると週次の予約を外す', async () => {
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'true';
    await weeklySummaryScheduler.start();
    expect(mocks.schedule.mock.calls.map(([expression]) => expression)).toEqual(['30 8 * * Wed', '* * * * *', '* * * * *']);
    const previous = mocks.schedule.mock.results[0]!.value;

    const result = await app.inject({ method: 'PUT', url: path + '/settings', headers, payload: settings });
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ domain: 'example.com', settings });
    expect(previous.stop).toHaveBeenCalledOnce();
    expect(mocks.schedule).toHaveBeenLastCalledWith('30 12 * * 5', expect.any(Function), { timezone: 'Asia/Tokyo' });
    expect((await app.inject({ url: path + '/settings', headers })).json()).toEqual(result.json());

    const replacement = mocks.schedule.mock.results[3]!.value;
    const disabled = await app.inject({ method: 'PUT', url: path + '/settings', headers, payload: { ...settings, enabled: false, recipients: [] } });
    expect(disabled.statusCode).toBe(200);
    expect(replacement.stop).toHaveBeenCalledOnce();
    expect(mocks.schedule).toHaveBeenCalledTimes(4);
    expect(mocks.schedule.mock.results[1]!.value.stop).not.toHaveBeenCalled();
  });

  it('前週分を指定の1宛先に送る。定期送信履歴にアクセスしない', async () => {
    mocks.load.mockResolvedValue({ labels: { asOf: '2026/12/06' } });
    mocks.render.mockResolvedValue(Buffer.from('pdf'));
    mocks.send.mockResolvedValue({ id: 'gmail-id' });
    const result = await app.inject({ method: 'POST', url: path + '/test-send', headers, payload: { localPart: ' Worker ' } });
    expect(result.json()).toEqual({ recipient: 'worker@example.com', sentAt: now.toISOString() });
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith('2026-12-07');
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ to: ['worker@example.com'] }), expect.any(Function));
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it('設定行のない要領書は旧環境変数を使わず、別のキーで保存する', async () => {
    mocks.env.WEEKLY_SUMMARY_ENABLED = 'true';
    mocks.env.WEEKLY_SUMMARY_RECIPIENTS = 'inspection@example.com';
    const url = manualsPath + '/settings';
    expect((await app.inject({ url, headers })).json()).toEqual({
      domain: 'example.com', settings: { enabled: false, weekday: 1, time: '7:00', recipients: [] },
    });
    expect((await app.inject({ method: 'PUT', url, headers, payload: settings })).statusCode).toBe(200);
    expect((await app.inject({ url, headers })).json().settings).toEqual(settings);
    expect((await app.inject({ url: path + '/settings', headers })).json().settings.recipients)
      .toEqual([{ localPart: 'inspection', kind: 'to' }]);
  });

  it('要領書はJSTの昨日までを試し送信し、空なら422を返す', async () => {
    mocks.enabledRoots.mockResolvedValue([]);
    mocks.buildZip.mockResolvedValue({ zips: [], skipped: [] });
    const trial = () => app.inject({ method: 'POST', url: manualsPath + '/test-send', headers, payload: { localPart: 'worker' } });
    const empty = await trial();
    expect(empty.statusCode).toBe(422);
    expect(empty.json()).toMatchObject({ message: '先週分に配信する要領書がありません' });
    expect(mocks.buildZip.mock.calls[0]?.[0]).toEqual({
      asOf: '2026-12-08', enabledRevisionRootIds: new Set(),
      period: { start: new Date('2026-12-01T15:00:00Z'), end: new Date('2026-12-08T15:00:00Z') },
    });
    expect(mocks.send).not.toHaveBeenCalled();

    const zip = { filename: 'manual.zip', buffer: Buffer.from('zip'), documents: [{ name: '組立', revisionNumber: 2 }] };
    mocks.buildZip.mockResolvedValueOnce({ zips: [zip], skipped: [] }).mockResolvedValueOnce({ zips: [zip, zip], skipped: [] });
    mocks.send.mockResolvedValue({ id: 'gmail-id' });
    expect((await trial()).statusCode).toBe(200);
    expect((await trial()).statusCode).toBe(200);
    expect(mocks.send.mock.calls.map(([mail]) => mail.subject)).toEqual([
      '週次サマリー_要領書_2026-12-08',
      '週次サマリー_要領書_2026-12-08 (1/2)',
      '週次サマリー_要領書_2026-12-08 (2/2)',
    ]);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('要領書の履歴は送らずと冊数を返し、送り直しも種類を指定する', async () => {
    mocks.findMany.mockResolvedValue([
      { ...failed, status: 'SKIPPED', lastError: null, documentCount: 0 },
      { ...failed, status: 'SENT', lastError: null, documentCount: 2, zipByteSize: 1000 },
    ]);
    const result = await app.inject({ url: manualsPath + '/deliveries', headers });
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { kind: 'procedure-manuals' } }));
    expect(result.json()).toMatchObject([
      { status: 'skipped', canRetry: false, reason: '配信する要領書なし' },
      { status: 'sent', documentCount: 2, attachmentBytes: 1000 },
    ]);
    mocks.findUnique.mockResolvedValue({ ...failed, status: 'SKIPPED' });
    const retry = await app.inject({ method: 'POST', url: manualsPath + '/deliveries/2026-11-29/retry', headers });
    expect(retry.statusCode).toBe(409);
    expect(mocks.findUnique).toHaveBeenCalledWith({ where: {
      kind_periodEnd: { kind: 'procedure-manuals', periodEnd: failed.periodEnd },
    } });
  });

  it('履歴に期間・状態・失敗理由・日時・添付サイズを返す', async () => {
    mocks.findMany.mockResolvedValue([
      { ...failed, status: 'SENT', lastError: null, pdfByteSize: 900, jsonByteSize: 100 },
      { ...failed, manualRetryRequestedAt: now },
      failed,
      { ...failed, status: 'SENDING', lastError: 'Gmail の送信済みメールを確認してください' },
    ]);
    const result = await app.inject({ url: path + '/deliveries', headers });
    expect(result.statusCode).toBe(200);
    expect(mocks.findMany).toHaveBeenCalledExactlyOnceWith({ where: { kind: 'default' }, orderBy: { periodEnd: 'desc' }, take: 8 });
    expect(result.json()).toMatchObject([
      { status: 'sent', canRetry: false, attachmentBytes: 1000, attemptedAt: failed.updatedAt.toISOString() },
      { status: 'waiting', canRetry: false, reason: '次の1分以内に送ります' },
      { status: 'failed', canRetry: true, reason: failed.lastError, periodStart: '2026-11-23', periodEnd: '2026-11-29', attachmentBytes: null },
      { status: 'failed', canRetry: false },
    ]);
  });

  it('失敗週の送り直しを登録し、登録済みと存在しない週を拒否する', async () => {
    mocks.env.WEEKLY_SUMMARY_RECIPIENTS = 'worker@example.com';
    mocks.findUnique.mockResolvedValueOnce(failed).mockResolvedValueOnce({ ...failed, manualRetryRequestedAt: now }).mockResolvedValueOnce(null);
    mocks.updateMany.mockResolvedValue({ count: 1 });
    const url = path + '/deliveries/2026-11-29/retry';
    const enqueue = () => app.inject({ method: 'POST', url, headers });
    expect((await enqueue()).statusCode).toBe(202);
    expect(mocks.updateMany).toHaveBeenCalledExactlyOnceWith({
      where: { kind: 'default', periodEnd: failed.periodEnd, status: 'FAILED', attemptCount: 3, updatedAt: failed.updatedAt, manualRetryRequestedAt: null },
      data: { manualRetryRequestedAt: now, updatedAt: failed.updatedAt },
    });
    expect((await enqueue()).statusCode).toBe(409);
    expect((await enqueue()).statusCode).toBe(404);
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
