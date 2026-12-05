import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { setClientKeyHeader } from '../../api/http';

import { useKioskSessionBootstrap } from './useKioskSessionBootstrap';

vi.mock('../../api/http', () => ({
  getResolvedClientKey: () => 'client-key',
  setClientKeyHeader: vi.fn()
}));

it('initializes the client key on mount and remembers only kiosk subpaths', () => {
  sessionStorage.removeItem('kiosk-last-path');
  const { rerender } = renderHook(useKioskSessionBootstrap, { initialProps: '/kiosk/' });
  expect(sessionStorage.getItem('kiosk-last-path')).toBeNull();
  rerender('/kiosk/viewer/');
  expect(sessionStorage.getItem('kiosk-last-path')).toBe('/kiosk/viewer');
  rerender('/kiosk');
  rerender('/kiosk-other');
  expect(sessionStorage.getItem('kiosk-last-path')).toBe('/kiosk/viewer');
  expect(setClientKeyHeader).toHaveBeenCalledExactlyOnceWith('client-key');
});
