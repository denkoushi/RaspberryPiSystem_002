import { api } from '../http';

import type { PartMeasurementProcessGroup } from '../../features/part-measurement/types';

export async function listActivePartMeasurementTemplateResourceCds(params: {
  fhincd: string;
  processGroup: PartMeasurementProcessGroup;
  fkojun?: string;
}): Promise<string[]> {
  const { data } = await api.get<{ resourceCds: string[] }>('/part-measurement/templates/active-resource-cds', { params });
  return data.resourceCds;
}
