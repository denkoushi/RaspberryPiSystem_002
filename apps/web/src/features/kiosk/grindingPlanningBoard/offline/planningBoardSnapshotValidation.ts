import { PRODUCTION_SCHEDULE_PLANTS } from '@raspi-system/shared-types';

import { GANTT_MODES } from '../gantt/usePersistedPlanningBoardGanttMode';
import { GANTT_SCALES } from '../gantt/usePersistedPlanningBoardGanttScale';
import { PLANNING_BOARD_ALLOCATIONS, PLANNING_BOARD_STATUSES, PLANNING_BOARD_DUE_SOURCES, PLANNING_BOARD_VIEWS } from '../types';
import { isCategory } from '../usePlanningBoardCategory';
import { isScheduleSource } from '../usePlanningBoardScheduleSource';

import { readStored } from './planningBoardStoredRead';

import type { BoardAuxiliary, BoardSnapshot, Display, Identity, Partition, SnapshotDB, Stored } from './planningBoardSnapshotStore';
import type { IDBPDatabase } from 'idb';

export const DB_NAME = 'kiosk-planning-board-offline';

const time = (value: number) => Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
export const optionalTime = (value: number | null) => value === null || time(value);
const strings = (values: unknown) => Array.isArray(values) && values.every(value => typeof value === 'string');
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const items = (values: unknown) => Array.isArray(values) && values.every(item => record(item) &&
  ['itemId', 'itemRevision', 'sourceRowId', 'fseiban', 'fhincd', 'productNo', 'processOrder'].every(key => typeof item[key] === 'string') && (item.fhinmei === null || typeof item.fhinmei === 'string') && typeof item.isCompleted === 'boolean' &&
  record(item.progress) && Number.isFinite(item.progress.completed) && Number.isFinite(item.progress.total) &&
  (item.ops === undefined || (Array.isArray(item.ops) && item.ops.every(record))) &&
  (item.completedOpNos === undefined || (Array.isArray(item.completedOpNos) && item.completedOpNos.every(Number.isFinite))));
export const matches = (a: Partition, b: Partition) => a.schemaVersion === 1 && a.origin === b.origin && a.devicePartition === b.devicePartition;
export function validDisplay(d: Display) {
  return !!d && time(d.renderNowMs) && optionalTime(d.displayedAt) && GANTT_SCALES.includes(d.scale) &&
    GANTT_MODES.includes(d.mode) && PLANNING_BOARD_VIEWS.includes(d.view) &&
    PLANNING_BOARD_ALLOCATIONS.includes(d.allocation) && [d.ganttEnabled, d.arrivalFilterEnabled, d.largeScreen, d.colorBySeiban].every(v => typeof v === 'boolean') &&
    [d.singleResourceCd, d.focusedFseiban].every(v => v === null || typeof v === 'string') &&
    record(d.scroll) && Object.values(d.scroll).every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite));
}
function validAuxiliary(key: string, value: BoardAuxiliary[string]) {
  if (!value || !optionalTime(value.fetchedAt) || !record(value.data)) return false;
  const data = value.data;
  switch (key.split(':')[0]) {
    case 'load': return Array.isArray(data.load);
    case 'resources': return strings(data.resources) && Array.isArray(data.resourceItems) && record(data.resourceNameMap);
    case 'resource-minutes': return Array.isArray(data.values) && data.values.every(record) && strings(data.ownSourceResourceCds);
    case 'same-model-resource-groups': return typeof data.siteKey === 'string' && Array.isArray(data.groups) &&
      data.groups.every(group => record(group) && strings(group.resourceCds)) && Array.isArray(data.resources) && data.resources.every(record);
    case 'resource-capacity': return record(data.dailyHoursByResource) && strings(data.runsThroughBreaksResources);
    case 'd-schedule-minutes': return Array.isArray(data.rows) && data.rows.every(record);
    case 'uptime': return Array.isArray(data.resources);
    case 'chips': return record(data.chipsByPartKey) && Object.values(data.chipsByPartKey).every(Array.isArray);
    case 'candidates': return Array.isArray(data.candidates);
    case 'due-detail': return record(data.original) && record(data.alternate);
    default: return false;
  }
}
export function valid(snapshot: Stored | undefined, identity: Identity): snapshot is Identity & BoardSnapshot {
  if (!snapshot || snapshot.complete !== true || !matches(snapshot, identity) || snapshot.siteKey !== identity.siteKey) return false;
  const { board, scope, frozenDisplay, auxiliary } = snapshot;
  return !!board && !!scope && optionalTime(snapshot.fetchedAt) && validDisplay(snapshot.display) && typeof snapshot.hasUnconfirmedWrites === 'boolean' &&
    PRODUCTION_SCHEDULE_PLANTS.includes(scope.plant) && isScheduleSource(scope.scheduleSource) &&
    PLANNING_BOARD_STATUSES.includes(scope.completionFilter) && PLANNING_BOARD_DUE_SOURCES.includes(scope.dueSource) &&
    isCategory(scope.category) && PLANNING_BOARD_VIEWS.includes(scope.view) &&
    typeof scope.includePieces === 'boolean' && strings(scope.fseibans) && board.category === scope.category && board.view === scope.view &&
    board.siteKey === identity.siteKey && board.nextCursor === null && typeof board.snapshotId === 'string' &&
    typeof board.sourceRevision === 'string' && Number.isFinite(board.boardVersion) && items(board.items) &&
    [board.registeredFseibans, board.uncheckedFseibans, board.seibanOrder, board.resources].every(strings) && record(board.seibanProgress) &&
    (board.plantRegisteredFseibans === undefined || strings(board.plantRegisteredFseibans)) &&
    (board.resourceCategories === undefined || record(board.resourceCategories)) && (board.machineNames === undefined || record(board.machineNames)) &&
    (board.testBars === undefined || (Array.isArray(board.testBars) && board.testBars.every(record))) &&
    record(auxiliary) && Object.entries(auxiliary).every(([key, value]) => validAuxiliary(key, value)) &&
    (frozenDisplay === undefined || (!!frozenDisplay && items(frozenDisplay.items) && strings(frozenDisplay.order) && strings(frozenDisplay.uncheckedFseibans) &&
      (frozenDisplay.alternatePartKeys === undefined || strings(frozenDisplay.alternatePartKeys)) &&
      (frozenDisplay.alternateRows === undefined || record(frozenDisplay.alternateRows) && Object.values(frozenDisplay.alternateRows).every(strings))));
}

export const isChipKey = (id: string) => id.startsWith('chips:');

export async function checkStoredSnapshot(db: IDBPDatabase<SnapshotDB>, ref: string, identity: Identity, scopeKey?: string) {
  const snapshot = (await readStored(db.transaction('snapshots'), ref)).value;
  if (!valid(snapshot, identity)) return false;
  if (scopeKey !== JSON.stringify(snapshot.scope)) return true;
  return Object.fromEntries(Object.entries(snapshot.auxiliary).filter(([id]) => isChipKey(id)));
}
