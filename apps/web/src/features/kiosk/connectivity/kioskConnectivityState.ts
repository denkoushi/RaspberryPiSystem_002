let offline = false;
const listeners = new Set<() => void>();

export function isKioskOffline() {
  return offline;
}

export function setKioskOffline(next: boolean) {
  if (offline === next) return;
  offline = next;
  listeners.forEach(listener => listener());
}

export function subscribeKioskOffline(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
