import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HaizenShelfPhoto } from './HaizenShelfPhoto';

const useShelfPhoto = vi.fn((_code: string, updatedAt?: string | null) => ({ url: updatedAt ? 'blob:server' : undefined, isError: false }));
const native = vi.hoisted(() => ({ available: false }));
vi.mock('../../mobile-placement/shelfPhoto/useShelfPhoto', () => ({ useShelfPhoto: (code: string, updatedAt?: string | null) => useShelfPhoto(code, updatedAt) }));
vi.mock('../../mobile-placement/haizenNative', () => ({ isHaizenNativeAvailable: () => native.available }));
vi.mock('../../../hooks/useNearViewportOnce', () => ({ useNearViewportOnce: () => ({ ref: () => undefined, isNear: true }) }));

const shelf = { shelfCodeRaw: 'DAD-3220 北', isStructured: true, photoUpdatedAt: '2026-12-01T00:00:00.000Z' };

afterEach(() => { useShelfPhoto.mockClear(); native.available = false; });

describe('HaizenShelfPhoto', () => {
  it('shows the device copy in the app without asking the server', () => {
    native.available = true;
    render(<HaizenShelfPhoto shelf={shelf} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', '/__haizen-native/shelf-photo/DAD-3220%20%E5%8C%97?v=2026-12-01T00%3A00%3A00.000Z');
    expect(useShelfPhoto).toHaveBeenLastCalledWith('DAD-3220 北', null);
  });

  it('falls back to the server copy when the device has none', () => {
    native.available = true;
    render(<HaizenShelfPhoto shelf={shelf} />);
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:server');
    expect(useShelfPhoto).toHaveBeenLastCalledWith('DAD-3220 北', shelf.photoUpdatedAt);
  });

  it('uses the server copy outside the app', () => {
    render(<HaizenShelfPhoto shelf={shelf} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:server');
  });
});
