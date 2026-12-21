import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ resolveGroup: vi.fn(), threads: vi.fn(), retire: vi.fn(), backup: vi.fn(), statuses: vi.fn(), device: vi.fn(), devices: vi.fn(), deliver: vi.fn(), expire: vi.fn(), resolveUnmonitored: vi.fn(), resolveQuiet: vi.fn(), resolveStorage: vi.fn(), warn: vi.fn() }));
vi.mock('../dgx-backup-notice.js', () => ({ evaluateDgxBackupNotice: mocks.backup }));
vi.mock('../pi5-backup-notice.js', () => ({ evaluatePi5BackupNotices: vi.fn() }));
vi.mock('../power-dispatcher-notice.js', () => ({ evaluatePowerDispatcherNotices: vi.fn() }));
vi.mock('../alerts-inbox-notice.js', () => ({ evaluateAlertsInboxNotice: vi.fn() }));
vi.mock('../client-clock-skew-notice.js', () => ({ evaluateClientClockSkewNotices: vi.fn() }));
vi.mock('../pi5-expiry-notice.js', () => ({ evaluatePi5ExpiryNotices: vi.fn() }));
vi.mock('../resource-master-check-notice.js', () => ({ evaluateResourceMasterCheckNotice: vi.fn() }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: mocks.warn } }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: {
  kioskInquiryThread: { findMany: mocks.threads }, clientStatus: { findMany: mocks.statuses }, clientDevice: { findFirst: mocks.device, findMany: mocks.devices }
} }));
vi.mock('../storage-group-notice.js', () => ({ resolveQuietStorageGroupNotices: mocks.resolveGroup }));
vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver, resolveInactiveFileNotices: mocks.expire, resolveUnmonitoredTerminalNotices: mocks.resolveUnmonitored, resolveQuietKioskUiErrorNotices: mocks.resolveQuiet, resolveQuietStorageNotices: mocks.resolveStorage, retireNoticeKeys: mocks.retire, TERMINAL_STALE_MS: 15 * 60 * 1000 }));
import { evaluateSystemNotices, getSystemNoticeEvaluator, TERMINAL_INACTIVE_MS, TERMINAL_STALE_MS } from '../system-notice-evaluator.js';
import { evaluatePi5ExpiryNotices } from '../pi5-expiry-notice.js';
const now = new Date('2026-10-13T00:00:00Z');
const status = { clientId: 'raspi4-stone', lastSeen: now, diskUsage: 30, temperature: 40 };
afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  vi.stubEnv('CLIENT_HEARTBEAT_CLIENT_ID_PATTERN', '');
  vi.stubEnv('CLIENT_HEARTBEAT_ALERT_ENABLED', 'false');
  vi.resetAllMocks(); mocks.statuses.mockResolvedValue([status]);
  mocks.device.mockResolvedValue({ name: '端末', location: 'StoneBase01' });
  mocks.devices.mockResolvedValue([]);
  mocks.threads.mockResolvedValue([]);
});
describe('system notice evaluator', () => {
  it('logs DGX backup failures and continues other evaluations', async () => {
    const err = new Error('backup unavailable');
    mocks.backup.mockRejectedValueOnce(err);
    await evaluateSystemNotices(now);
    expect(mocks.backup).toHaveBeenCalledWith(now);
    expect(mocks.warn).toHaveBeenCalledWith({ err }, '[SystemNotice] DGX backup evaluation failed');
    expect(evaluatePi5ExpiryNotices).toHaveBeenCalledWith(now);
    expect(mocks.resolveQuiet).toHaveBeenCalledWith(now);
    expect(mocks.deliver).toHaveBeenCalled();
    expect(mocks.expire).toHaveBeenCalledWith(now);
  });
  it('resolves quiet kiosk errors on each evaluation', async () => {
    await evaluateSystemNotices(now);
    expect(mocks.resolveQuiet).toHaveBeenCalledWith(now);
  });
  it('resolves quiet storage notices on each evaluation', async () => {
    await evaluateSystemNotices(now);
    expect(mocks.resolveStorage).toHaveBeenCalledWith(now);
  });
  it('logs quiet storage resolution failures and continues other evaluations', async () => {
    const err = new Error('unavailable');
    mocks.resolveStorage.mockRejectedValueOnce(err);
    await evaluateSystemNotices(now);
    expect(mocks.warn).toHaveBeenCalledWith({ err }, '[SystemNotice] Quiet storage notice resolution failed');
    expect(mocks.resolveUnmonitored).toHaveBeenCalled();
    expect(mocks.deliver).toHaveBeenCalled();
    expect(mocks.expire).toHaveBeenCalledWith(now);
  });
  it('resolves quiet grouped storage notices and continues after a failure', async () => {
    const err = new Error('unavailable');
    mocks.resolveGroup.mockRejectedValueOnce(err);
    await evaluateSystemNotices(now);
    expect(mocks.resolveGroup).toHaveBeenCalledWith(now);
    expect(mocks.warn).toHaveBeenCalledWith({ err }, '[SystemNotice] Quiet storage group notice resolution failed');
    expect(mocks.deliver).toHaveBeenCalled();
  });
  it('logs quiet resolution failures and continues other evaluations', async () => {
    const err = new Error('unavailable');
    mocks.resolveQuiet.mockRejectedValueOnce(err);
    await evaluateSystemNotices(now);
    expect(mocks.warn).toHaveBeenCalledWith({ err }, '[SystemNotice] Quiet kiosk UI error resolution failed');
    expect(mocks.resolveUnmonitored).toHaveBeenCalled();
    expect(mocks.deliver).toHaveBeenCalled();
    expect(mocks.expire).toHaveBeenCalledWith(now);
  });
  it.each(['mac-kiosk-1', 'zero2w-home'])('skips non-monitored client %s', async (clientId) => {
    mocks.statuses.mockResolvedValue([{ ...status, clientId, lastSeen: new Date(now.getTime() - TERMINAL_STALE_MS), diskUsage: 95 }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.resolveUnmonitored).toHaveBeenCalledWith(now, expect.any(Object));
  });
  it('uses the configured heartbeat client-id pattern', async () => {
    vi.stubEnv('CLIENT_HEARTBEAT_CLIENT_ID_PATTERN', '^custom-');
    mocks.statuses.mockResolvedValue([{ ...status, clientId: 'custom-terminal', diskUsage: 95 }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'status:custom-terminal:disk', state: 'open' }), now);
  });
  it.each([TERMINAL_STALE_MS - 1, TERMINAL_STALE_MS])('stale boundary %i', async (age) => {
    mocks.statuses.mockResolvedValue([{ ...status, lastSeen: new Date(now.getTime() - age) }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'status:raspi4-stone:stale',
      title: 'StoneBase01 通信', state: age >= TERMINAL_STALE_MS ? 'open' : 'recovered' }), now);
  });
  it.each([{ diskUsage: 89.9, temperature: 79.9, state: 'recovered' }, { diskUsage: 90, temperature: 80, state: 'open' }])(
    'disk and temperature thresholds $state', async ({ diskUsage, temperature, state }) => {
      mocks.statuses.mockResolvedValue([{ ...status, diskUsage, temperature }]);
      await evaluateSystemNotices(now);
      for (const signal of ['disk', 'temperature']) expect(mocks.deliver).toHaveBeenCalledWith(
        expect.objectContaining({ key: `status:raspi4-stone:${signal}`, state }), now);
    });
  it('skips terminals unseen for 14 days and expires file notices', async () => {
    mocks.statuses.mockResolvedValue([{ ...status, lastSeen: new Date(now.getTime() - TERMINAL_INACTIVE_MS) }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.expire).toHaveBeenCalledWith(now);
  });
  it('recovers conditions on the next healthy report and ignores unknown temperature', async () => {
    mocks.statuses.mockResolvedValueOnce([{ ...status, lastSeen: new Date(now.getTime() - TERMINAL_STALE_MS), diskUsage: 95, temperature: 85 }]);
    await evaluateSystemNotices(now);
    mocks.deliver.mockClear();
    await evaluateSystemNotices(now);
    expect(mocks.deliver.mock.calls.map(([notice]) => notice.state)).toEqual(['recovered', 'recovered', 'recovered']);
    mocks.deliver.mockClear(); mocks.statuses.mockResolvedValue([{ ...status, temperature: null }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver).toHaveBeenCalledTimes(2);
  });
  it('continues evaluating other terminals after delivery failure', async () => {
    mocks.statuses.mockResolvedValue([status, { ...status, clientId: 'raspi4-second' }]);
    mocks.deliver.mockRejectedValueOnce(new Error('unavailable'));
    await evaluateSystemNotices(now);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'status:raspi4-second:stale' }), now);
  });
  it.each([TERMINAL_STALE_MS - 1, TERMINAL_STALE_MS])('never-reported registered terminal boundary %i', async (age) => {
    mocks.statuses.mockResolvedValue([]);
    mocks.devices.mockResolvedValue([{ statusClientId: 'raspi4-new', createdAt: new Date(now.getTime() - age) }]);
    await evaluateSystemNotices(now);
    if (age < TERMINAL_STALE_MS) expect(mocks.deliver).not.toHaveBeenCalled();
    else expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'status:raspi4-new:stale',
      title: 'StoneBase01 通信', body: '端末から一度も連絡がありません。', state: 'open' }), now);
  });
  it('skips registered terminals that reported, are not monitored, or repeat', async () => {
    mocks.statuses.mockResolvedValueOnce([]).mockResolvedValueOnce([{ clientId: 'raspi4-stone' }]);
    const createdAt = new Date(now.getTime() - TERMINAL_STALE_MS);
    mocks.devices.mockResolvedValue([{ statusClientId: 'raspi4-stone', createdAt }, { statusClientId: 'zero2w-home', createdAt },
      { statusClientId: 'raspi4-new', createdAt }, { statusClientId: 'raspi4-new', createdAt }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver.mock.calls.map(([notice]) => notice.key)).toEqual(['status:raspi4-new:stale']);
  });
  it.each(['zero-edge-cam-1', 'zero-edge-tanaban01'])('watches disk and temperature but not stale for the Zero edge terminal %s', async (clientId) => {
    mocks.statuses.mockResolvedValue([{ ...status, clientId, lastSeen: new Date(now.getTime() - TERMINAL_STALE_MS), diskUsage: 95, temperature: 85 }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver.mock.calls.map(([notice]) => [notice.key, notice.state])).toEqual(
      ['disk', 'temperature'].map((signal) => [`status:${clientId}:${signal}`, 'open']));
  });
  it('does not report a never-reporting Zero edge terminal as stale', async () => {
    mocks.statuses.mockResolvedValue([]);
    mocks.devices.mockResolvedValue([{ statusClientId: 'zero-edge-cam-1', createdAt: new Date(now.getTime() - TERMINAL_STALE_MS) }]);
    await evaluateSystemNotices(now);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
  it('quietly closes open Zero edge stale notices, even for terminals outside the 14-day window', async () => {
    mocks.statuses.mockResolvedValue([]);
    mocks.threads.mockResolvedValue([{ noticeKey: 'status:zero-edge-cam-1:stale' }]);
    await evaluateSystemNotices(now);
    expect(mocks.threads).toHaveBeenCalledWith({
      where: { kind: 'SYSTEM_NOTICE', noticeKey: { startsWith: 'status:zero-edge-', endsWith: ':stale' }, noticeResolvedAt: null },
      select: { noticeKey: true }
    });
    expect(mocks.retire).toHaveBeenCalledWith(['status:zero-edge-cam-1:stale'], now);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
  it('retires nothing when no Zero edge stale notice is open', async () => {
    await evaluateSystemNotices(now);
    expect(mocks.retire).not.toHaveBeenCalled();
  });
  it('does not start timers in tests', async () => {
    const timer = vi.spyOn(global, 'setInterval');
    getSystemNoticeEvaluator().start();
    expect(timer).not.toHaveBeenCalled();
    await getSystemNoticeEvaluator().stop(); timer.mockRestore();
  });
});
