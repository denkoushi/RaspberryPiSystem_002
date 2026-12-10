import { X509Certificate } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import { resolveAlertsDir } from '../alerts/alerts-config.js';

import { deliverSystemNotice } from './system-notice.service.js';

const CERT_NOTICE_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const GIB = 1024 ** 3;
// Warn while one more night of growth still fits, not after the backup has stopped.
const CAPACITY_WARN_RATIO = 1.5;
const capacitySchema = z.object({
  contractVersion: z.literal(1),
  freeBytes: z.number().int().nonnegative(),
  minimumFreeBytes: z.number().int().positive(),
});

export async function evaluatePi5ExpiryNotices(
  now: Date,
  certificatePath = '/app/host/certs/cert.pem',
  alertsDir = resolveAlertsDir(),
): Promise<void> {
  try {
    const certificate = new X509Certificate(await fs.readFile(certificatePath));
    const expiresAt = new Date(certificate.validTo);
    if (Number.isNaN(expiresAt.getTime())) throw new Error('Invalid certificate expiry date');
    const remainingMs = expiresAt.getTime() - now.getTime();
    const deadline = expiresAt.toLocaleDateString('ja-JP', { timeZone: 'Asia/Tokyo' });
    await deliverSystemNotice({
      key: 'pi5:https:certificate-expiry',
      title: 'Pi5 HTTPS 証明書',
      body: remainingMs <= 0
        ? `HTTPS 証明書は期限切れです（終了日 ${deadline}）。`
        : `HTTPS 証明書の有効期限が30日以内です（終了日 ${deadline}）。`,
      state: remainingMs <= CERT_NOTICE_WINDOW_MS ? 'open' : 'recovered',
    }, now);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn({ err }, '[SystemNotice] Pi5 HTTPS certificate evaluation failed');
    }
  }

  try {
    const raw = await fs.readFile(path.join(alertsDir, 'backup-capacity-google-drive-dr.json'), 'utf8');
    const { freeBytes, minimumFreeBytes } = capacitySchema.parse(JSON.parse(raw));
    await deliverSystemNotice({
      key: 'pi5-backup:google-drive:capacity',
      title: 'Pi5 Google Drive 空き容量',
      body: `退避先の空き容量が少なくなっています（${(freeBytes / GIB).toFixed(1)} GiB）。夜間バックアップには予備容量を含め ${(minimumFreeBytes / GIB).toFixed(1)} GiB が必要です。`,
      state: freeBytes < minimumFreeBytes * CAPACITY_WARN_RATIO ? 'open' : 'recovered',
    }, now);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn({ err }, '[SystemNotice] Pi5 Google Drive capacity evaluation failed');
    }
  }
}
