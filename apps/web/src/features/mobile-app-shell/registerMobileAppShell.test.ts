import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../api/http', () => ({ getResolvedClientKey: () => 'terminal-1' }));

let register: ReturnType<typeof vi.fn>;
let persist: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('DEV', false);
  localStorage.clear();
  register = vi.fn().mockResolvedValue({});
  persist = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('navigator', { serviceWorker: { register }, storage: { persist }, onLine: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  document.head.querySelector('meta[name="mobile-app-shell-offline"]')?.remove();
});

it('selects the viewer entry for the exact path with or without a trailing slash', async () => {
  const { isKioskViewerPath } = await import('./registerMobileAppShell');
  expect(['/kiosk/viewer', '/kiosk/viewer/', '/kiosk/viewer/other', '/kiosk/viewers', '/kiosk/mobile-placement', '/']
    .map(isKioskViewerPath)).toEqual([true, true, false, false, false, false]);
});

describe('mobile app shell registration', () => {
  it.each(['/kiosk/viewer/self-inspection', '/kiosk/viewer/self-inspection/'])('resumes the unsent drawings on %s', async (path) => {
    const retain = vi.fn();
    vi.stubGlobal('indexedDB', {});
    vi.doMock('../part-measurement/inspection-drawing/tabletInspectionDrawingOutbox', () => ({ retainTabletDrawingOutbox: retain }));
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell(path);
    await vi.waitFor(() => expect(retain).toHaveBeenCalledOnce());
    vi.doUnmock('../part-measurement/inspection-drawing/tabletInspectionDrawingOutbox');
  });

  it('does not register or request persistence in development', async () => {
    vi.stubEnv('DEV', true);
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell('/kiosk/mobile-placement');
    expect(register).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it.each(['/kiosk/mobile-placement', '/kiosk/mobile-placement/part-search', '/kiosk/viewer', '/kiosk/viewer/', '/kiosk/purchase-order-lookup', '/kiosk/purchase-order-lookup/'])('registers only once on %s', async (path) => {
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell(path);
    registerMobileAppShell(path);
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js', { scope: '/kiosk/' });
    expect(persist).toHaveBeenCalledOnce();
  });

  it.each(['/kiosk', '/kiosk/tag', '/admin', '/kiosk/mobile-placement-other', '/kiosk/purchase-order-lookup/other'])('ignores %s', async (path) => {
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell(path);
    expect(register).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('skips the /sw.js registration on terminals with the offline-shell flag', async () => {
    localStorage.setItem('kiosk.planning-board.offline-enabled:terminal-1', 'true');
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell('/kiosk/mobile-placement');
    expect(register).not.toHaveBeenCalled();
  });

  it('registers when SPA navigation first reaches a target', async () => {
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell('/kiosk/tag');
    registerMobileAppShell('/kiosk/mobile-placement');
    expect(register).toHaveBeenCalledOnce();
  });

  it.each(['insecure', 'unsupported'])('does nothing when %s', async (mode) => {
    if (mode === 'insecure') vi.stubGlobal('isSecureContext', false);
    else vi.stubGlobal('navigator', { storage: { persist } });
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    registerMobileAppShell('/kiosk/mobile-placement');
    expect(register).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });

  it('ignores registration and persistence rejections', async () => {
    register.mockRejectedValue(new Error('denied'));
    persist.mockRejectedValue(new Error('denied'));
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    expect(() => registerMobileAppShell('/kiosk/mobile-placement')).not.toThrow();
    await Promise.resolve();
  });

  it('requests persistence only once across document loads', async () => {
    (await import('./registerMobileAppShell')).registerMobileAppShell('/kiosk/mobile-placement');
    vi.resetModules();
    (await import('./registerMobileAppShell')).registerMobileAppShell('/kiosk/purchase-order-lookup');
    expect(persist).toHaveBeenCalledOnce();
  });

  it('works without the storage persistence API', async () => {
    vi.stubGlobal('navigator', { serviceWorker: { register } });
    const { registerMobileAppShell } = await import('./registerMobileAppShell');
    expect(() => registerMobileAppShell('/kiosk/mobile-placement')).not.toThrow();
    expect(register).toHaveBeenCalledOnce();
  });

  it('recognizes fallback HTML even if the browser reports online, only on target paths', async () => {
    const meta = document.createElement('meta');
    meta.name = 'mobile-app-shell-offline';
    document.head.append(meta);
    const { isOfflineMobileAppShell } = await import('./registerMobileAppShell');
    expect(isOfflineMobileAppShell('/kiosk/mobile-placement')).toBe(true);
    expect(isOfflineMobileAppShell('/kiosk/tag')).toBe(false);
  });
});

it('keeps the board separate from mobile registration on SD terminals', async () => {
  const shell = await import('./registerMobileAppShell');
  const board = '/kiosk/production-schedule/planning-board';
  const paths = [board, board + '/', board + '//', board + '/child', board + '-other', '/kiosk/production-schedule', '/kiosk/viewer'];
  expect(paths.map(shell.isPlanningBoardPath)).toEqual([true, true, false, false, false, false, false]);
  expect(shell.isOfflinePlanningBoardAppShell(board)).toBe(false);
  for (const path of [board, board + '/']) {
    shell.registerMobileAppShell(path);
    expect(shell.isMobileAppShellPath(path)).toBe(false);
  }
  expect(register).not.toHaveBeenCalled();
  const meta = document.createElement('meta');
  meta.name = 'kiosk-planning-board-offline';
  document.head.append(meta);
  try {
    expect(paths.map(shell.isOfflinePlanningBoardAppShell)).toEqual(paths.map(shell.isPlanningBoardPath));
    expect(shell.isOfflineMobileAppShell(board)).toBe(false);
  } finally { meta.remove(); }
  vi.stubGlobal('navigator', { onLine: false });
  expect(paths.map(shell.isOfflinePlanningBoardAppShell)).toEqual(paths.map(shell.isPlanningBoardPath));
});
