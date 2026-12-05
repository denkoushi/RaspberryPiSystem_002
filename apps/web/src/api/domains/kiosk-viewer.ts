import { HAIZEN_NATIVE_ROOT, readNativeJson } from '../../features/mobile-placement/sync/nativeLocalDataImport';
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

export async function getViewerDataFromApp(): Promise<ViewerData> {
  return readNativeJson<ViewerData>(`${HAIZEN_NATIVE_ROOT}/local-data/viewer`, 10_000);
}

export async function getViewerDataFromServer(): Promise<ViewerData> {
  return (await api.get<ViewerData>('/kiosk/mobile-local-data/viewer', { params: { format: 2 } })).data;
}
