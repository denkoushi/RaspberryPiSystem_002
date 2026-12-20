const key = 'kiosk.photo-borrow.outbox.has-records';
const listeners = new Set<() => void>();
let fallback: boolean | undefined;

export function hasStoredPhotoBorrowOutboxRecords() {
  if (fallback !== undefined) return fallback;
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

export function setStoredPhotoBorrowOutboxRecords(hasRecords: boolean) {
  const previous = hasStoredPhotoBorrowOutboxRecords();
  try {
    if (hasRecords) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
    fallback = undefined;
  } catch {
    // Keep replay active in this tab even if storage writes are blocked.
    fallback = hasRecords;
  }
  if (previous !== hasRecords) listeners.forEach(listener => listener());
}

export function subscribePhotoBorrowOutboxPresence(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
