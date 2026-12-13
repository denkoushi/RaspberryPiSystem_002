import { describe, expect, it, vi } from 'vitest';

import { emitAuditEvent, withAuditFailure } from '../audit-log.js';

const makeLogger = () => ({ info: vi.fn(), warn: vi.fn() });

describe('emitAuditEvent', () => {
  it('logs success at info as an audit_event', () => {
    const logger = makeLogger();
    emitAuditEvent(logger, {
      action: 'auth.login',
      outcome: 'success',
      actor: { userId: 'u1', username: 'admin', ip: '127.0.0.1' },
      resource: { type: 'user', id: 'u1' }
    });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'audit_event',
        audit: expect.objectContaining({ action: 'auth.login', outcome: 'success', resource: { type: 'user', id: 'u1' } })
      }),
      'audit_event'
    );
  });

  it('logs failure at warn with reason', () => {
    const logger = makeLogger();
    emitAuditEvent(logger, { action: 'auth.login', outcome: 'failure', reason: 'bad_credentials', resource: { type: 'session' } });
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls[0][0]).toMatchObject({ audit: { outcome: 'failure', reason: 'bad_credentials', actor: {} } });
  });

  it('redacts secret-looking metadata keys at any depth and truncates long strings', () => {
    const logger = makeLogger();
    emitAuditEvent(logger, {
      action: 'x',
      outcome: 'success',
      resource: { type: 't' },
      metadata: { password: 'p', nested: { refreshToken: 'r', apiKey: 'k', ok: 1 }, list: [{ secret: 's' }], long: 'a'.repeat(400) }
    });
    const metadata = logger.info.mock.calls[0][0].audit.metadata;
    expect(metadata.password).toBe('[REDACTED]');
    expect(metadata.nested).toEqual({ refreshToken: '[REDACTED]', apiKey: '[REDACTED]', ok: 1 });
    expect(metadata.list).toEqual([{ secret: '[REDACTED]' }]);
    expect(metadata.long.length).toBeLessThan(400);
  });
});

describe('withAuditFailure', () => {
  it('returns the result without logging on success', async () => {
    const logger = makeLogger();
    await expect(withAuditFailure(logger, { action: 'a', resource: { type: 't' } }, async () => 42)).resolves.toBe(42);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('logs a failure event and rethrows the original error', async () => {
    const logger = makeLogger();
    const error = Object.assign(new Error('nope'), { statusCode: 401, code: 'AUTH_X' });
    await expect(withAuditFailure(logger, { action: 'a', resource: { type: 't' }, metadata: { k: 1 } }, async () => { throw error; })).rejects.toBe(error);
    expect(logger.warn.mock.calls[0][0]).toMatchObject({
      audit: { outcome: 'failure', reason: 'AUTH_X', metadata: { k: 1, statusCode: 401 } }
    });
  });

  it('never records the raw error message as the failure reason', async () => {
    const logger = makeLogger();
    await expect(withAuditFailure(logger, { action: 'a', resource: { type: 't' } }, async () => { throw new Error('password=secret123'); })).rejects.toThrow();
    await expect(withAuditFailure(logger, { action: 'a', resource: { type: 't' } }, async () => { throw new TypeError('token=abc'); })).rejects.toThrow();
    const reasons = logger.warn.mock.calls.map((c) => (c[0] as { audit: { reason: string } }).audit.reason);
    expect(reasons).toEqual(['UNKNOWN_ERROR', 'TypeError']);
  });
});
