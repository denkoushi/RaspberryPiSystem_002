import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeviceShelfPhotoProvider, deviceShelfPhotoVersions } from './deviceShelfPhotos';
import { ShelfPhoto } from './ShelfPhoto';

import type { ReactNode } from 'react';

const useShelfPhoto = vi.fn((_code: string, updatedAt?: string | null) => ({ url: updatedAt ? 'blob:server' : undefined }));
vi.mock('./useShelfPhoto', () => ({ useShelfPhoto: (code: string, updatedAt?: string | null) => useShelfPhoto(code, updatedAt) }));
afterEach(() => { useShelfPhoto.mockClear(); });

const shelf = { shelfCodeRaw: 'DAD-3220 北', isStructured: true, photoUpdatedAt: 'v2' };
const saved = (version: string | null) => function Saved({ children }: { children: ReactNode }) {
  return <DeviceShelfPhotoProvider value={deviceShelfPhotoVersions([{ ...shelf, photoUpdatedAt: version }])}>{children}</DeviceShelfPhotoProvider>;
};

describe('ShelfPhoto in the viewer app', () => {
  it('shows the device copy of the same version without asking the server', () => {
    render(<ShelfPhoto shelf={shelf} />, { wrapper: saved('v2') });
    expect(screen.getByRole('img')).toHaveAttribute('src', '/__haizen-native/shelf-photo/DAD-3220%20%E5%8C%97?v=v2');
    expect(useShelfPhoto).toHaveBeenLastCalledWith('DAD-3220 北', null);
  });

  it('asks the server when the device copy is older than the listed photo', () => {
    render(<ShelfPhoto shelf={shelf} />, { wrapper: saved('v1') });
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:server');
  });

  it('asks the server when the device copy cannot be read', () => {
    render(<ShelfPhoto shelf={shelf} />, { wrapper: saved('v2') });
    fireEvent.error(screen.getByRole('img'));
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:server');
    expect(useShelfPhoto).toHaveBeenLastCalledWith('DAD-3220 北', 'v2');
  });

  it('asks the server outside the viewer app', () => {
    render(<ShelfPhoto shelf={shelf} />);
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:server');
  });
});
