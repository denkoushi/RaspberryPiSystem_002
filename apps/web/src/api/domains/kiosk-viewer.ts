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

/** Paths the Android app answers from its own storage; they never reach the network. */
export const VIEWER_NATIVE_BASE = '/__haizen-native';

export async function getViewerDataFromApp(): Promise<ViewerData> {
  const response = await fetch(`${VIEWER_NATIVE_BASE}/local-data/viewer`);
  if (!response.ok) throw new Error('viewer data unavailable');
  return response.json() as Promise<ViewerData>;
}

export async function getViewerDataFromServer(): Promise<ViewerData> {
  return (await api.get<ViewerData>('/kiosk/mobile-local-data/viewer', { params: { format: 2 } })).data;
}
