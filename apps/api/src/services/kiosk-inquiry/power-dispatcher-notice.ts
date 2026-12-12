import fs from 'node:fs/promises';
import path from 'node:path';

import { logger } from '../../lib/logger.js';
import { POWER_ACTIONS_DIR } from '../../lib/power-actions-dir.js';
import { prisma } from '../../lib/prisma.js';

import { deliverSystemNotice } from './system-notice.service.js';

// A request is retired by the dispatcher within 300s (expiry) plus one reboot playbook (up to 300s), so 15 minutes is clearly stuck.
export const POWER_REQUEST_STUCK_MS = 15 * 60 * 1000;
// A failure is a single event that nobody on site can act on, so it is shown for about an hour and then closes by itself.
export const POWER_REQUEST_FAILED_RECENT_MS = 60 * 60 * 1000;
// One thread for the queue; maintenance-facing (system-notice-audience.ts), so it never counts as unread on terminals.
export const POWER_NOTICE_KEY = 'pi5-power:queue';
// While open, a change such as a new backlog after a failure reaches the thread within an hour instead of the default 24h.
const POWER_NOTICE_REPEAT_MS = 60 * 60 * 1000;

type FileTime = (stat: { mtimeMs: number; ctimeMs: number }) => number;
// mv keeps the request's mtime but sets ctime, so the later of the two is when the request reached failed/.
const movedAt: FileTime = (stat) => Math.max(stat.mtimeMs, stat.ctimeMs);

// File names carry device and request ids, so only counts leave this function. null: the directory does not exist.
async function fileAges(dir: string, now: Date, accept: (name: string) => boolean, timeOf: FileTime): Promise<number[] | null> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  const ages: number[] = [];
  for (const name of names.filter(accept)) {
    // A file the dispatcher moved away between readdir and stat is simply no longer waiting.
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (stat?.isFile()) ages.push(now.getTime() - timeOf(stat));
  }
  return ages;
}

export async function evaluatePowerDispatcherNotices(now = new Date(), queueDir = POWER_ACTIONS_DIR, failedTimeOf: FileTime = movedAt): Promise<void> {
  // Same files the dispatcher picks up: top-level *.json only.
  const waiting = await fileAges(queueDir, now, (name) => name.endsWith('.json'), (stat) => stat.mtimeMs);
  if (waiting === null) {
    // The queue is mounted into the API; its absence is a setup fault, not "no requests", so the current state is kept.
    logger.warn({ queueDir }, '[SystemNotice] Pi5 power queue directory is missing');
    return;
  }
  const stuck = waiting.filter((age) => age >= POWER_REQUEST_STUCK_MS).length;
  // failed/ is never pruned and appears with the first failure, so only the last hour of moves counts.
  const failed = ((await fileAges(path.join(queueDir, 'failed'), now, () => true, failedTimeOf)) ?? [])
    .filter((age) => age < POWER_REQUEST_FAILED_RECENT_MS).length;
  const body = [
    ...(stuck > 0 ? [`端末の再起動・電源断の依頼が ${stuck} 件、15分以上処理されていません。`] : []),
    ...(failed > 0 ? [`直近1時間に ${failed} 件が失敗または期限切れになりました。`] : []),
  ].join('\n');
  if (body) {
    await deliverSystemNotice({ key: POWER_NOTICE_KEY, title: 'Pi5 電源の受付', body, state: 'open', repeatMs: POWER_NOTICE_REPEAT_MS }, now);
    return;
  }
  // A failure ageing out is not a recovery, so the thread closes without a message or a new unread mark.
  await prisma.kioskInquiryThread.updateMany({
    where: { kind: 'SYSTEM_NOTICE', noticeKey: POWER_NOTICE_KEY, noticeResolvedAt: null }, data: { noticeResolvedAt: now }
  });
}
