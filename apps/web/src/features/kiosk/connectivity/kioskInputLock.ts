import { useSyncExternalStore } from 'react';

// Phone and viewer screens show their own offline marks and lay out their own top band.
const OWN_OFFLINE_INDICATOR_PREFIXES = ['/kiosk/mobile-placement', '/kiosk/inventory/haizen', '/kiosk/purchase-order-lookup', '/kiosk/viewer'];
export function hasOwnOfflineIndicator(pathname: string) {
  const path = pathname.replace(/\/$/, '');
  return OWN_OFFLINE_INDICATOR_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

let locked = false;
const listeners = new Set<() => void>();

export function isKioskInputLocked() {
  return locked;
}

export function setKioskInputLocked(next: boolean) {
  if (locked === next) return;
  locked = next;
  listeners.forEach((listener) => listener());
}

export function subscribeKioskInputLock(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useKioskInputLocked() {
  return useSyncExternalStore(subscribeKioskInputLock, isKioskInputLocked);
}

// Registered once when this module loads, so it runs before the capture listeners that screens add later.
const GUARD_KEY = '__kioskInputLockKeyGuard';
if (typeof window !== 'undefined' && !(window as unknown as Record<string, unknown>)[GUARD_KEY]) {
  (window as unknown as Record<string, unknown>)[GUARD_KEY] = true;
  const block = (event: Event) => {
    if (!locked) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['keydown', 'keypress', 'keyup']) window.addEventListener(type, block, true);
}
