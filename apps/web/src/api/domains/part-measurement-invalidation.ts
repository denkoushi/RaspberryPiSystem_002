import { api } from '../http';

import type { PartMeasurementSheetWithSession } from '../../features/part-measurement/types';

export async function invalidatePartMeasurementSheet(
  sheetId: string,
  reason: string
): Promise<PartMeasurementSheetWithSession> {
  const { data } = await api.post<PartMeasurementSheetWithSession>(
    `/part-measurement/sheets/${sheetId}/invalidate`,
    { reason }
  );
  return data;
}
