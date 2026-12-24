import { useContext, useState } from 'react';

import { useUpdateKioskGrindingPlanningBoardResourcePartMinutes } from '../../../../api/hooks/production-schedule';
import { usePlanningBoardOffline } from '../offline/planningBoardOfflineContext';
import { intended, structuralMinutes } from '../offline/planningBoardOutboxPieces';
import { LocalPieceBase } from '../usePlanningBoardPieceActions';

import type { GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardResourcePartMinutesRequest } from '@raspi-system/shared-types';

export function usePlanningBoardResourceMinutesWrite(resourceCd: string, fhincd: string, siteKey?: string) {
  const { localOperationEnabled, outbox, gate } = usePlanningBoardOffline();
  const base = useContext(LocalPieceBase);
  const [savingStructure, setSavingStructure] = useState(false);
  const mutation = useUpdateKioskGrindingPlanningBoardResourcePartMinutes(resourceCd, fhincd, siteKey);
  const mutateAsync = async (request: GrindingPlanningBoardResourcePartMinutesRequest): Promise<GrindingPlanningBoardResourceMinutesResponse> => {
    if (!localOperationEnabled) return mutation.mutateAsync(request);
    const { expectedMinutes, expectedOpIds } = request;
    if (!base || !outbox || !expectedOpIds || expectedMinutes === undefined || (siteKey && base.siteKey !== siteKey)) throw new Error('保存できません');
    const expectedSettingsVersion = request.expectedSettingsVersion;
    if (expectedSettingsVersion === undefined) throw new Error('保存中…');
    const payload = { ...request, expectedMinutes, expectedOpIds, expectedSettingsVersion };
    const structure = structuralMinutes(payload);
    if (structure) setSavingStructure(true);
    try {
      await outbox.enqueue({ ...base, operationType: 'resource-minutes/value', payload, targetIds: [JSON.stringify([resourceCd, fhincd])] });
      return { siteKey: base.siteKey, values: [], ownSourceResourceCds: [], savedMinutes: intended(payload), savedOpIds: structure ? undefined : expectedOpIds };
    } finally {
      if (structure) setSavingStructure(false);
    }
  };
  return { mutateAsync, savingStructure, run: localOperationEnabled ? <T>(work: () => Promise<T>) => work() : gate.run };
}
