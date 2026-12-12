import fs from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { DAY_MS } from '../../lib/jst-date.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { resolveAlertsDir } from '../alerts/alerts-config.js';
import { BACKUP_VERIFY_STATUS_FILES, seedBackupStatusFile } from '../backup/backup-verify-status.js';

import { deliverSystemNotice } from './system-notice.service.js';

// 24h schedule + up to 8h allowed run time + 4h margin. One missed night opens the notice the following late morning, during working hours.
export const PI5_BACKUP_STALE_MS = 36 * 60 * 60 * 1000;

const statusSchema = z.object({
  contractVersion: z.literal(1),
  lastSuccessAt: z.string().datetime({ offset: true }),
});

// Verification runs on the first Sunday of each month (gap up to 35 days) and of each quarter (gap up to 98 days).
// The timer stopped firing silently in 2026-03 (#1564), so a missing file is seeded with "now" instead of being skipped.
const SOURCES = [
  { file: 'backup-status-google-drive-dr.json', key: 'pi5-backup:google-drive:stale', title: 'Pi5 バックアップ', body: '夜間のバックアップが36時間以上成功していません。', staleMs: PI5_BACKUP_STALE_MS, seedIfMissing: false, failureType: 'storage-backup-google-drive-dr-failed' },
  { file: 'backup-status-oracle-dr-copy.json', key: 'pi5-backup:oracle:stale', title: 'Pi5 バックアップの写し', body: 'Oracle への写しが36時間以上成功していません。', staleMs: PI5_BACKUP_STALE_MS, seedIfMissing: false, failureType: 'storage-backup-oracle-dr-copy-failed' },
  { file: BACKUP_VERIFY_STATUS_FILES.monthly, key: 'pi5-backup:verify-monthly:stale', title: 'Pi5 バックアップの検証', body: '月次のバックアップ検証が40日以上成功していません。', staleMs: 40 * DAY_MS, seedIfMissing: true, failureType: null },
  { file: BACKUP_VERIFY_STATUS_FILES.quarterly, key: 'pi5-backup:verify-quarterly:stale', title: 'Pi5 バックアップの検証', body: '四半期のバックアップ検証が100日以上成功していません。', staleMs: 100 * DAY_MS, seedIfMissing: true, failureType: null },
] as const;

export async function evaluatePi5BackupNotices(
  now = new Date(),
  alertsDir = resolveAlertsDir(),
): Promise<void> {
  for (const { file, key, title, body, staleMs, seedIfMissing, failureType } of SOURCES) {
    try {
      let raw: string;
      try {
        raw = await fs.readFile(path.join(alertsDir, file), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        if (seedIfMissing) await seedBackupStatusFile(path.join(alertsDir, file), now);
        // No status file means it never succeeded. The immediate failure notice is maintenance-facing, so a failure that
        // keeps coming without any success must still reach people here. Without failures the backup is not set up yet.
        if (failureType && await prisma.alert.findFirst({ where: { type: failureType, timestamp: { gt: new Date(now.getTime() - staleMs) } }, select: { id: true } })) {
          await deliverSystemNotice({ key, title, body: body.replace('36時間以上成功していません', '一度も成功していません'), state: 'open' }, now);
        }
        continue;
      }
      const result = statusSchema.safeParse(JSON.parse(raw));
      if (!result.success) {
        logger.warn({ file }, '[SystemNotice] Invalid Pi5 backup status file');
        continue;
      }
      const age = now.getTime() - new Date(result.data.lastSuccessAt).getTime();
      await deliverSystemNotice({ key, title, body, state: age >= staleMs ? 'open' : 'recovered' }, now);
    } catch (err) {
      logger.warn({ err, file }, '[SystemNotice] Pi5 backup status evaluation failed');
    }
  }
}
