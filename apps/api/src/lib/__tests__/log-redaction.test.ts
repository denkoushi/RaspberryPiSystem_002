import { describe, expect, it } from 'vitest';
import pino from 'pino';
import { PINO_REDACT_OPTIONS } from '../log-redaction.js';

function capture(obj: Record<string, unknown>): Record<string, any> {
  let out = '';
  const logger = pino({ redact: PINO_REDACT_OPTIONS }, { write: (s: string) => { out += s; } });
  logger.info(obj, 'test');
  return JSON.parse(out);
}

describe('PINO_REDACT_OPTIONS', () => {
  it('redacts sensitive headers in req.headers and headers', () => {
    const out = capture({
      req: { headers: { authorization: 'a', cookie: 'c', 'x-client-key': 'k', 'x-deploy-control-token': 't', 'user-agent': 'ua' } },
      headers: { 'set-cookie': 's', authorization: 'a' }
    });
    expect(out.req.headers.authorization).toBe('[REDACTED]');
    expect(out.req.headers.cookie).toBe('[REDACTED]');
    expect(out.req.headers['x-client-key']).toBe('[REDACTED]');
    expect(out.req.headers['x-deploy-control-token']).toBe('[REDACTED]');
    expect(out.req.headers['user-agent']).toBe('ua');
    expect(out.headers['set-cookie']).toBe('[REDACTED]');
    expect(out.headers.authorization).toBe('[REDACTED]');
  });

  it('redacts secret keys at top level and nested', () => {
    const out = capture({
      password: 'p', token: 't', accessToken: 'a', refreshToken: 'r', secret: 's', apiKey: 'k', clientKey: 'c',
      body: { password: 'p', clientKey: 'c' }, user: { name: 'n' }
    });
    for (const k of ['password', 'token', 'accessToken', 'refreshToken', 'secret', 'apiKey', 'clientKey']) {
      expect(out[k]).toBe('[REDACTED]');
    }
    expect(out.body.password).toBe('[REDACTED]');
    expect(out.body.clientKey).toBe('[REDACTED]');
    expect(out.user.name).toBe('n');
  });
});
