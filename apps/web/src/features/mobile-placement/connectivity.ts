import { isAxiosError } from 'axios';
import { useSyncExternalStore } from 'react';

import { api } from '../../api/http';

export const MOBILE_REQUEST_TIMEOUT_MS = 3000;
let unreachable = false;
let recoveryTimer: ReturnType<typeof setInterval> | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

/** An HTTP error still proves that the server can be reached. */
export const serverAnswered = (error: unknown) => isAxiosError(error) && error.response !== undefined;

function stopRecovery() {
  clearInterval(recoveryTimer);
  recoveryTimer = undefined;
}

async function probeServer({ requested = false } = {}) {
  if (!unreachable || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  // The phone syncs only on Wi-Fi; over mobile data, probe only when the worker asks for it.
  if (!requested && !isOnWifiOrEthernet()) return;
  const timer = recoveryTimer;
  try {
    await api.get('/kiosk/mobile-local-data/versions', {
      kioskTelemetry: 'background', timeout: MOBILE_REQUEST_TIMEOUT_MS, validateStatus: () => true
    });
    if (recoveryTimer === timer) reportMobileNetworkSuccess();
  } catch (error) {
    if (recoveryTimer === timer && serverAnswered(error)) reportMobileNetworkSuccess();
  }
}

/** The worker pressed 再読込: check the server now instead of waiting for the next automatic probe. */
export const retryMobileServer = () => probeServer({ requested: true });

function startRecovery() {
  if (recoveryTimer !== undefined) return;
  recoveryTimer = setInterval(() => { void probeServer(); }, 15_000);
}

export function canUseMobileNetwork() {
  return (typeof navigator === 'undefined' || navigator.onLine !== false) && !unreachable;
}

export function isMobileServerUnreachable() { return unreachable; }

export type MobileConnection = EventTarget & { type?: string };
export const mobileConnection = () => typeof navigator === 'undefined' ? undefined
  : (navigator as Navigator & { connection?: MobileConnection }).connection;

export function isOnWifiOrEthernet() {
  const type = mobileConnection()?.type;
  return type === 'wifi' || type === 'ethernet';
}

export function reportMobileNetworkSuccess() {
  if (!unreachable) return;
  unreachable = false;
  stopRecovery();
  notify();
}

export function resetMobileConnectivityForTests() {
  stopRecovery();
  unreachable = false;
}

export function subscribeMobileConnectivity(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    // Back on Wi-Fi: Tailscale may still be off, so clear only after the server answers.
    if (unreachable && isOnWifiOrEthernet()) { void probeServer(); return; }
    unreachable = false; stopRecovery(); notify();
  });
  window.addEventListener('offline', notify);
}

export function useMobileConnectivity() {
  return useSyncExternalStore(subscribeMobileConnectivity, canUseMobileNetwork, () => true);
}

/** Bound each mobile request locally; never change the shared QueryClient's onlineManager. */
export async function mobileRequest<T>(request: () => Promise<T>, { timeoutMs = MOBILE_REQUEST_TIMEOUT_MS } = {}): Promise<T> {
  if (!canUseMobileNetwork()) throw new Error('Mobile network unavailable offline');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // A late response still proves reachability, but cannot overwrite the caller's fallback.
    const response = Promise.resolve().then(request).then((value) => {
      reportMobileNetworkSuccess();
      return value;
    }, (error: unknown) => {
      if (serverAnswered(error)) reportMobileNetworkSuccess();
      throw error;
    });
    return await Promise.race([
      response,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Mobile request timed out')), timeoutMs);
      })
    ]);
  } catch (error) {
    // HTTP errors reached the server; preserve existing needs-check and retry behavior.
    if (!serverAnswered(error)) {
      unreachable = true;
      startRecovery();
      notify();
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Tailscale keeps navigator.onLine true after Wi-Fi drops; the link type turns 'none' or 'unknown' at once. */
export function hasLocalLink() {
  const type = mobileConnection()?.type;
  return type !== 'none' && type !== 'unknown';
}

/** Skips a request only when the device surely has no link; 'unknown' still tries, and a short timeout ends it. */
export function isLocalLinkOffline() {
  return (typeof navigator !== 'undefined' && navigator.onLine === false) || mobileConnection()?.type === 'none';
}

function subscribeLocalLink(listener: () => void) {
  const connection = mobileConnection();
  connection?.addEventListener('change', listener);
  return () => { connection?.removeEventListener('change', listener); };
}

/** For a status display only: also offline when the device has no Wi-Fi or wired link. */
export function useMobileLinkStatus() {
  const reachable = useMobileConnectivity();
  const linked = useSyncExternalStore(subscribeLocalLink, hasLocalLink, () => true);
  return reachable && linked;
}
