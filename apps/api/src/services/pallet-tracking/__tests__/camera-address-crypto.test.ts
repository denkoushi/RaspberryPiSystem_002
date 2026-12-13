import { randomBytes } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env.js', () => ({ env: { JWT_ACCESS_SECRET: 'unit-test-secret', PALLET_CAMERA_SECRET_KEY: undefined } }));

import { decryptCameraAddress, encryptCameraAddress, resolveAddressKey } from '../camera-address-crypto.js';

describe('camera address crypto', () => {
  it('round-trips with the derived key', () => {
    const cipher = encryptCameraAddress('rtsp://user:pw@192.168.0.5/live');
    expect(cipher).not.toContain('192.168');
    expect(decryptCameraAddress(cipher)).toBe('rtsp://user:pw@192.168.0.5/live');
  });
  it('uses the explicit key when given and rejects a wrong length', () => {
    const key = randomBytes(32);
    expect(resolveAddressKey(key.toString('base64'), 'x').equals(key)).toBe(true);
    expect(() => resolveAddressKey('c2hvcnQ=', 'x')).toThrow();
    expect(decryptCameraAddress(encryptCameraAddress('http://cam/a.jpg', key), key)).toBe('http://cam/a.jpg');
  });
  it('returns null when tampered or the key differs', () => {
    const cipher = Buffer.from(encryptCameraAddress('http://cam/a.jpg'), 'base64');
    cipher[cipher.length - 1] ^= 1;
    expect(decryptCameraAddress(cipher.toString('base64'))).toBeNull();
    expect(decryptCameraAddress(encryptCameraAddress('a', randomBytes(32)))).toBeNull();
    expect(decryptCameraAddress('not base64 at all')).toBeNull();
  });
});
