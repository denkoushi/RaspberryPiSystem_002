import { useState } from 'react';

import { useDeviceShelfPhotoUrl } from './deviceShelfPhotos';
import { useShelfPhoto } from './useShelfPhoto';

import type { RegisteredShelfEntryDto } from '../registeredShelves';

export function ShelfPhoto({ shelf, className = '', fit = 'cover', label = shelf.shelfCodeRaw }: { shelf: RegisteredShelfEntryDto; className?: string; fit?: 'cover' | 'contain'; label?: string }) {
  const deviceUrl = useDeviceShelfPhotoUrl(shelf);
  const [deviceFailed, setDeviceFailed] = useState<string>();
  const device = deviceUrl && deviceFailed !== deviceUrl ? deviceUrl : undefined;
  // The server copy is fetched only when the device has no copy of this version.
  const photo = useShelfPhoto(shelf.shelfCodeRaw, device ? null : shelf.photoUpdatedAt);
  const url = device ?? photo.url;
  return url ? <img src={url} alt={`${label} の写真`} className={`${fit === 'contain' ? 'object-contain' : 'object-cover'} ${className}`} onError={device ? () => setDeviceFailed(device) : undefined} />
    : <span aria-label={`${label} 写真なし`} className={`grid place-items-center bg-[var(--hp-panel2)] p-1 text-center font-mono text-sm font-bold text-[var(--hp-shelf)] ${className}`}>{label}</span>;
}
