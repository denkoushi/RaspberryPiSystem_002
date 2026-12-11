import fs from 'node:fs/promises';
import path from 'node:path';

import { logger } from '../../lib/logger.js';
import { isAlertFileName, loadAlertsDispatcherConfig } from '../alerts/alerts-config.js';

import { deliverSystemNotice } from './system-notice.service.js';

// Writers may still be filling a file; only judge files that have been quiet this long.
export const ALERTS_INBOX_SETTLE_MS = 10 * 60 * 1000;
export const ALERTS_INBOX_UNPARSEABLE_KEY = 'alerts-inbox:unparseable';

// Parse result per file, reused while name, size and mtime stay the same. The notice state is still derived from the directory on every run.
const parseCache = new Map<string, { size: number; mtimeMs: number; broken: boolean }>();

async function isBroken(filePath: string, size: number, mtimeMs: number): Promise<boolean> {
  const cached = parseCache.get(filePath);
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return cached.broken;
  let broken = false;
  try {
    JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw err;
    broken = true;
  }
  parseCache.set(filePath, { size, mtimeMs, broken });
  return broken;
}

// Defaults to the inbox the ingestor reads, including an alertsDir set in ALERTS_CONFIG_PATH.
export async function evaluateAlertsInboxNotice(now = new Date(), inboxDir?: string): Promise<void> {
  try {
    const alertsDir = inboxDir ?? (await loadAlertsDispatcherConfig()).alertsDir;
    let names: string[];
    try {
      names = (await fs.readdir(alertsDir)).filter(isAlertFileName);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
    const seen = new Set<string>();
    let broken = 0;
    for (const name of names) {
      const filePath = path.join(alertsDir, name);
      seen.add(filePath);
      try {
        // lstat like the inbox cleanup: a link is not an inbox file.
        const stat = await fs.lstat(filePath);
        if (!stat.isFile() || stat.size === 0 || now.getTime() - stat.mtimeMs < ALERTS_INBOX_SETTLE_MS) continue;
        if (await isBroken(filePath, stat.size, stat.mtimeMs)) broken++;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    for (const filePath of parseCache.keys()) if (!seen.has(filePath)) parseCache.delete(filePath);
    await deliverSystemNotice({
      key: ALERTS_INBOX_UNPARSEABLE_KEY,
      title: '通知の受付箱',
      body: `読めない通知ファイルが ${broken} 件あり、その通知は届いていません。`,
      state: broken > 0 ? 'open' : 'recovered',
    }, now);
  } catch (err) {
    logger.warn({ err }, '[SystemNotice] Alerts inbox evaluation failed');
  }
}
