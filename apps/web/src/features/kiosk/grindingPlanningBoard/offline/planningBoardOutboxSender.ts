import { getMobilePlacementClientCapabilities } from '../../../../api/domains/mobile-placement';
import {
  updateKioskGrindingPlanningBoardPlacements, updateKioskGrindingPlanningBoardOverrides, updateKioskGrindingPlanningBoardResourceMove,
  updateKioskGrindingPlanningBoardSeibanOrder, updateKioskGrindingPlanningBoardSeibanChecks,
  updateKioskGrindingPlanningBoardArrival, updateKioskGrindingPlanningBoardFirstProcessArrival,
  updateKioskGrindingPlanningBoardMountTiming, updateKioskGrindingPlanningBoardPins, updateKioskGrindingPlanningBoardRank,
  updateKioskGrindingPlanningBoardResourceOrder, updateKioskGrindingPlanningBoardResourceOrderBulk
} from '../../../../api/domains/production-schedule/grinding-planning-board';
import { savePlanningBoardCompletion } from '../../../../api/domains/production-schedule/schedule';

import { sendAdvanced } from './planningBoardAdvancedReplay';
import { PlanningBoardOutboxInvalidResponseError, project } from './planningBoardOutbox';

import type {
  GrindingPlanningBoardItem, GrindingPlanningBoardResponse, PlanningBoardOperation
} from '@raspi-system/shared-types';

/** What the server allows this terminal to send for an operation of `site`. */
export async function readSendRights(op: PlanningBoardOperation, site: string) {
  const caps = await getMobilePlacementClientCapabilities().catch(() => undefined);
  const supported = caps?.planningBoardSupportedOperations ?? [];
  return {
    supported,
    optedOut: caps?.localOperationEnabled === false || Boolean(caps?.planningBoardSiteKey && caps.planningBoardSiteKey !== site),
    allowed: caps?.localOperationEnabled === true && caps.planningBoardSiteKey === op.siteKey && supported.includes(op.operationType)
  };
}

export async function sendPlanningBoardOperation(op: PlanningBoardOperation, board: GrindingPlanningBoardResponse) {
  switch (op.operationType) {
    default: return sendAdvanced(op, board.sourceRevision);
    case 'placements': {
      // A discarded local create can leave an anchor without a server ID.
      for (const g of op.payload.placements) {
        if (g.after?.startsWith('test:local-')) g.after = null;
        if (g.before?.startsWith('test:local-')) g.before = null;
      }
      return updateKioskGrindingPlanningBoardPlacements(op.payload, op);
    }
    case 'overrides': return updateKioskGrindingPlanningBoardOverrides(op.payload, op);
    case 'resource-move': return updateKioskGrindingPlanningBoardResourceMove(op.payload, op);
    case 'seiban-order':
    case 'seiban-checks': {
      const result = op.operationType === 'seiban-order' ? await updateKioskGrindingPlanningBoardSeibanOrder(op.payload, op)
        : await updateKioskGrindingPlanningBoardSeibanChecks(op.payload, op);
      if (!Array.isArray(result?.uncheckedFseibans) || (op.operationType === 'seiban-order' &&
          !('seibanOrder' in result && Array.isArray(result.seibanOrder)))) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
      return { ...result, items: [] };
    }
    case 'arrival':
    case 'first-process-arrival':
    case 'mount-timing':
    case 'completion': {
      const { itemId } = op.payload;
      const projected = project({ ...op, board }, [op]);
      const items = projected.items.filter(i => i.itemId === itemId);
      const result = { sourceRevision: board.sourceRevision, items };
      const invalid = new PlanningBoardOutboxInvalidResponseError('未確認の応答');
      if (op.operationType === 'mount-timing') {
        const countingStartedAt = (await updateKioskGrindingPlanningBoardMountTiming(op.payload, op))?.countingStartedAt;
        if (!Number.isFinite(Date.parse(countingStartedAt))) throw invalid;
        return { ...result, countingStartedAt, items: items.map(i => ({ ...i, countingStartedAt })),
          testBars: board.testBars?.map(i => i.itemId === itemId ? { ...i, countingStartedAt } : i) };
      }
      if (op.operationType === 'completion') {
        const saved = await savePlanningBoardCompletion({ ...op.payload, laneCategory: op.category }, op);
        if (saved?.itemId !== itemId || !saved.itemRevision || !Number.isInteger(saved.overrideVersion) ||
            saved.isCompleted !== (op.payload.intent === 'complete')) throw invalid;
        return { ...result, sourceRevision: saved.sourceRevision, laneRevisions: saved.laneRevisions, previousLaneRevisions: saved.previousLaneRevisions,
          items: items.map(i => ({ ...i, itemRevision: saved.itemRevision, version: saved.overrideVersion })) };
      }
      if (op.operationType === 'arrival') {
        const saved = await updateKioskGrindingPlanningBoardArrival(op.payload, op);
        if (saved?.itemId !== itemId || saved.manualArrivalDate === undefined) throw invalid;
        return { ...result, items: items.map(i => ({ ...i, manualArrivalDate: saved.manualArrivalDate })) };
      }
      const saved = await updateKioskGrindingPlanningBoardFirstProcessArrival(op.payload, op);
      if (saved?.itemId !== itemId || saved.firstProcessState !== op.payload.state) throw invalid;
      return result;
    }
    case 'pins': return updateKioskGrindingPlanningBoardPins(op.payload, op);
    case 'resource-order': return updateKioskGrindingPlanningBoardResourceOrder(op.payload, op);
    case 'resource-order/bulk': return updateKioskGrindingPlanningBoardResourceOrderBulk(op.payload, op);
    case 'rank': {
      const original = board.items.find(i => i.itemId === op.payload.itemId);
      const result = await updateKioskGrindingPlanningBoardRank(op.payload, op);
      if (result?.itemId !== op.payload.itemId || !result.itemRevision) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
      if (result.itemId.startsWith('test:')) {
        if (!('testBar' in result) || !('items' in result) || !Array.isArray(result.items)) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
        return result as typeof result & import('./planningBoardOutbox').Result;
      }
      return { ...result, items: [{ ...original, itemId: result.itemId, alternateRank: result.alternateRank, version: result.overrideVersion,
        itemRevision: result.itemRevision } as GrindingPlanningBoardItem, ...(result.laterItems ?? [])] };
    }
  }
}
