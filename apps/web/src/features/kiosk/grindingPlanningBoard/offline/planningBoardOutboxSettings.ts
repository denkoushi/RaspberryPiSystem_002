import { grindingPlanningBoardLaneKey, isPlanningBoardUnitSplitEnabled, GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS } from '@raspi-system/shared-types';
import { z } from 'zod';

import { sharesId } from '../planningBoardWriteRecovery';

import { minutesResources, pieceOverlap } from './planningBoardOutboxPieces';

import type { OutboxData, Result } from './planningBoardOutbox';
import type {
  PlanningBoardOperation as Operation, GrindingPlanningBoardResourceCapacityResponse as Capacity,
  ProductionScheduleSameModelResourceGroupsResponse as Groups
} from '@raspi-system/shared-types';

export function projectCapacity(base: Capacity & { siteKey?: string }, operations: readonly Operation[], siteKey = base.siteKey) {
  const dailyHoursByResource = { ...base.dailyHoursByResource };
  const breaks = new Set(base.runsThroughBreaksResources);
  const unitSplitEnabledByResource = { ...base.unitSplitEnabledByResource };
  for (const op of operations) if (siteKey !== undefined && op.siteKey === siteKey && op.operationType === 'resource-capacity') {
    const { resourceCd, dailyHours, runsThroughBreaks, unitSplitEnabled } = op.payload;
    if (dailyHours === GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS) delete dailyHoursByResource[resourceCd];
    else if (dailyHours !== undefined) dailyHoursByResource[resourceCd] = dailyHours;
    if (runsThroughBreaks) breaks.add(resourceCd);
    else if (runsThroughBreaks === false) breaks.delete(resourceCd);
    if (unitSplitEnabled !== undefined) unitSplitEnabledByResource[resourceCd] = unitSplitEnabled ?? isPlanningBoardUnitSplitEnabled(resourceCd);
  }
  return { ...base, dailyHoursByResource, runsThroughBreaksResources: [...breaks], unitSplitEnabledByResource };
}

export function projectGroups(base: Groups, operations: readonly Operation[]) {
  let groups = base.groups;
  for (const op of operations) if (op.siteKey === base.siteKey && op.operationType === 'same-model-resource-groups') groups = op.payload.groups;
  return { ...base, groups };
}

export const sameModelDetails = z.object({
  fhincds: z.array(z.string().min(1)).min(1),
  values: z.record(z.string(), z.record(z.string(), z.object({
    perUnitMinutes: z.number(), setupMinutes: z.number(),
    ops: z.array(z.object({ opNo: z.number().int(), setupMinutes: z.number().nullable(), minutes: z.number() }))
  })))
}).refine(({ fhincds, values }) => fhincds.every(part => Object.keys(values[part] ?? {}).length > 0));

export function isSettings<T extends { operationType: Operation['operationType'] }>(
  op: T
): op is Extract<T, { operationType: 'resource-capacity' | 'same-model-resource-groups' | 'resource-minutes/source' }> {
  return op.operationType === 'resource-capacity' || op.operationType === 'same-model-resource-groups' || op.operationType === 'resource-minutes/source';
}

export function isMinutesWrite(op: Operation): op is Extract<Operation, { operationType: 'resource-minutes/value' | 'piece/ops-configure' }> {
  return op.operationType === 'resource-minutes/value' || op.operationType === 'piece/ops-configure';
}

function settingsOverlap(a: Operation, b: Operation) {
  if (b.operationType === 'mount-timing' && (isMinutesWrite(a) || a.operationType === 'same-model-resource-groups' || a.operationType === 'resource-minutes/source')) return true;
  if (isMinutesWrite(a) && isMinutesWrite(b)) return true;
  if (a.operationType === 'resource-capacity') return b.operationType === a.operationType;
  if (a.operationType === 'same-model-resource-groups') return b.operationType === a.operationType ||
    b.operationType.startsWith('piece/') || b.operationType.startsWith('resource-minutes/');
  return a.operationType === 'resource-minutes/source' &&
    (b.operationType.startsWith('resource-minutes/') || b.operationType === 'piece/ops-configure');
}

export function overlaps(a: Operation, b: Operation, includeSettings = true) {
  if (a.siteKey !== b.siteKey) return false;
  if (includeSettings && (settingsOverlap(a, b) || settingsOverlap(b, a))) return true;
  if (isSettings(a) || isSettings(b)) return false;
  if (pieceOverlap(a, b)) return true;
  if (a.operationType === 'due-scope' && b.operationType === 'due-scope' && a.payload.fseiban === b.payload.fseiban) return true;
  if (a.operationType.startsWith('seiban-') && b.operationType.startsWith('seiban-')) return a.category === b.category;
  const other = a.operationType === 'seiban-order' ? b : b.operationType === 'seiban-order' ? a : undefined;
  if (other && ['placements', 'resource-order', 'resource-order/bulk', 'resource-move', 'overrides', 'rank'].includes(other.operationType)) return true;
  const anchored = (op: Operation, other: Operation) => op.operationType === 'placements' && op.payload.placements.some(p =>
    (p.after && other.targetIds.includes(p.after)) || (p.before && other.targetIds.includes(p.before)) ||
    (op.plant === other.plant && (other.expected.laneRevisions?.[grindingPlanningBoardLaneKey(p.resourceCd)] ||
      (other.operationType === 'placements' && other.payload.placements.some(q => q.resourceCd === p.resourceCd)))));
  return (anchored(a, b) || anchored(b, a) || sharesId(a.targetIds, b.targetIds) ||
    (a.plant === b.plant && Object.keys(a.expected.laneRevisions ?? {}).some(key => b.expected.laneRevisions?.[key])));
}

export function settingsVersions(next: Operation, prior: Operation, result: Result) {
  let before: number | undefined, after: number | undefined;
  switch (next.operationType) {
    case 'resource-capacity':
      if (prior.operationType !== 'resource-capacity') return {};
      before = prior.expected.expectedSettingsVersion;
      after = result.capacityResult?.settingsVersion;
      break;
    case 'same-model-resource-groups':
      if (prior.operationType !== 'same-model-resource-groups') return {};
      before = prior.expected.expectedSettingsVersion;
      after = result.groupsResult?.settingsVersion;
      break;
    case 'resource-minutes/source':
    case 'resource-minutes/value':
    case 'piece/ops-configure':
      before = result.minutesResult?.previousSettingsVersion ??
        (prior.operationType === 'resource-minutes/source' ? prior.expected.expectedSettingsVersion : undefined);
      after = result.minutesResult?.settingsVersion;
      break;
  }
  return { before, after };
}

export function acceptSettings(d: OutboxData, op: Operation, result: Result) {
  if (result.capacityResult) (d.resourceCapacity ??= {})[op.siteKey] = { ...result.capacityResult, siteKey: op.siteKey };
  if (result.groupsResult) {
    const { resourceMinutes, ...groups } = result.groupsResult;
    (d.sameModelResourceGroups ??= {})[op.siteKey] = groups;
    for (const next of d.operations) if (next.siteKey === op.siteKey && next.operationType === 'resource-minutes/source' &&
      next.sequence > op.sequence && !next.firstSentAt) next.targetIds = minutesResources(resourceMinutes, next.payload.resourceCd);
  }
  if (op.operationType === 'same-model-resource-groups' || op.operationType === 'resource-minutes/source') {
    delete d.selfMinutesVersionSteps?.[op.siteKey];
  } else if (isMinutesWrite(op)) {
    const { previousSettingsVersion: from, settingsVersion: to } = result.minutesResult ?? {};
    if (from !== undefined && to !== undefined && from !== to) {
      const steps = (d.selfMinutesVersionSteps ??= {})[op.siteKey] ??= {};
      steps[String(from)] = to;
      for (const key of Object.keys(steps).slice(0, -16)) delete steps[key];
    }
  }
  if (result.minutesResult) (d.resourceMinutes ??= {})[op.siteKey] = result.minutesResult;
}
