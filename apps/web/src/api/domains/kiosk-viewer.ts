import { HAIZEN_NATIVE_ROOT, readNativeJson } from '../../features/mobile-placement/nativeLocalData';
import { api } from '../http';

import type { HaizenOverviewRow } from './mobile-placement';
import type { HaizenVerifyRecord } from '../../features/kiosk/haizen/haizenRecordTypes';
import type { RegisteredShelfEntryDto } from '../../features/mobile-placement/registeredShelves/types';

export type ViewerData = {
  dataUpdatedAt?: string | null;
  shelves: { shelves: RegisteredShelfEntryDto[] };
  placements: { rows: HaizenOverviewRow[] };
  verifyRecords: { records: HaizenVerifyRecord[] };
};

/** Query key of the app's saved viewer data; read elsewhere without fetching it. */
export const NATIVE_VIEWER_DATA_KEY = ['kiosk-viewer', 'native'] as const;

let lastNativeSnapshot: { text: string; data: ViewerData } | undefined;

export async function getViewerDataFromApp(): Promise<ViewerData> {
  return readNativeJson<ViewerData>(`${HAIZEN_NATIVE_ROOT}/local-data/viewer`, 10_000, async response => {
    const text = await response.text();
    // Compare the actual file: Android publishes the version manifest separately from the snapshot.
    if (lastNativeSnapshot?.text === text) return lastNativeSnapshot.data;
    const data = JSON.parse(text) as ViewerData;
    lastNativeSnapshot = { text, data };
    return data;
  });
}

export async function getViewerDataFromServer(): Promise<ViewerData> {
  return (await api.get<ViewerData>('/kiosk/mobile-local-data/viewer', { params: { format: 2 } })).data;
}
