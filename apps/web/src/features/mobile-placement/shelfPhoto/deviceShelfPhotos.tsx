import { createContext, useContext } from 'react';

import { HAIZEN_NATIVE_ROOT } from '../../../api/haizenNativeLocal';

import type { RegisteredShelfEntryDto } from '../registeredShelves';

/** Shelf code → photo version the viewer app has saved on the device. Absent outside the viewer app. */
const DeviceShelfPhotoVersions = createContext<ReadonlyMap<string, string> | null>(null);

export const DeviceShelfPhotoProvider = DeviceShelfPhotoVersions.Provider;

export function deviceShelfPhotoVersions(shelves: readonly RegisteredShelfEntryDto[]) {
  const versions = new Map<string, string>();
  for (const shelf of shelves) if (shelf.photoUpdatedAt) versions.set(shelf.shelfCodeRaw, shelf.photoUpdatedAt);
  return versions;
}

export function nativeShelfPhotoUrl(shelfCodeRaw: string, photoUpdatedAt: string) {
  return `${HAIZEN_NATIVE_ROOT}/shelf-photo/${encodeURIComponent(shelfCodeRaw)}?v=${encodeURIComponent(photoUpdatedAt)}`;
}

/** The device copy is used only when it is the same version the server lists, so a retaken photo is never shown old. */
export function useDeviceShelfPhotoUrl(shelf: RegisteredShelfEntryDto) {
  const versions = useContext(DeviceShelfPhotoVersions);
  if (!shelf.photoUpdatedAt || versions?.get(shelf.shelfCodeRaw) !== shelf.photoUpdatedAt) return undefined;
  return nativeShelfPhotoUrl(shelf.shelfCodeRaw, shelf.photoUpdatedAt);
}
