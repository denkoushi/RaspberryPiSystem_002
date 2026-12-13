import { AlertSeverity } from '@prisma/client';
import crypto from 'crypto';
import { describe, expect, it } from 'vitest';

import {
  resolveTelemetryAlertDecision,
  kioskErrorCountSince,
  sustainedKioskNetworkErrorCount,
  KIOSK_NETWORK_ALERT_COOLDOWN_MS,
  sanitizeClientTelemetryLogEntry
} from '../client-telemetry-alert-policy.js';

describe('client telemetry alert policy', () => {
  it('preserves the storage-health alert contract', () => {
    const decision = resolveTelemetryAlertDecision('pi4-1', {
      level: 'ERROR',
      message: 'Root filesystem is mounted read-only',
      context: {
        category: 'storage_health',
        signal: 'root_filesystem_read_only',
        observedAt: '2026-07-29T00:00:00Z'
      }
    });
    expect(decision).toMatchObject({
      type: 'storage-health-root_filesystem_read_only',
      severity: AlertSeverity.ERROR,
      dedupeAcrossAcknowledgedAlerts: false
    });
  });

  it('creates a sanitized terminal-health decision', () => {
    const decision = resolveTelemetryAlertDecision('assembly-01', {
      level: 'WARN',
      message: 'ignored raw message',
      context: {
        category: 'terminal_agent_health',
        action: 'unhealthy',
        agent: 'nfc',
        signal: 'queue',
        episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e',
        observedAt: '2026-07-29T00:00:00Z',
        consecutiveFailures: 2,
        queueSize: 3,
        uid: 'must-not-leak',
        lastEvent: { uid: 'must-not-leak' },
        token: 'must-not-leak',
        url: 'http://127.0.0.1:7071'
      }
    });
    expect(decision).toMatchObject({
      type: 'terminal-agent-health-nfc-queue',
      severity: AlertSeverity.WARNING,
      dedupeAcrossAcknowledgedAlerts: true,
      details: {
        clientId: 'assembly-01',
        agent: 'nfc',
        signal: 'queue',
        queueSize: 3,
        consecutiveFailures: 2
      }
    });
    const serialized = JSON.stringify(decision);
    expect(serialized).not.toContain('must-not-leak');
    expect(serialized).not.toContain('127.0.0.1');
  });

  it('sanitizes terminal health before ClientLog persistence', () => {
    const sanitized = sanitizeClientTelemetryLogEntry({
      level: 'ERROR',
      message: 'raw uid=012345 token=secret',
      context: {
        category: 'terminal_agent_health',
        action: 'unhealthy',
        agent: 'nfc',
        signal: 'reader',
        episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e',
        observedAt: '2026-07-29T00:00:00Z',
        consecutiveFailures: 2,
        uid: '012345',
        token: 'secret',
        url: 'http://127.0.0.1:7071'
      }
    });
    expect(sanitized).toEqual({
      level: 'ERROR',
      message: 'Terminal agent unhealthy: nfc/reader',
      context: {
        category: 'terminal_agent_health',
        action: 'unhealthy',
        agent: 'nfc',
        signal: 'reader',
        severity: 'ERROR',
        episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e',
        observedAt: '2026-07-29T00:00:00Z',
        consecutiveFailures: 2
      }
    });
  });

  it('drops malformed terminal health instead of storing raw context', () => {
    expect(
      sanitizeClientTelemetryLogEntry({
        level: 'ERROR',
        message: 'malformed',
        context: {
          category: 'terminal_agent_health',
          uid: 'must-not-store'
        }
      })
    ).toBeNull();
  });

  it('rejects first failure, recovery, and unknown agent', () => {
    const base = {
      category: 'terminal_agent_health',
      action: 'unhealthy',
      agent: 'nfc',
      signal: 'reader',
      episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e',
      observedAt: '2026-07-29T00:00:00Z',
      consecutiveFailures: 2
    };
    expect(
      resolveTelemetryAlertDecision('pi4', {
        level: 'INFO',
        message: 'recovered',
        context: { ...base, action: 'recovery' }
      })
    ).toBeNull();
    expect(
      resolveTelemetryAlertDecision('pi4', {
        level: 'ERROR',
        message: 'first',
        context: { ...base, consecutiveFailures: 1 }
      })
    ).toBeNull();
    expect(
      resolveTelemetryAlertDecision('pi4', {
        level: 'ERROR',
        message: 'bad',
        context: { ...base, agent: 'unknown' }
      })
    ).toBeNull();
  });

  it('uses the episode id in the terminal-health fingerprint', () => {
    const build = (episodeId: string) =>
      resolveTelemetryAlertDecision('pi4', {
        level: 'ERROR',
        message: 'reader disconnected',
        context: {
          category: 'terminal_agent_health',
          action: 'unhealthy',
          agent: 'nfc',
          signal: 'reader',
          episodeId,
          observedAt: '2026-07-29T00:00:00Z',
          consecutiveFailures: 2
        }
      });
    expect(build('3d594650-3436-4a9f-bf51-2524200ea34e')?.fingerprint).not.toBe(
      build('217b7ada-788b-47e1-ab92-426c46ee6d18')?.fingerprint
    );
  });
});

describe('kiosk UI alert policy', () => {
  it('suppresses all kiosk errors until the deploy grace ends', () => {
    const end = new Date('2026-10-30T00:05:00Z');
    const entry = { level: 'ERROR' as const, message: 'failed', context: { category: 'kiosk_ui_error', kind: 'render_crash' } };
    expect(resolveTelemetryAlertDecision('pi4', entry, 99, new Date(end.getTime() - 1), end)).toBeNull();
    expect(resolveTelemetryAlertDecision('pi4', entry, 1, end, end)?.type).toBe('kiosk-ui-error');
    expect(kioskErrorCountSince(new Date(end.getTime() - 1), new Date(0), end)).toBeNull();
    expect(kioskErrorCountSince(end, new Date(0), end)).toEqual(end);
  });
  const context = { category: 'kiosk_ui_error', kind: 'api_5xx', count: 2, route: '/kiosk/borrow', clientDeviceName: '組立端末', clientDeviceId: 'device-1', incidentCode: 'A7K2Q9', requestId: 'req-123' };
  const now = new Date('2026-10-08T00:01:00Z');
  it('alerts immediately for render crashes, even a single occurrence', () => {
    expect(resolveTelemetryAlertDecision('pi4', { level: 'ERROR', message: 'crash', context: { ...context, kind: 'render_crash' } }, 1, now)?.severity).toBe(AlertSeverity.ERROR);
  });
  it('requires three ERROR occurrences and ignores WARN', () => {
    const entry = { level: 'ERROR' as const, message: 'failed', context };
    expect(resolveTelemetryAlertDecision('pi4', entry, 2, now)).toBeNull();
    const decision = resolveTelemetryAlertDecision('pi4', entry, 3, now);
    expect(decision?.type).toBe('kiosk-ui-error');
    expect(decision?.details.count).toBe(3);
    expect(decision?.message).toContain('組立端末');
    expect(decision?.message).toContain('/kiosk/borrow');
    expect(decision?.message).toContain('件数 3');
    expect(decision?.message).toContain('A7K2Q9');
    expect(decision?.message).toContain('req-123');
    expect(resolveTelemetryAlertDecision('pi4', { ...entry, level: 'WARN' }, 10, now)).toBeNull();
  });
  it('uses one fingerprint per device in a 30 minute bucket across kinds', () => {
    const build = (kind: string, date: Date) => resolveTelemetryAlertDecision('pi4', { level: 'ERROR', message: 'failed', context: { ...context, kind } }, 3, date)!;
    expect(build('render_crash', now).fingerprint).toBe(build('api_5xx', new Date('2026-10-08T00:29:00Z')).fingerprint);
    expect(build('render_crash', now).fingerprint).not.toBe(build('render_crash', new Date('2026-10-08T00:31:00Z')).fingerprint);
    expect(build('render_crash', now).dedupeAcrossAcknowledgedAlerts).toBe(true);
  });
  it.each(['api_timeout', 'api_network'])('alerts only as network degraded for three %s errors', (kind) => {
    const entry = { level: 'ERROR' as const, message: 'failed', context: { ...context, kind, urlPath: '/kiosk/config' } };
    expect(resolveTelemetryAlertDecision('pi4', entry, 2, now)).toBeNull();
    const decision = resolveTelemetryAlertDecision('pi4', entry, 3, now);
    expect(decision).toMatchObject({ type: 'kiosk-network-degraded', severity: AlertSeverity.WARNING, details: { count: 3 }, dedupeAcrossAcknowledgedAlerts: true });
    expect(decision?.message).toBe('キオスクの回線が遅い・つながりにくい: 組立端末 / 件数 3 / 例 /kiosk/config / 画面自体の異常を示す通知ではありません');
    expect(resolveTelemetryAlertDecision('pi4', entry, 100, now)?.type).toBe('kiosk-network-degraded');
    expect(resolveTelemetryAlertDecision('pi4', { ...entry, level: 'WARN' }, 3, now)).toBeNull();
  });
  it('uses the exported 12 hour cooldown for network fingerprints across kinds', () => {
    expect(KIOSK_NETWORK_ALERT_COOLDOWN_MS).toBe(12 * 60 * 60 * 1000);
    const build = (kind: string, date: Date, clientDeviceId = 'device-1') => resolveTelemetryAlertDecision('pi4', { level: 'ERROR', message: 'failed', context: { ...context, kind, clientDeviceId } }, 3, date)!;
    expect(build('api_timeout', now).fingerprint).toBe(build('api_network', new Date('2026-10-08T11:59:00Z')).fingerprint);
    expect(build('api_timeout', now).fingerprint).not.toBe(build('api_timeout', new Date('2026-10-08T12:00:00Z')).fingerprint);
    expect(build('api_timeout', now).fingerprint).not.toBe(build('api_timeout', now, 'device-2').fingerprint);
    expect(build('api_timeout', now).fingerprint).not.toBe(build('api_5xx', now).fingerprint);
  });
  it('treats a crash the kiosk reloaded away as an ordinary error', () => {
    const entry = { level: 'ERROR' as const, message: 'chunk', context: { ...context, kind: 'render_crash', recoveryDecision: 'reload' } };
    expect(resolveTelemetryAlertDecision('pi4', entry, 1, now)).toBeNull();
    expect(resolveTelemetryAlertDecision('pi4', entry, 3, now)).not.toBeNull();
  });
  it('does not count errors stored within three minutes of API start', () => {
    const startedAt = new Date('2026-10-08T00:00:00Z');
    expect(kioskErrorCountSince(new Date('2026-10-08T00:02:59Z'), startedAt)).toBeNull();
    expect(kioskErrorCountSince(new Date('2026-10-08T00:05:00Z'), startedAt)).toEqual(new Date('2026-10-08T00:03:00Z'));
    expect(kioskErrorCountSince(new Date('2026-10-08T01:00:00Z'), startedAt)).toEqual(new Date('2026-10-08T00:50:00Z'));
  });
});

describe('kiosk network errors must outlast the wait', () => {
  // [受信, 発生, 件数]。2026-12-13 の中継器の再起動で実際に届いた記録(JST)。
  type Row = [received: string, occurred: string | undefined, count: number];
  const at = (time: string) => new Date(`2026-12-13T${time}+09:00`);
  const count = (rows: Row[], now: string, since = new Date(at(now).getTime() - 30 * 60 * 1000)) =>
    sustainedKioskNetworkErrorCount(rows.filter(([received]) => at(received) <= at(now)).map(([received, occurred, n]) => ({
      createdAt: at(received), context: { kind: 'api_network', count: n, occurredAt: occurred && at(occurred).toISOString() }
    })), at(now), since);
  const sessaku: Row[] = [
    ['04:11:29', '04:08:15', 12], ['04:11:29', '04:10:17', 6], ['04:11:31', '04:10:32', 5], ['04:28:42', '04:28:19', 24]
  ];

  it.each<[string, Row[], string]>([
    ['FJV60/80', [['04:06:07', '04:05:31', 4]], '04:06:07'],
    ['StoneBase01', [['04:06:26', '04:06:23', 6], ['04:06:26', '04:06:25', 4]], '04:06:26'],
    ['RoboDrill01', [['04:07:05', '04:06:58', 13]], '04:07:05'],
    ['a lone failure an hour later', [['04:07:03', '04:05:32', 1], ['04:07:05', '04:06:48', 2], ['05:10:15', '05:10:09', 1]], '05:10:15'],
    ['a lone failure just after the wait', [['04:06:07', '04:05:31', 4], ['04:16:10', '04:16:00', 1]], '04:16:10'],
    ['Sessaku-01 right after the restart', sessaku, '04:11:31'],
    ['an old burst delivered late', [['04:06:07', '04:05:31', 4], ['04:21:00', '04:07:10', 9]], '04:21:00']
  ])('stays quiet for %s', (_name, rows, now) => {
    expect(count(rows, now)).toBe(0);
  });
  it('reports Sessaku-01, which kept failing after the restart', () => {
    expect(count(sessaku, '04:28:42')).toBe(24);
  });
  it('reports a steadily failing terminal once the wait is over', () => {
    const rows = Array.from({ length: 15 }, (_, i): Row => {
      const time = `04:${String(i + 10)}:00`;
      return [time, time, 1];
    });
    expect(count(rows, '04:21:00')).toBe(0);
    expect(count(rows, '04:24:00')).toBe(3);
  });
  it('uses the received time when the occurrence time is missing or in the future', () => {
    expect(count([['04:05:00', undefined, 3], ['04:16:00', '09:00:00', 3]], '04:16:00')).toBe(3);
  });
  it('does not count failures from before the deploy or API start grace', () => {
    expect(count(sessaku, '04:28:42', at('04:20:00'))).toBe(0);
  });
});

describe('OS update health policy', () => {
  const context = {
    category: 'os_update_health', action: 'unhealthy', signal: 'os_security_update_failed',
    episodeId: '3d594650-3436-4a9f-bf51-2524200ea34e', observedAt: '2026-10-25T00:00:00Z',
    mode: 'apply', reason: 'apt_update_failed', lastSuccessAt: null
  };
  it.each(['os_security_update_failed', 'os_security_updates_stale'])('makes WARNING decisions for %s with episode fingerprints', (signal) => {
    const entry = { level: 'ERROR' as const, message: 'unsafe raw text', context: { ...context, signal } };
    const type = `os-update-health-${signal}`;
    const decision = resolveTelemetryAlertDecision('pi5-server', entry)!;
    expect(decision).toMatchObject({
      type, severity: AlertSeverity.WARNING, message: `OS更新の異常: pi5-server: ${signal}`,
      source: { service: 'status-agent', clientId: 'pi5-server', category: 'os_update_health' },
      fingerprint: crypto.createHash('sha256').update([type, 'pi5-server', signal, context.episodeId].join(':')).digest('hex'),
      dedupeAcrossAcknowledgedAlerts: true
    });
    expect(resolveTelemetryAlertDecision('pi5-server', { ...entry, context: {
      ...entry.context, episodeId: '217b7ada-788b-47e1-ab92-426c46ee6d18'
    } })?.fingerprint).not.toBe(decision.fingerprint);
    expect(JSON.stringify(decision)).not.toContain('unsafe raw text');
  });
  it('whitelists context and replaces raw messages before persistence', () => {
    const entry = { level: 'WARN' as const, message: 'do-not-store', context: {
      ...context, installed: ['do-not-store'], selected: ['do-not-store'], heldBack: ['do-not-store'], raw: 'do-not-store'
    } };
    expect(sanitizeClientTelemetryLogEntry(entry)).toEqual({
      level: 'WARN', message: 'OS security update unhealthy: os_security_update_failed',
      context: { ...context, observedAt: '2026-10-25T00:00:00.000Z' }
    });
    expect(JSON.stringify(resolveTelemetryAlertDecision('pi4', entry))).not.toContain('do-not-store');
  });
  it.each(['free text', 'bad\n', 'x'.repeat(81), { raw: 'text' }])('drops invalid reason %j', (reason) => {
    expect(sanitizeClientTelemetryLogEntry({ level: 'WARN', message: '', context: { ...context, reason } })?.context).not.toHaveProperty('reason');
  });
  it('keeps timestamps safe and only includes a reason on an active failure', () => {
    const entry = { level: 'WARN' as const, message: '', context: { ...context, signal: 'os_security_updates_stale', lastSuccessAt: 'raw text' } };
    const safe = sanitizeClientTelemetryLogEntry(entry)!;
    expect(safe.context).not.toHaveProperty('reason');
    expect(safe.context?.lastSuccessAt).toBeNull();
    expect(sanitizeClientTelemetryLogEntry({ ...entry, context: { ...entry.context, lastSuccessAt: '2026-10-01T09:00:00+09:00' } })?.context?.lastSuccessAt).toBe('2026-10-01T00:00:00.000Z');
  });
  it.each([
    { signal: 'unknown' }, { episodeId: 'bad' }, { observedAt: 'bad' }, { mode: 'other' }, { action: 'recovery' }
  ])('drops invalid OS context %j', (invalid) => {
    const entry = { level: 'WARN' as const, message: 'raw', context: { ...context, ...invalid } };
    expect(sanitizeClientTelemetryLogEntry(entry)).toBeNull();
    expect(resolveTelemetryAlertDecision('pi4', entry)).toBeNull();
  });
  it('accepts INFO recovery without creating an alert and rejects mismatched levels', () => {
    const recovery = { level: 'INFO' as const, message: 'raw', context: { ...context, action: 'recovery' } };
    expect(sanitizeClientTelemetryLogEntry(recovery)?.context).toMatchObject({ action: 'recovery' });
    expect(sanitizeClientTelemetryLogEntry(recovery)?.context).not.toHaveProperty('reason');
    expect(resolveTelemetryAlertDecision('pi4', recovery)).toBeNull();
    expect(sanitizeClientTelemetryLogEntry({ ...recovery, context })).toBeNull();
    expect(sanitizeClientTelemetryLogEntry({ ...recovery, level: 'ERROR' })).toBeNull();
    expect(sanitizeClientTelemetryLogEntry({ ...recovery, level: 'DEBUG' })).toBeNull();
  });
});

describe('network telemetry is recording only', () => {
  it.each(['network_health', 'kiosk_net_stats'])('never alerts for %s even at ERROR severity', (category) => {
    expect(resolveTelemetryAlertDecision('pi4', { level: 'ERROR', message: 'network failure', context: {
      category, signalDbm: -90, statusPostOk: false, statusPostMs: 99999, failures: 500, count: 500
    } }, 500)).toBeNull();
  });
});
