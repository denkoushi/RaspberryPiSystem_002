import { boardTarget, GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, isPlanningBoardUnitSplitEnabled } from '@raspi-system/shared-types';

import {
  getKioskGrindingPlanningBoardResourceCapacity, getKioskGrindingPlanningBoardResourceMinutes, getKioskSameModelResourceGroups
} from '../../../../api/domains/production-schedule/grinding-planning-board';

import { minutesResources } from './planningBoardOutboxPieces';
import { isSettings } from './planningBoardOutboxSettings';

import type { OutboxData } from './planningBoardOutbox';
import type { GrindingPlanningBoardResourceCapacityResponse as Capacity, GrindingPlanningBoardResourceMinutesResponse as Minutes,
  PlanningBoardOperation as Operation, ProductionScheduleSameModelResourceGroup as Group,
  ProductionScheduleSameModelResourceGroupsResponse as Groups } from '@raspi-system/shared-types';

export type SavedSettings = Pick<OutboxData, 'resourceCapacity'>;
export type LatestSettings = { capacity?: Capacity; groups?: Groups; minutes?: Minutes };
type Compare = (key: string, matches: boolean) => boolean;
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const members = (groups: Group[], cd: string) => [...groups.find(g => g.resourceCds.includes(cd))?.resourceCds ?? [cd]].sort();
const normal = (groups: Group[]) => groups.map(g => [...g.resourceCds].sort()).sort((a, b) => a[0] < b[0] ? -1 : 1);

/** The server names both values when machines joined into one group disagree. Its answer can be settled without the operator. */
export function regroupable(op: Operation) {
  return op.operationType === 'same-model-resource-groups' &&
    (op.error === 'SAME_MODEL_MINUTES_CONFLICT' ? !!op.sameModelConflict : op.error === '400' && !!op.payload.resolutions);
}

export async function readSettings(op: Operation): Promise<LatestSettings> {
  if (op.operationType === 'resource-capacity') {
    const capacity = await getKioskGrindingPlanningBoardResourceCapacity();
    if (!capacity.dailyHoursByResource || !Array.isArray(capacity.runsThroughBreaksResources) || capacity.settingsVersion == null) throw new Error('Invalid capacity');
    return { capacity };
  }
  if (op.operationType === 'same-model-resource-groups') {
    const groups = await getKioskSameModelResourceGroups();
    if (groups.siteKey !== op.siteKey || !Array.isArray(groups.groups) || groups.settingsVersion == null) throw new Error('Invalid groups');
    return { groups };
  }
  if (op.operationType !== 'resource-minutes/source') return {};
  const minutes = await getKioskGrindingPlanningBoardResourceMinutes();
  if (minutes.siteKey !== op.siteKey || !Array.isArray(minutes.ownSourceResourceCds) || minutes.settingsVersion == null) throw new Error('Invalid minutes site');
  return { minutes };
}

const capacityValues = (data: Capacity, cd: string) => ({
  dailyHours: data.dailyHoursByResource[cd] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS,
  runsThroughBreaks: data.runsThroughBreaksResources.includes(cd),
  unitSplitEnabled: data.unitSplitEnabledByResource?.[cd] ?? isPlanningBoardUnitSplitEnabled(cd)
});
const capacityFields = ['dailyHours', 'runsThroughBreaks', 'unitSplitEnabled'] as const;

function regrouped(op: Extract<Operation, { operationType: 'same-model-resource-groups' }>, latest: Groups) {
  const before = op.previousGroups ?? latest.groups, wanted = op.payload.groups;
  return [...new Set([...before, ...wanted].flatMap(g => g.resourceCds))].filter(cd => !equal(members(before, cd), members(wanted, cd)));
}

export function settingsTargets(op: Operation, latest: LatestSettings) {
  if (op.operationType === 'resource-capacity') {
    return capacityFields.filter(f => op.payload[f] !== undefined).map(f => boardTarget('capacity', op.payload.resourceCd, f));
  }
  if (op.operationType === 'resource-minutes/source') {
    return minutesResources(latest.minutes, op.payload.resourceCd).map(cd => boardTarget('minutes-source', cd));
  }
  if (op.operationType !== 'same-model-resource-groups') return [];
  return regrouped(op, latest.groups!).map(cd => boardTarget('same-model', cd))
    .concat(Object.entries(op.sameModelConflict?.values ?? {}).flatMap(([part, values]) => Object.keys(values).map(cd => boardTarget('minutes', part, cd))));
}

/** Narrows the edit to what still wins, against the latest settings version. False when nothing is left to save. */
export function resolveSettings(op: Operation, saved: SavedSettings, latest: LatestSettings, times: Record<string, number>,
  comparisons: NonNullable<Operation['comparisons']>, compare: Compare): boolean {
  if (!isSettings(op)) return false;
  if (op.operationType === 'resource-capacity') {
    const p = op.payload, capacity = latest.capacity!;
    const current = capacityValues(capacity, p.resourceCd);
    const before = capacityValues(saved.resourceCapacity?.[op.siteKey] ?? capacity, p.resourceCd);
    p.expectedSettingsVersion = capacity.settingsVersion!;
    for (const field of capacityFields) {
      if (p[field] === undefined) continue;
      const wanted = p[field] ?? isPlanningBoardUnitSplitEnabled(p.resourceCd);
      if (wanted === current[field] || !compare(boardTarget('capacity', p.resourceCd, field), before[field] === current[field])) delete p[field];
    }
    return capacityFields.some(field => p[field] !== undefined);
  }
  if (op.operationType === 'resource-minutes/source') {
    const p = op.payload, minutes = latest.minutes!;
    p.expectedSettingsVersion = minutes.settingsVersion!;
    op.targetIds = minutesResources(minutes, p.resourceCd);
    // Only two values exist, so a machine still to be switched is where the operator last saw it.
    const pending = op.targetIds.filter(cd => minutes.ownSourceResourceCds.includes(cd) !== (p.source === 'own'));
    return !!pending.length && pending.map(cd => compare(boardTarget('minutes-source', cd), true)).every(Boolean);
  }
  const p = op.payload, current = latest.groups!.groups, before = op.previousGroups ?? current;
  p.expectedSettingsVersion = latest.groups!.settingsVersion!;
  // Machines linked by an old or a new group settle together. Unrelated groups in the same edit do not.
  const open = new Set(regrouped(op, latest.groups!)), accepted = new Set<string>();
  for (const first of open) {
    const linked = new Set([first]);
    for (const cd of linked) for (const next of [...members(before, cd), ...members(p.groups, cd)]) linked.add(next);
    for (const cd of linked) open.delete(cd);
    const pending = [...linked].filter(cd => !equal(members(current, cd), members(p.groups, cd)));
    if (pending.length && pending.map(cd => compare(boardTarget('same-model', cd), equal(members(before, cd), members(current, cd)))).every(Boolean)) {
      for (const cd of linked) accepted.add(cd);
    }
  }
  p.groups = [...current.map(g => ({ resourceCds: g.resourceCds.filter(cd => !accepted.has(cd)) })).filter(g => g.resourceCds.length > 1),
    ...p.groups.filter(g => g.resourceCds.some(cd => accepted.has(cd)))];
  delete p.resolutions;
  if (equal(normal(p.groups), normal(current))) return false;
  if (op.error === 'SAME_MODEL_MINUTES_CONFLICT' && op.sameModelConflict) {
    p.resolutions = {};
    for (const [part, values] of Object.entries(op.sameModelConflict.values)) {
      const time = (cd: string) => times[boardTarget('minutes', part, cd)] ?? 0;
      const cds = Object.keys(values).sort((a, b) => time(b) - time(a) || (a < b ? -1 : 1));
      p.resolutions[part] = cds[0];
      for (const cd of cds) {
        const key = boardTarget('minutes', part, cd);
        if (comparisons.length < 50) comparisons.push({ key, accepted: cd === cds[0], operatedAt: op.operatedAt ?? null, serverTime: times[key] ?? null });
      }
    }
  }
  return true;
}
