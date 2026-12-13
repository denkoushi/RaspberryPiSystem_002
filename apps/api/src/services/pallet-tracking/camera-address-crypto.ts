import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

import { env } from '../../config/env.js';

const HKDF_INFO = 'pallet-camera-address-v1';

/** 住所の暗号化鍵。PALLET_CAMERA_SECRET_KEY(base64 32 バイト)があればそれ、無ければ JWT_ACCESS_SECRET から導出する。 */
export function resolveAddressKey(secretKey: string | undefined, jwtSecret: string): Buffer {
  if (secretKey) {
    const key = Buffer.from(secretKey, 'base64');
    if (key.length !== 32) throw new Error('PALLET_CAMERA_SECRET_KEY must be 32 bytes in base64');
    return key;
  }
  return Buffer.from(hkdfSync('sha256', jwtSecret, Buffer.alloc(0), HKDF_INFO, 32));
}

const defaultKey = () => resolveAddressKey(env.PALLET_CAMERA_SECRET_KEY, env.JWT_ACCESS_SECRET);

/** base64(iv 12 | tag 16 | 暗号文)。 */
export function encryptCameraAddress(address: string, key: Buffer = defaultKey()): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(address, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** 読めないときは null(理由や中身は出さない)。 */
export function decryptCameraAddress(ciphertext: string, key?: Buffer): string | null {
  try {
    const raw = Buffer.from(ciphertext, 'base64');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', key ?? defaultKey(), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}
