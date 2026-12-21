import { PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';

import { api } from '../../../../api/http';

import { PlanningBoardOutboxInvalidResponseError } from './planningBoardOutbox';
import { sendPiece } from './planningBoardOutboxPieces';

import type { Result } from './planningBoardOutbox';
import type { GrindingPlanningBoardDueScopeResponse, PlanningBoardAdvancedRequest, GrindingPlanningBoardTestBarMutationResponse, PlanningPairRecord } from '@raspi-system/shared-types';

const path = '/kiosk/production-schedule/grinding-planning-board';
export async function sendAdvanced(op: (import('@raspi-system/shared-types').PlanningBoardSettingsRequest | PlanningBoardAdvancedRequest | import('@raspi-system/shared-types').PlanningBoardPieceRequest) & { operationId: string }, sourceRevision: string): Promise<Result> {
  const config = { headers: { [PLANNING_BOARD_OPERATION_HEADER]: op.operationId } };
  const invalid = new PlanningBoardOutboxInvalidResponseError('未確認の応答');
  const result = { sourceRevision, items: [] };
  switch (op.operationType) {
    case 'resource-capacity': case 'resource-minutes/source': case 'same-model-resource-groups': {
      const { data } = await api.put(path + '/' + op.operationType, op.payload, config);
      if (!Number.isSafeInteger(data?.settingsVersion) || data.settingsVersion < 0) throw invalid;
      if (op.operationType === 'resource-capacity') {
        if (!data.dailyHoursByResource || !Array.isArray(data.runsThroughBreaksResources)) throw invalid;
        return { ...result, capacityResult: data };
      }
      const minutesResult = op.operationType === 'resource-minutes/source' ? data : data.resourceMinutes;
      if (!Array.isArray(minutesResult?.values) || !Array.isArray(minutesResult.ownSourceResourceCds)) throw invalid;
      if (op.operationType === 'resource-minutes/source') return { ...result, minutesResult };
      if (!Array.isArray(data.groups) || !Array.isArray(data.resources)) throw invalid;
      return { ...result, groupsResult: data, minutesResult };
    }
    case 'piece/completion': case 'piece/op-completion': case 'piece/split': case 'piece/merge':
    case 'piece/ops-split': case 'piece/ops-merge': case 'piece/ops-configure': case 'piece/ops-clear':
    case 'resource-minutes/value': return sendPiece(op, sourceRevision, invalid);
    case 'due-scope': {
      const { fseiban, scope, dueDate, dueSource, sourceGenerationToken, scopeRevision, laneCategory } = op.payload;
      const body = { scope, dueDate, dueSource, sourceGenerationToken, scopeRevision, laneCategory };
      const { data } = await api.put<GrindingPlanningBoardDueScopeResponse>(path + '/seiban/' + encodeURIComponent(fseiban) + '/due-scope', body, config);
      if (!data?.success || !data.scopeRevision || !data.sourceGenerationToken) throw invalid;
      return { ...result, ...data };
    }
    case 'pair/create': {
      const { firstPartCode, firstPartName, secondPartCode, secondPartName, expectedMemberships } = op.payload;
      const { data } = await api.post<{ pair: PlanningPairRecord }>(path + '/pairs',
        { firstPartCode, firstPartName, secondPartCode, secondPartName, expectedMemberships }, config);
      if (!data?.pair?.id || data.pair.firstPartCode !== firstPartCode || data.pair.secondPartCode !== secondPartCode) throw invalid;
      return { ...result, pair: data.pair };
    }
    case 'pair/delete': {
      const { id, expectedMemberships } = op.payload;
      const { data } = await api.delete(path + '/pairs/' + encodeURIComponent(id), { ...config, data: { expectedMemberships } });
      if (!data?.deleted) throw invalid;
      return result;
    }
    case 'test-bar/create': {
      const { tempId, ...body } = op.payload;
      const { data } = await api.post<GrindingPlanningBoardTestBarMutationResponse>(path + '/test-bars', body, config);
      if (!data?.testBar?.itemId?.startsWith('test:') || data.testBar.itemId === 'test:' + tempId || !data.testBar.version ||
          !data.testBars?.some(t => t.itemId === data.testBar.itemId)) throw invalid;
      return data;
    }
    default: {
      const { id, ...body } = op.payload;
      const url = path + '/test-bars/' + encodeURIComponent(id);
      const action = op.operationType.slice('test-bar/'.length);
      const { data } = action === 'delete' ? await api.delete<GrindingPlanningBoardTestBarMutationResponse>(url, { ...config, data: body })
        : action === 'restore' ? await api.post<GrindingPlanningBoardTestBarMutationResponse>(url + '/restore', body, config)
        : await api.put<GrindingPlanningBoardTestBarMutationResponse>(url + '/' + action, body, config);
      if (data?.testBar?.itemId !== 'test:' + id || !data.testBar.version || !Array.isArray(data.testBars)) throw invalid;
      return data;
    }
  }
}
