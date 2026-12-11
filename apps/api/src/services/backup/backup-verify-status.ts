import fs from 'node:fs/promises';
import path from 'node:path';

import { resolveAlertsDir } from '../alerts/alerts-config.js';

// Read by kiosk-inquiry/pi5-backup-notice.ts. The names must not start with "alert-" (the alert inbox prefix).
export const BACKUP_VERIFY_STATUS_FILES = {
  monthly: 'backup-status-verify-monthly.json',
  quarterly: 'backup-status-verify-quarterly.json',
} as const;

export type BackupVerifyStatusMode = keyof typeof BACKUP_VERIFY_STATUS_FILES;

export async function writeBackupVerifySuccess(
  mode: BackupVerifyStatusMode,
  now = new Date(),
  alertsDir = resolveAlertsDir(),
): Promise<void> {
  const name = Object.hasOwn(BACKUP_VERIFY_STATUS_FILES, mode) ? BACKUP_VERIFY_STATUS_FILES[mode] : undefined;
  if (!name) return;
  const target = path.join(alertsDir, name);
  const tmp = path.join(alertsDir, `.${name}.${process.pid}.tmp`);
  await fs.writeFile(tmp, JSON.stringify({ contractVersion: 1, lastSuccessAt: now.toISOString() }));
  await fs.rename(tmp, target);
}
