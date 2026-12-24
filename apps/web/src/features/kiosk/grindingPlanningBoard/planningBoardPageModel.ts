import { GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT, grindingPlanningBoardLaneKey, savedPlanningBoardAlternateRank } from '@raspi-system/shared-types';

import { planningBoardItemResource } from './planningBoardItemResource';
import { resolveGrindingPlanningBoardDueDate } from './sortGrindingPlanningBoardItems';

import type { PlanningBoardOrderMetrics } from './gantt/planningBoardAutoOrder';
import type { EnteredOrderPatch } from './gantt/planningBoardEnteredOrder';
import type { GanttLayout, GanttLayoutOptions } from './gantt/planningBoardGanttLayout';
import type { UnitOrderMethod, UnitOrderResourceChange } from './gantt/planningBoardUnitOrder';
import type { PlanningBoardAllocation } from './types';
import type { PlanningBoardDisplayItem } from './usePlanningBoardWriteQueue';
import type { PlanningBoardPlant } from '../../../api/domains/production-schedule/grinding-planning-board';
import type {
  GrindingPlanningBoardCategory, GrindingPlanningBoardDueScope, GrindingPlanningBoardDueScopeSnapshot,
  GrindingPlanningBoardItem, GrindingPlanningBoardOverrideItemRequest, GrindingPlanningBoardResponse, GrindingPlanningBoardScheduleSource
} from '@raspi-system/shared-types';

export type CompletionOverlay = {
  isCompleted: boolean;
  completionSource: GrindingPlanningBoardItem['completionSource'];
  item: GrindingPlanningBoardItem;
  siteKey: string;
  category: GrindingPlanningBoardCategory;
  plant?: PlanningBoardPlant;
  scheduleSource: GrindingPlanningBoardScheduleSource;
  snapshotId: string;
  saved?: boolean;
  clearMount?: boolean;
  staleSnapshotId?: string;
};

export type ResourceOrderSnapshot = { movedIds?: string[]; resourceCd: string; itemIds: string[]; pin?: { itemId: string; pinned: boolean } };
export function planningBoardOverrideResources(items: readonly GrindingPlanningBoardItem[], patches: ReadonlyMap<string, GrindingPlanningBoardOverrideItemRequest>) {
  return items.flatMap(item => {
    const target = patches.get(item.itemId)?.resourceCd;
    const source = planningBoardItemResource(item);
    return target === undefined ? [source] : [source, target ?? item.originalResourceCd];
  });
}

export function parsePlanningBoardRevision(revision: string) {
  try {
    const value = JSON.parse(revision) as { boardVersion?: unknown; orderHash?: unknown } | null;
    return typeof value?.boardVersion === 'number' && typeof value.orderHash === 'string'
      ? { boardVersion: value.boardVersion, orderHash: value.orderHash } : undefined;
  } catch { return undefined; }
}

export function isOlderPlanningBoardRevision(candidate: string, current: string) {
  const a = parsePlanningBoardRevision(candidate), b = parsePlanningBoardRevision(current);
  return a != null && b != null && a.boardVersion < b.boardVersion;
}

export function refreshedPlanningEditorItems(originals: readonly GrindingPlanningBoardItem[], current: readonly GrindingPlanningBoardItem[]) {
  const byId = new Map(current.map((item) => [item.itemId, item]));
  const items = originals.map((item) => byId.get(item.itemId));
  return items.every((item): item is GrindingPlanningBoardItem => Boolean(item && !item.isCompleted)) ? items : [];
}

export type OrderPreview = { options: GanttLayoutOptions; sourceRevision: string; laneRevisions?: GrindingPlanningBoardResponse['laneRevisions']; current: Record<string, string[]>;
  layout: { value: GanttLayout; scale: number; options: GanttLayoutOptions; laneOrder: Record<string, string[]> };
  proposal: Record<string, string[]>; method?: UnitOrderMethod; resourceChanges?: UnitOrderResourceChange[]; before: PlanningBoardOrderMetrics; after: PlanningBoardOrderMetrics };

export type ResourceOrderHistory = { testBarUndo?: { item: import('@raspi-system/shared-types').GrindingPlanningBoardTestBar; action: 'delete' | 'restore'; restoreAfterItemId?: string | null }; id: number; scope: string; orders: ResourceOrderSnapshot[];
  enteredUndo?: EnteredOrderPatch[]; shelfItemId?: string; shelfOnly?: true;
  // With alternateRank, the lane is restored by that rank alone: a move leaves the other ranks there unchanged.
  restoreResources?: ResourceRestore[] };

type ResourceRestore = { itemId: string; resourceCd: string | null; alternateRank?: number | null };

export function resourceOrderLimit(revisions: GrindingPlanningBoardResponse['laneRevisions'], ...resources: (string | null)[]) {
  return resources.every(cd => revisions?.[grindingPlanningBoardLaneKey(cd)]) ? GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ID_LIMIT : GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT;
}

/** Records the rank only when the source lane is too long to resend and the API accepts a rank for the item (cutting only). */
export function resourceRestore(item: GrindingPlanningBoardItem, resourceCd: string | null, laneSize: number, category: GrindingPlanningBoardCategory | undefined, revisions?: GrindingPlanningBoardResponse['laneRevisions']): ResourceRestore {
  const byRank = laneSize > resourceOrderLimit(revisions, resourceCd) && (category === 'cutting' || item.alternateRank == null);
  return { itemId: item.itemId, resourceCd, ...(byRank ? { alternateRank: item.alternateRank ?? null } : {}) };
}

/** An unranked item needs no rank in the request: changing the resource already clears it. */
export function resourceRestoreRequest(restore: ResourceRestore, item: GrindingPlanningBoardItem): GrindingPlanningBoardOverrideItemRequest {
  return { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, resourceCd: restore.resourceCd,
    ...(restore.alternateRank == null ? {} : { alternateRank: restore.alternateRank }) };
}

/** The API accepts ranks in an override only when the write is marked as an order write. */
export function rankedOverrideMark(requests: readonly GrindingPlanningBoardOverrideItemRequest[]): { entryOrder?: true; movedIds?: string[] } {
  const movedIds = requests.filter((request) => request.alternateRank != null).map((request) => request.itemId);
  return movedIds.length ? { entryOrder: true, movedIds } : {};
}

/** Puts the item back between its original neighbours in its origin lane, and takes it out of any other lane. */
export function returnItemToOrigin(snapshot: ResourceOrderSnapshot, origin: ResourceOrderSnapshot, itemId: string): ResourceOrderSnapshot {
  const itemIds = snapshot.itemIds.filter((id) => id !== itemId);
  if (snapshot.resourceCd === origin.resourceCd) {
    const index = origin.itemIds.indexOf(itemId);
    const members = new Set(itemIds);
    const next = origin.itemIds.slice(index + 1).find((id) => members.has(id));
    const prior = origin.itemIds.slice(0, index).filter((id) => members.has(id)).at(-1);
    itemIds.splice(next ? itemIds.indexOf(next) : prior ? itemIds.indexOf(prior) + 1 : index, 0, itemId);
  }
  return { ...snapshot, itemIds, movedIds: [itemId] };
}

/** Drops the shelf drop that was returned, and keeps the returned item in its origin lane for later undos. */
export function forgetShelfReturn(history: ResourceOrderHistory[], returned: ResourceOrderHistory, itemId: string): ResourceOrderHistory[] {
  return history.flatMap((entry) => {
    if (entry.id === returned.id) return [];
    if (entry.id < returned.id || entry.scope !== returned.scope || !entry.orders.length) return [entry];
    const orders = entry.orders.map((order) => returnItemToOrigin(order, returned.orders[0]!, itemId)).filter((order) => order.itemIds.length);
    const restoreResources = entry.restoreResources?.filter((move) => move.itemId !== itemId);
    return orders.length || restoreResources?.length ? [{ ...entry, orders, restoreResources }] : [];
  });
}

/** Drops the resource restores that were saved, along with the lanes they already put back by rank. */
export function forgetRestoredResources(history: ResourceOrderHistory[], id: number, lanesByRank: ReadonlySet<string>): ResourceOrderHistory[] {
  return history.flatMap((entry) => {
    if (entry.id !== id) return [entry];
    const orders = entry.orders.filter((order) => !lanesByRank.has(order.resourceCd));
    return orders.length ? [{ ...entry, orders, restoreResources: undefined }] : [];
  });
}

export function appendResourceOrderHistory(history: ResourceOrderHistory[], entry: ResourceOrderHistory): ResourceOrderHistory[] {
  const undoable = [...history.filter((previous) => !previous.shelfOnly), entry];
  const expired = undoable.slice(0, -10).filter((previous) => previous.shelfItemId).map((previous) => ({ ...previous, shelfOnly: true as const }));
  // Shelf returns stay possible for the most recent placements only.
  return [...[...history.filter((previous) => previous.shelfOnly), ...expired].slice(-20), ...undoable.slice(-10)];
}

export const EMPTY_ITEMS: GrindingPlanningBoardItem[] = [];
export const EMPTY_ORDER: string[] = [];

export const todayJst = () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const values = new Map(parts.map((part) => [part.type, part.value]));
  return `${values.get('year')}-${values.get('month')}-${values.get('day')}`;
};

export function addUtcDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function displayedDue(item: GrindingPlanningBoardItem, allocation: PlanningBoardAllocation): string | null {
  return resolveGrindingPlanningBoardDueDate(item, allocation);
}

export function defaultDueDateFor(items: readonly GrindingPlanningBoardItem[], allocation: PlanningBoardAllocation): string {
  const currentDates = items
    .map((item) => displayedDue(item, allocation))
    .filter((date): date is string => Boolean(date));
  const base = [...currentDates, todayJst()].sort().at(-1) ?? todayJst();
  return addUtcDays(base, 1);
}

export type DueMode = 'none' | 'date' | 'offsetDays' | 'restore';
export type ResourceChoice = 'unchanged' | 'restore' | string;
export type FeedbackKind = 'processing' | 'success' | 'error';

export type DuePickerState = {
  fseiban: string;
  value: string;
  scope: GrindingPlanningBoardDueScope;
  snapshot: Pick<GrindingPlanningBoardDueScopeSnapshot, 'sourceGenerationToken' | 'scopeRevision'>;
};

export type PendingDueScopeUpdate = {
  fseiban: string;
  scope: GrindingPlanningBoardDueScope;
  dueDate: string;
  baseScopeRevision: string;
  responseScopeRevision: string | null;
};

/** The mount a bar showed when the user grabbed it; sent as the expectation when the drop moves it. */
export type GrabbedMount = { mountedResourceCd: string | null };

export function grabbedMountOf(item: Pick<GrindingPlanningBoardItem, 'mountedResourceCd'>): GrabbedMount {
  return { mountedResourceCd: item.mountedResourceCd ?? null };
}

type ResourceSeen = { effectiveResourceCd?: string | null; originalResourceCd?: string | null };

/** Where a request puts the bar, by the server's rule: a null resource means back to the original. */
function resolveResourceChange<S extends ResourceSeen>(seen: S, request: Pick<GrindingPlanningBoardOverrideItemRequest, 'resourceCd'>) {
  const nextResource: S['effectiveResourceCd'] | S['originalResourceCd'] | string = request.resourceCd === undefined ? seen.effectiveResourceCd : request.resourceCd ?? seen.originalResourceCd;
  return { nextResource, resourceChanged: request.resourceCd !== undefined && nextResource !== seen.effectiveResourceCd };
}

/** A move or removal drops the mount, so it carries the mount the user saw; a screen that missed another screen's mount is refused instead of erasing it. */
export function withExpectedMount<T extends Pick<GrindingPlanningBoardOverrideItemRequest, 'mountedResourceCd' | 'resourceCd' | 'entered' | 'expectedMountedResourceCd'>>(
  request: T, seen: ResourceSeen & { mountedResourceCd?: string | null }, requireExpected = false
): T & { expectedMountedResourceCd?: string | null } {
  if (requireExpected && request.expectedMountedResourceCd === undefined) return { ...request, expectedMountedResourceCd: seen.mountedResourceCd ?? null };
  if (request.mountedResourceCd !== undefined || request.expectedMountedResourceCd !== undefined) return request;
  const { resourceChanged } = resolveResourceChange(seen, request);
  if (!resourceChanged && request.entered !== false) return request;
  return { ...request, expectedMountedResourceCd: seen.mountedResourceCd ?? null };
}

export function applyOptimisticOverride(
  item: GrindingPlanningBoardItem,
  request: GrindingPlanningBoardOverrideItemRequest
): PlanningBoardDisplayItem {
  const { nextResource, resourceChanged } = resolveResourceChange(item, request);

  let nextDue = item.effectiveDueDate;
  let dueChanged = false;
  if (request.due?.kind === 'date') {
    nextDue = request.due.date;
    dueChanged = nextDue !== item.effectiveDueDate;
  } else if (request.due?.kind === 'offsetDays') {
    const base = item.effectiveDueDate ?? item.originalDueDate ?? todayJst();
    nextDue = addUtcDays(base, request.due.days);
    dueChanged = nextDue !== item.effectiveDueDate;
  } else if (request.due?.kind === 'restore') {
    nextDue = item.originalDueDate;
    dueChanged = nextDue !== item.effectiveDueDate;
  }

  return {
    ...item,
    effectiveResourceCd: nextResource,
    ...(resourceChanged || request.entered === false ? { mountedResourceCd: null } : {}),
    effectiveDueDate: nextDue,
    ...(request.entered === undefined ? {} : { entered: request.entered }),
    alternateRank: savedPlanningBoardAlternateRank({ requested: request.alternateRank, resourceChanged, dueChanged, entered: item.entered, current: item.alternateRank }),
    specialDue: request.specialDue === null ? null : item.specialDue,
    ...(request.specialDue !== undefined ? { pendingSpecialDue: request.specialDue } : {})
  };
}

/** The category (研削/切削) of the resource an item originally belongs to. */
export function planningBoardItemCategory<C extends string>(resourceCategories: Readonly<Record<string, C>> | undefined, item: { originalResourceCd?: string | null }): C | undefined {
  return resourceCategories?.[item.originalResourceCd ?? ''];
}
