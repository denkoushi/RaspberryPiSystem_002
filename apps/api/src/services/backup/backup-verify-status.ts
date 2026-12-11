import fs from 'node:fs/promises';
import path from 'node:path';

import { writeJsonFileAtomic } from '../../lib/write-json-file-atomic.js';
import { resolveAlertsDir } from '../alerts/alerts-config.js';

// Read by kiosk-inquiry/pi5-backup-notice.ts. The names must not start with "alert-" (the alert inbox prefix).
export const BACKUP_VERIFY_STATUS_FILES = {
  monthly: 'backup-status-verify-monthly.json',
  quarterly: 'backup-status-verify-quarterly.json',
} as const;

export type BackupVerifyStatusMode = keyof typeof BACKUP_VERIFY_STATUS_FILES;

const backupStatus = (now: Date) => ({ contractVersion: 1, lastSuccessAt: now.toISOString() });

export async function writeBackupVerifySuccess(
  mode: BackupVerifyStatusMode,
  now = new Date(),
  alertsDir = resolveAlertsDir(),
): Promise<void> {
  const name = Object.hasOwn(BACKUP_VERIFY_STATUS_FILES, mode) ? BACKUP_VERIFY_STATUS_FILES[mode] : undefined;
  if (!name) return;
  await writeJsonFileAtomic(path.join(alertsDir, name), backupStatus(now));
}

// Creates the status file with "now" only when it does not exist yet.
export async function seedBackupStatusFile(filePath: string, now: Date): Promise<void> {
  try {
    await fs.writeFile(filePath, JSON.stringify(backupStatus(now)), { flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
}
