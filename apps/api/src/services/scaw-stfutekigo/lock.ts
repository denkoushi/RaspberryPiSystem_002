import type { Prisma } from '@prisma/client';

import { lockByTextKey } from '../../lib/advisory-lock.js';

/** Serialize full-snapshot projections across API processes. */
export async function acquireScawStfutekigoSnapshotLock(tx: Pick<Prisma.TransactionClient, '$executeRaw'>): Promise<void> {
  await lockByTextKey(tx, 'scaw-stfutekigo-snapshot');
}
