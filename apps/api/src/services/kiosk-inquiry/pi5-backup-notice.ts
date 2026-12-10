import fs from 'node:fs/promises';
import path from 'node:path';

import { z } from 'zod';

import { logger } from '../../lib/logger.js';
import { resolveAlertsDir } from '../alerts/alerts-config.js';

import { deliverSystemNotice } from './system-notice.service.js';

// 24h schedule + up to 8h allowed run time + 4h margin. One missed night opens the notice the following late morning, during working hours.
export const PI5_BACKUP_STALE_MS = 36 * 60 * 60 * 1000;

const statusSchema = z.object({
  contractVersion: z.literal(1),
  lastSuccessAt: z.string().datetime({ offset: true }),
});

const SOURCES = [
  { file: 'backup-status-google-drive-dr.json', key: 'pi5-backup:google-drive:stale', title: 'Pi5 バックアップ', body: '夜間のバックアップが36時間以上成功していません。' },
  { file: 'backup-status-oracle-dr-copy.json', key: 'pi5-backup:oracle:stale', title: 'Pi5 バックアップの写し', body: 'Oracle への写しが36時間以上成功していません。' },
] as const;

export async function evaluatePi5BackupNotices(
  now = new Date(),
  alertsDir = resolveAlertsDir(),
): Promise<void> {
  for (const { file, key, title, body } of SOURCES) {
    try {
      let raw: string;
      try {
        raw = await fs.readFile(path.join(alertsDir, file), 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw err;
      }
      const result = statusSchema.safeParse(JSON.parse(raw));
      if (!result.success) {
        logger.warn({ file }, '[SystemNotice] Invalid Pi5 backup status file');
        continue;
      }
      const age = now.getTime() - new Date(result.data.lastSuccessAt).getTime();
      await deliverSystemNotice({ key, title, body, state: age >= PI5_BACKUP_STALE_MS ? 'open' : 'recovered' }, now);
    } catch (err) {
      logger.warn({ err, file }, '[SystemNotice] Pi5 backup status evaluation failed');
    }
  }
}
