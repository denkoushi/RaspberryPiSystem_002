import { useEffect, useSyncExternalStore } from 'react';

import { getResolvedClientKey } from '../../../../api/client';
import { isKioskOffline } from '../../connectivity/kioskConnectivityState';
import { startOutboxReplayTriggers } from '../../outboxReplayTriggers';

import { hasStoredPlanningBoardOutboxRecords, subscribePlanningBoardOutboxPresence } from './planningBoardOutboxPresence';

import type { createPlanningBoardOutbox } from './planningBoardOutbox';

type Store = ReturnType<typeof createPlanningBoardOutbox>;

/** Sends the saved planning board edits while the operator is on another kiosk screen. */
export function usePlanningBoardOutboxReplay(offBoardScreen: boolean, deployConfirmed: boolean) {
  const hasStoredRecords = useSyncExternalStore(subscribePlanningBoardOutboxPresence, hasStoredPlanningBoardOutboxRecords);
  const active = hasStoredRecords && offBoardScreen && deployConfirmed;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let store: Store | undefined;
    let running: Promise<void> | undefined;
    const identity = getResolvedClientKey();
    const current = () => !stopped && !isKioskOffline() && identity === getResolvedClientKey();
    const run = async () => {
      if (!store) {
        // Load the outbox only once there is something to send.
        const [{ createPlanningBoardOutbox }, { readSendRights, sendPlanningBoardOperation }, { partition }] = await Promise.all([
          import('./planningBoardOutbox'), import('./planningBoardOutboxSender'), import('./planningBoardSnapshotStore')]);
        const device = await partition(identity);
        if (!device || stopped) return;
        store = createPlanningBoardOutbox(device.devicePartition, {
          current, send: sendPlanningBoardOperation, syncClock: true, changed: () => undefined,
          canSend: async op => current() && (await readSendRights(op, op.siteKey)).allowed && current()
        });
      }
      await store.replay();
    };
    const flush = () => {
      if (running || !current()) return;
      running = run().catch(error => console.warn('Planning board background replay failed', error)).finally(() => { running = undefined; });
    };
    const stop = startOutboxReplayTriggers(flush);
    return () => {
      stopped = true;
      stop();
      // Let a send in progress settle before closing the database.
      void Promise.resolve(running).then(() => store?.close()).catch(() => undefined);
    };
  }, [active]);
}
