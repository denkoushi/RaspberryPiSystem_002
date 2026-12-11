import fs from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import { resolveAlertsDir } from '../alerts/alerts-config.js';
import { BACKUP_VERIFY_STATUS_FILES } from '../backup/backup-verify-status.js';

import { deliverSystemNotice } from './system-notice.service.js';

// 24h schedule + up to 8h allowed run time + 4h margin. One missed night opens the notice the following late morning, during working hours.
export const PI5_BACKUP_STALE_MS = 36 * 60 * 60 * 1000;

const statusSchema = z.object({
  contractVersion: z.literal(1),
  lastSuccessAt: z.string().datetime({ offset: true }),
});

const DAY_MS = 24 * 60 * 60 * 1000;

// Verification runs on the first Sunday of each month (gap up to 35 days) and of each quarter (gap up to 98 days).
// The timer stopped firing silently in 2026-03 (#1564), so a missing file is seeded with "now" instead of being skipped.
const SOURCES = [
  { file: 'backup-status-google-drive-dr.json', key: 'pi5-backup:google-drive:stale', title: 'Pi5 バックアップ', body: '夜間のバックアップが36時間以上成功していません。', staleMs: PI5_BACKUP_STALE_MS, seedIfMissing: false },
  { file: 'backup-status-oracle-dr-copy.json', key: 'pi5-backup:oracle:stale', title: 'Pi5 バックアップの写し', body: 'Oracle への写しが36時間以上成功していません。', staleMs: PI5_BACKUP_STALE_MS, seedIfMissing: false },
  { file: BACKUP_VERIFY_STATUS_FILES.monthly, key: 'pi5-backup:verify-monthly:stale', title: 'Pi5 バックアップの検証', body: '月次のバックアップ検証が40日以上成功していません。', staleMs: 40 * DAY_MS, seedIfMissing: true },
  { file: BACKUP_VERIFY_STATUS_FILES.quarterly, key: 'pi5-backup:verify-quarterly:stale', title: 'Pi5 バックアップの検証', body: '四半期のバックアップ検証が100日以上成功していません。', staleMs: 100 * DAY_MS, seedIfMissing: true },
] as const;

const seedStatusFile = async (filePath: string, now: Date): Promise<void> => {
  try {
    await fs.writeFile(filePath, JSON.stringify({ contractVersion: 1, lastSuccessAt: now.toISOString() }), { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
};

export async function evaluatePi5BackupNotices(
  now = new Date(),
  alertsDir = resolveAlertsDir(),
): Promise<void> {
  for (const { file, key, title, body, staleMs, seedIfMissing } of SOURCES) {
    try {
      let raw: string;
      try {
        raw = await fs.readFile(path.join(alertsDir, file), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        if (seedIfMissing) await seedStatusFile(path.join(alertsDir, file), now);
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
