import { createHash, webcrypto } from 'node:crypto';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import workerSource from '../../../../public/kiosk-offline-sw.js?raw';

let clientKey = 'terminal-1';
vi.mock('../../../api/http', () => ({ getResolvedClientKey: () => clientKey }));

const origin = window.location.origin;
let register: ReturnType<typeof vi.fn>;
let getRegistrations: ReturnType<typeof vi.fn>;
let unregisterPhone: ReturnType<typeof vi.fn>;
let unregisterKiosk: ReturnType<typeof vi.fn>;

beforeEach(() => {
  clientKey = 'terminal-1';
  vi.stubGlobal('crypto', webcrypto);
  vi.resetModules();
  vi.stubEnv('DEV', false);
  localStorage.clear();
  register = vi.fn().mockResolvedValue({});
  unregisterPhone = vi.fn().mockResolvedValue(true);
  unregisterKiosk = vi.fn().mockResolvedValue(true);
  getRegistrations = vi.fn().mockResolvedValue([
    { scope: `${origin}/kiosk/`, unregister: unregisterPhone },
    { scope: `${origin}/kiosk`, unregister: unregisterKiosk }
  ]);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { serviceWorker: { register, getRegistrations } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const flush = async () => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };
const setFlag = (value: string) => localStorage.setItem('kiosk.planning-board.offline-enabled:terminal-1', value);

describe('kiosk offline shell registration', () => {
  it('keeps KIOSK_OFFLINE_SHELL_CACHE in sync with SHELL in kiosk-offline-sw.js', async () => {
    const { KIOSK_OFFLINE_SHELL_CACHE } = await import('./registerKioskOfflineShell');
    const match = workerSource.match(/const SHELL = ['"]([^'"]+)['"]/);
    expect(match?.[1]).toBe(KIOSK_OFFLINE_SHELL_CACHE);
  });

  it('registers the board shell with local operation alone', async () => {
    localStorage.setItem('kiosk.local-operation.enabled:terminal-1', 'true');
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    syncKioskOfflineShell();
    const script = (key: string) => '/kiosk-offline-sw.js?boardShell=1&clientHash=' +
      createHash('sha256').update(key).digest('hex').slice(0, 32);
    await vi.waitFor(() => expect(register).toHaveBeenCalledExactlyOnceWith(script('terminal-1'), { scope: '/kiosk' }));
    clientKey = 'terminal-2';
    localStorage.setItem('kiosk.local-operation.enabled:terminal-2', 'true');
    syncKioskOfflineShell({ force: true });
    await vi.waitFor(() => expect(register).toHaveBeenLastCalledWith(script('terminal-2'), { scope: '/kiosk' }));
  });

  it.each(['', 'terminal-1'])('keeps direct board access without a usable hash for "%s"', async key => {
    clientKey = key;
    localStorage.setItem('kiosk.local-operation.enabled:' + key, 'true');
    vi.stubGlobal('crypto', { subtle: { digest: vi.fn().mockRejectedValue(new Error('unavailable')) } });
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    syncKioskOfflineShell();
    await flush();
    expect(register).toHaveBeenCalledExactlyOnceWith('/kiosk-offline-sw.js?boardShell=1', { scope: '/kiosk' });
  });

  it('flag true: drops the /kiosk/ worker and registers the /kiosk worker once', async () => {
    setFlag('true');
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    syncKioskOfflineShell();
    syncKioskOfflineShell();
    await flush();
    expect(unregisterPhone).toHaveBeenCalledOnce();
    expect(unregisterKiosk).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledExactlyOnceWith('/kiosk-offline-sw.js', { scope: '/kiosk' });
  });

  it('flag false: drops only the exact /kiosk registration', async () => {
    setFlag('false');
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    syncKioskOfflineShell();
    await flush();
    expect(unregisterKiosk).toHaveBeenCalledOnce();
    expect(unregisterPhone).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('keeps the old worker when the new registration fails', async () => {
    setFlag('true');
    register.mockRejectedValue(new Error('offline'));
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    syncKioskOfflineShell();
    await flush();
    expect(unregisterPhone).not.toHaveBeenCalled();
  });

  it('follows a changed terminal setting when forced', async () => {
    setFlag('false');
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    syncKioskOfflineShell();
    await flush();
    setFlag('true');
    syncKioskOfflineShell();
    await flush();
    expect(register).not.toHaveBeenCalled();
    syncKioskOfflineShell({ force: true });
    await flush();
    expect(register).toHaveBeenCalledExactlyOnceWith('/kiosk-offline-sw.js', { scope: '/kiosk' });
    expect(unregisterPhone).toHaveBeenCalledOnce();
  });

  it('does nothing in development, insecure contexts or without serviceWorker', async () => {
    setFlag('true');
    vi.stubEnv('DEV', true);
    let mod = await import('./registerKioskOfflineShell');
    mod.syncKioskOfflineShell();
    vi.stubEnv('DEV', false);
    vi.stubGlobal('isSecureContext', false);
    vi.resetModules();
    mod = await import('./registerKioskOfflineShell');
    mod.syncKioskOfflineShell();
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('navigator', {});
    vi.resetModules();
    mod = await import('./registerKioskOfflineShell');
    mod.syncKioskOfflineShell();
    await flush();
    expect(getRegistrations).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it('swallows rejections and synchronous throws', async () => {
    setFlag('true');
    getRegistrations.mockRejectedValue(new Error('denied'));
    register.mockRejectedValue(new Error('denied'));
    const { syncKioskOfflineShell } = await import('./registerKioskOfflineShell');
    expect(() => syncKioskOfflineShell()).not.toThrow();
    await flush();
    vi.resetModules();
    getRegistrations.mockImplementation(() => { throw new Error('boom'); });
    const again = await import('./registerKioskOfflineShell');
    expect(() => again.syncKioskOfflineShell()).not.toThrow();
  });
});
