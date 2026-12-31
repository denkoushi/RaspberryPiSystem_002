import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ device: vi.fn(), deliver: vi.fn(), expire: vi.fn(), group: vi.fn() }));
vi.mock('../storage-group-notice.js', () => ({ deliverStorageGroupNotice: mocks.group, GROUPED_STORAGE_SIGNALS: ['root_filesystem_read_only'] }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { clientDevice: { findFirst: mocks.device } } }));
vi.mock('../system-notice.service.js', async (original) => ({ ...await original<object>(), deliverSystemNotice: mocks.deliver, resolveInactiveFileNotices: mocks.expire }));
import { deliverDScheduleMinutesNotice, deliverFileAlertNotice, deliverTelemetryNotice, expireFileAlertNotice } from '../system-notice-sources.js';
import { FILE_NOTICE_EXPIRY_MS } from '../system-notice.service.js';
const now = new Date('2026-10-13T00:00:00Z');
afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  vi.stubEnv('CLIENT_HEARTBEAT_CLIENT_ID_PATTERN', '');
  vi.stubEnv('CLIENT_HEARTBEAT_ALERT_ENABLED', 'false');
  vi.resetAllMocks(); mocks.device.mockResolvedValue({ name: '端末', location: 'StoneBase01' });
});
describe('alert notice bridges', () => {
  it.each([
    ['os_security_update_failed', 'OSの安全更新を入れられませんでした。'],
    ['os_security_updates_stale', 'OSの安全更新が2週間以上入っていません。']
  ])('opens and recovers OS notice %s under its own stable key', async (signal, body) => {
    for (const action of ['unhealthy', 'recovery']) {
      await deliverTelemetryNotice('raspi5-server', {
        level: action === 'recovery' ? 'INFO' : 'WARN', message: '',
        context: { category: 'os_update_health', action, signal }
      });
    }
    const key = JSON.stringify(['os_update_health', 'raspi5-server', signal]);
    expect(mocks.deliver).toHaveBeenNthCalledWith(1, { key, title: 'StoneBase01 OS更新', body, state: 'open' });
    expect(mocks.deliver).toHaveBeenNthCalledWith(2, { key, title: 'StoneBase01 OS更新', body, state: 'recovered' });
  });
  it.each(['api_timeout', 'api_network', 'api_5xx'])('uses the matching kiosk notice text for %s', async (kind) => {
    await deliverTelemetryNotice('raspi4-stone', { level: 'ERROR', message: '', context: { category: 'kiosk_ui_error', kind, clientDeviceId: 'device-1' } });
    const screen = kind === 'api_5xx';
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: JSON.stringify(['kiosk_ui_error', 'raspi4-stone', 'device-1', ...(screen ? [] : ['network'])]), title: `StoneBase01 ${screen ? '画面' : '回線'}`,
      body: screen ? '画面でエラーが続いています。' : '回線が遅い・つながりにくい状態です。画面自体の異常を示す通知ではありません。', state: 'open'
    });
  });
  it.each(['mac-kiosk-1', 'zero2w-home'])('ignores telemetry from %s', async (clientId) => {
    await deliverTelemetryNotice(clientId, { level: 'ERROR', message: '', context: { category: 'storage_health', signal: 'io' } });
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.device).not.toHaveBeenCalled();
  });
  it('uses the configured heartbeat client-id pattern', async () => {
    vi.stubEnv('CLIENT_HEARTBEAT_CLIENT_ID_PATTERN', '^custom-');
    await deliverTelemetryNotice('custom-terminal', { level: 'ERROR', message: '', context: { category: 'storage_health', signal: 'io' } });
    expect(mocks.deliver).toHaveBeenCalledOnce();
  });
  it('keeps terminal keys stable across episodes and recovers with Japanese text', async () => {
    for (const action of ['unhealthy', 'recovery']) await deliverTelemetryNotice('raspi4-stone', { level: 'INFO', message: '',
      context: { category: 'terminal_agent_health', agent: 'barcode', signal: 'heartbeat', action, episodeId: action } });
    const [opened, recovered] = mocks.deliver.mock.calls.map(([notice]) => notice);
    expect(opened).toMatchObject({ title: 'StoneBase01 バーコードリーダー', body: 'バーコードリーダーが応答しません。', state: 'open' });
    expect(recovered).toMatchObject({ key: opened.key, state: 'recovered' });
  });
  it('tells that two or more barcode readers are connected', async () => {
    await deliverTelemetryNotice('raspi4-stone', { level: 'WARN', message: '',
      context: { category: 'terminal_agent_health', agent: 'barcode', signal: 'multiple', action: 'unhealthy', episodeId: 'e' } });
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ body: 'バーコードリーダーが2台以上つながっています。1台にしてください。', state: 'open' }));
  });
  it('uses terminal plus signal for storage and falls back to device name', async () => {
    mocks.device.mockResolvedValue({ name: '予備端末', location: ' ' });
    await deliverTelemetryNotice('raspi4-stone', { level: 'WARN', message: '', context: { category: 'storage_health', signal: 'io' } });
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: '["storage_health","raspi4-stone","io"]', title: '予備端末（raspi4-stone） 保存装置', body: '保存装置の確認が必要です。' }));
  });
  it.each([
    ['kernel_storage_error', 'SDカード', 'SDカードで読み書きの失敗が出ています。'],
    ['ext4_errors_recorded', 'SDカード', 'SDカードに異常の記録があります。'],
    ['storage_write_rate_high', 'SDカード', 'SDカードへの書き込みが多くなっています。'],
    ['power_undervoltage_current', '電源', '電源の電圧が下がっています。'],
    ['power_undervoltage_since_boot', '電源', '電源の電圧が下がっています。'],
    ['power_throttled_current', '電源', '電源の電圧が下がっています。'],
    ['root_inode_usage_high', '空き容量', '保存できるファイル数の残りが少なくなっています。']
  ])('uses specific storage text for %s without changing the key', async (signal, subject, body) => {
    await deliverTelemetryNotice('raspi4-stone', { level: 'ERROR', message: '', context: { category: 'storage_health', signal } });
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: JSON.stringify(['storage_health', 'raspi4-stone', signal]), title: `StoneBase01 ${subject}`, body, state: 'open',
      ...(['kernel_storage_error', 'ext4_errors_recorded'].includes(signal)
        ? { repeatMs: 60 * 60 * 1000 } : {})
    });
  });
  it.each(['kernel_storage_error', 'ext4_errors_recorded'])(
    'keeps the default repeat interval for WARN %s', async (signal) => {
      await deliverTelemetryNotice('raspi4-stone', { level: 'WARN', message: '', context: { category: 'storage_health', signal } });
      expect(mocks.deliver).toHaveBeenCalledOnce();
      expect(mocks.deliver.mock.calls[0][0]).not.toHaveProperty('repeatMs');
    });
  it.each([['ERROR', true], ['WARN', false]] as const)('sends read-only SD %s from every terminal to the one grouped notice', async (level, error) => {
    for (const clientId of ['raspi4-stone', 'raspi4-second']) {
      await deliverTelemetryNotice(clientId, { level, message: '', context: { category: 'storage_health', signal: 'root_filesystem_read_only' } });
    }
    const text = { subject: 'SDカード', body: 'SDカードに書き込めなくなっています。' };
    expect(mocks.group.mock.calls.map((call) => call.slice(0, 4))).toEqual([
      ['raspi4-stone', 'root_filesystem_read_only', error, text], ['raspi4-second', 'root_filesystem_read_only', error, text]
    ]);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
  it('does not group read-only SD telemetry from unmonitored terminals', async () => {
    await deliverTelemetryNotice('zero2w-home', { level: 'ERROR', message: '', context: { category: 'storage_health', signal: 'root_filesystem_read_only' } });
    expect(mocks.group).not.toHaveBeenCalled();
  });
  it('leaves disk usage notices to the periodic evaluator', async () => {
    await deliverTelemetryNotice('raspi4-stone', { level: 'ERROR', message: '',
      context: { category: 'storage_health', signal: 'root_disk_usage_high' } });
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.device).not.toHaveBeenCalled();
  });
  it('keeps generic storage text and key when the signal is missing', async () => {
    await deliverTelemetryNotice('raspi4-stone', { level: 'WARN', message: '', context: { category: 'storage_health' } });
    expect(mocks.deliver).toHaveBeenCalledWith({ key: '["storage_health","raspi4-stone","unknown_signal"]',
      title: 'StoneBase01 保存装置', body: '保存装置の確認が必要です。', state: 'open' });
  });
  it('ignores old files and uses event time, so repeated polling is not recurrence', async () => {
    await deliverFileAlertNotice('rkhunter-warning', new Date(now.getTime() - FILE_NOTICE_EXPIRY_MS), now);
    expect(mocks.deliver).not.toHaveBeenCalled();
    const timestamp = new Date(now.getTime() - 1000);
    await deliverFileAlertNotice('rkhunter-warning', timestamp, now);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ key: 'file:rkhunter-warning' }), timestamp);
  });
  it('shows Mac recovery downtime and permits a second outage within 24 hours', async () => {
    const message = '業務用Pi5が戻りました（止まっていた時間: 0時間5分0秒）。';
    await deliverFileAlertNotice('pi5-watchdog-recovered', now, now, message);
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: 'file:pi5-watchdog-recovered', title: '業務用Pi5の復旧', body: message, state: 'open', repeatMs: 1
    }, now);
  });
  it('uses USB copy reminder text for the offline DR alert', async () => {
    await deliverFileAlertNotice('offline-dr-copy-overdue', now, now, 'raw alert text');
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: 'file:offline-dr-copy-overdue',
      title: 'USBメモリの控え',
      body: 'USBメモリへの写しから30日以上たっています。Pi5に挿して写してください。',
      state: 'open'
    }, now);
  });
  it('uses Japanese fallback text for a recovery without a message', async () => {
    await deliverFileAlertNotice('pi5-watchdog-recovered', now, now);
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ body: '業務用Pi5が戻りました。' }), now);
  });
  it('shows which terminals the Pi4 SD backup missed', async () => {
    const message = '端末のSDカードのバックアップが失敗しました(取れなかった端末: raspi4-kensaku-02)';
    await deliverFileAlertNotice('storage-backup-pi4-sd-failed', now, now, message);
    expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith({
      key: 'file:storage-backup-pi4-sd-failed', title: '端末のバックアップ', body: message, state: 'open', repeatMs: 1
    }, now);
  });
  it('names the Pi5 scheduled job that failed', async () => {
    const message = 'Pi5 の定期処理 security-monitor.service が失敗しました。';
    await deliverFileAlertNotice('pi5-scheduled-job-failed:security-monitor.service', now, now, message);
    await deliverFileAlertNotice('pi5-scheduled-job-failed:storage-maintenance.service', now, now);
    expect(mocks.deliver.mock.calls.map(([notice]) => notice)).toEqual([
      { key: 'file:pi5-scheduled-job-failed:security-monitor.service', title: 'Pi5 の定期処理', body: message, state: 'open' },
      { key: 'file:pi5-scheduled-job-failed:storage-maintenance.service', title: 'Pi5 の定期処理', body: 'Pi5 の定期処理が失敗しました。', state: 'open' },
    ]);
  });
  it('checks the previous file occurrence at event time before storage', async () => {
    await expireFileAlertNotice('rkhunter-warning', now);
    expect(mocks.expire).toHaveBeenCalledWith(now, 'rkhunter-warning');
    mocks.expire.mockRejectedValue(new Error('unavailable'));
    await expect(expireFileAlertNotice('rkhunter-warning', now)).resolves.toBeUndefined();
  });
  it('catches delivery failures for both alert sources', async () => {
    mocks.deliver.mockRejectedValue(new Error('unavailable'));
    await expect(deliverFileAlertNotice('rkhunter-warning', now, now)).resolves.toBeUndefined();
    await expect(deliverTelemetryNotice('raspi4-stone', { level: 'WARN', message: '', context: { category: 'storage_health', signal: 'io' } })).resolves.toBeUndefined();
  });
});


describe('minutes notices by kind', () => {
  it('distinguishes both kinds in the same email while preserving the D company notice key', async () => {
    const warnings = [{ code: 'UNREADABLE_DATE', seiban: 'BA1SB203', cell: 'F4', rawText: '完' }];
    await deliverDScheduleMinutesNotice('same-mail', warnings);
    await deliverDScheduleMinutesNotice('same-mail', warnings, 'INTERNAL');
    expect(mocks.deliver).toHaveBeenNthCalledWith(1, expect.objectContaining({
      key: 'd-schedule-minutes:same-mail', title: 'D社日程会議議事録の確認',
      body: expect.stringContaining('D社日程会議議事録の取込で確認が必要な箇所が1件あります。'), once: true
    }));
    expect(mocks.deliver).toHaveBeenNthCalledWith(2, expect.objectContaining({
      key: 'd-schedule-minutes:same-mail:INTERNAL', title: '日程会議議事録の確認',
      body: expect.stringContaining('日程会議議事録の取込で確認が必要な箇所が1件あります。'), once: true
    }));
  });

  it('identifies a section skipped because its columns could not be determined', async () => {
    await deliverDScheduleMinutesNotice('internal-section', [
      { code: 'UNREADABLE_SECTION', seiban: null, cell: 'A5', rawText: '【外注組立】' }
    ], 'INTERNAL');
    expect(mocks.deliver.mock.calls[0][0].body).toContain('A5 / 「【外注組立】」: 製番と部品の列を特定できず、この区分で読み飛ばした行があります');
  });

  it('leaves production numbers outside the schedule out of the internal notice only', async () => {
    const outside = { code: 'NOT_IN_SCHEDULE', seiban: 'BA1SB999', cell: null, rawText: null };
    const unreadable = { code: 'UNREADABLE_DATE', seiban: 'BA1SB998', cell: 'F5', rawText: '11/6？' };
    await deliverDScheduleMinutesNotice('internal-only-outside', [outside], 'INTERNAL');
    expect(mocks.deliver).not.toHaveBeenCalled();
    await deliverDScheduleMinutesNotice('internal-mixed', [outside, unreadable], 'INTERNAL');
    expect(mocks.deliver).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('確認が必要な箇所が1件あります。') }));
    expect(mocks.deliver.mock.calls[0][0].body).not.toContain('BA1SB999');
    await deliverDScheduleMinutesNotice('d-company-outside', [outside]);
    expect(mocks.deliver).toHaveBeenCalledTimes(2);
  });

  it('does not emit an internal notice for a workbook with no warnings', async () => {
    await deliverDScheduleMinutesNotice('same-mail', [], 'INTERNAL');
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
