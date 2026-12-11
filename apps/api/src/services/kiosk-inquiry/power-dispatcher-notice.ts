import fs from 'node:fs/promises';
import path from 'node:path';

import { DAY_MS } from '../../lib/jst-date.js';
import { POWER_ACTIONS_DIR } from '../../lib/power-actions-dir.js';

import { deliverSystemNotice } from './system-notice.service.js';

// A request is retired by the dispatcher within 300s (expiry) plus one reboot playbook (up to 300s), so 15 minutes is clearly stuck.
export const POWER_REQUEST_STUCK_MS = 15 * 60 * 1000;

// File names carry device and request ids, so only counts leave this function.
async function fileAges(dir: string, now: Date, accept: (name: string) => boolean): Promise<number[]> {
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const ages: number[] = [];
  for (const name of names.filter(accept)) {
    const stat = await fs.stat(path.join(dir, name)).catch(() => null);
    if (stat?.isFile()) ages.push(now.getTime() - stat.mtimeMs);
  }
  return ages;
}

export async function evaluatePowerDispatcherNotices(now = new Date(), queueDir = POWER_ACTIONS_DIR): Promise<void> {
  // Same files the dispatcher picks up: top-level *.json only.
  const stuck = (await fileAges(queueDir, now, (name) => name.endsWith('.json'))).filter((age) => age >= POWER_REQUEST_STUCK_MS).length;
  await deliverSystemNotice({ key: 'pi5-power:stuck', title: 'Pi5 電源の受付',
    body: `端末の再起動・電源断の依頼が ${stuck} 件、15分以上処理されていません。`, state: stuck > 0 ? 'open' : 'recovered' }, now);
  // failed/ is never pruned; mv keeps the request's mtime, so the last day of requests decides the state.
  const failed = (await fileAges(path.join(queueDir, 'failed'), now, () => true)).filter((age) => age < DAY_MS).length;
  await deliverSystemNotice({ key: 'pi5-power:failed', title: 'Pi5 電源の受付',
    body: `端末の再起動・電源断の依頼が ${failed} 件、失敗または期限切れになりました。`, state: failed > 0 ? 'open' : 'recovered' }, now);
}
