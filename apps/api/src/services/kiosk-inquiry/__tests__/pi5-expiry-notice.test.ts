import { X509Certificate } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: vi.fn() }));
vi.mock('../../../lib/logger.js', () => ({ logger: { warn: vi.fn() } }));

import { evaluatePi5ExpiryNotices } from '../pi5-expiry-notice.js';
import { deliverSystemNotice } from '../system-notice.service.js';

const fixture = new URL('../../../../../../infrastructure/ansible/files/distrusted-intermediates/emudhra-ev-tls-ca-g3b.pem', import.meta.url);
const windowMs = 30 * 24 * 60 * 60 * 1000;
let dir: string;
let cert: string;

beforeEach(async () => {
  vi.clearAllMocks();
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi5-expiry-notice-'));
  cert = path.join(dir, 'cert.pem');
});
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });

describe('Pi5 expiry notices', () => {
  it.each([
    [windowMs + 1, 'recovered'],
    [windowMs, 'open'],
    [0, 'open'],
    [-1, 'open'],
  ])('checks the certificate with %i ms left', async (remaining, state) => {
    const pem = await fs.readFile(fixture);
    await fs.writeFile(cert, pem);
    const expires = new Date(new X509Certificate(pem).validTo);
    const now = new Date(expires.getTime() - remaining);
    await evaluatePi5ExpiryNotices(now, cert, dir);
    expect(deliverSystemNotice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      key: 'pi5:https:certificate-expiry',
      state,
      body: expect.stringContaining(remaining <= 0 ? '期限切れ' : '30日以内'),
    }), now);
  });

  it.each([[99, 'open'], [149, 'open'], [150, 'recovered']])('checks quota with %i bytes free', async (freeBytes, state) => {
    await fs.writeFile(cert, 'invalid PEM');
    await fs.writeFile(path.join(dir, 'backup-capacity-google-drive-dr.json'),
      JSON.stringify({ contractVersion: 1, freeBytes, minimumFreeBytes: 100 }));
    const now = new Date('2026-12-11T00:00:00Z');
    await evaluatePi5ExpiryNotices(now, cert, dir);
    expect(deliverSystemNotice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      key: 'pi5-backup:google-drive:capacity', state,
    }), now);
  });

  it('keeps the prior notice state when measurements are unavailable', async () => {
    await fs.writeFile(path.join(dir, 'backup-capacity-google-drive-dr.json'),
      JSON.stringify({ contractVersion: 1, minimumFreeBytes: 100 }));
    await evaluatePi5ExpiryNotices(new Date('2026-12-11T00:00:00Z'), cert, dir);
    expect(deliverSystemNotice).not.toHaveBeenCalled();
  });
});
