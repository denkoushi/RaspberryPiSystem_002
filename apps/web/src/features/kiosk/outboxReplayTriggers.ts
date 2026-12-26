import { isKioskOffline, subscribeKioskOffline } from './connectivity/kioskConnectivityState';

const REPLAY_INTERVAL_MS = 30_000;

/** Flushes an outbox now, when the kiosk comes back online, and every 30 seconds. Returns the function that stops it. */
export function startOutboxReplayTriggers(flush: () => void) {
  let wasOffline = isKioskOffline();
  const unsubscribe = subscribeKioskOffline(() => {
    const offline = isKioskOffline();
    if (wasOffline && !offline) flush();
    wasOffline = offline;
  });
  flush();
  const timer = window.setInterval(flush, REPLAY_INTERVAL_MS);
  window.addEventListener('online', flush);
  return () => {
    unsubscribe();
    window.clearInterval(timer);
    window.removeEventListener('online', flush);
  };
}
