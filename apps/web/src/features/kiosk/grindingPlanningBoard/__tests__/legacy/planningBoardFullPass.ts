// The answers as they were computed by walking the whole list. Used only to compare.
import { planningBoardPartFieldsKey } from '../../sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardItem as Item } from '@raspi-system/shared-types';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function fullCompletionRows({ queuedItems, completionOverlay, mountOverlay, applyArrival, siteKey, seibanOrder, category, plant,
  scheduleSource, status, isPlaceholderData, scopeReady }: any) {
  const apply = (item: any) => {
    const mount = mountOverlay.get(item.itemId);
    if (mount?.siteKey === siteKey && mount?.itemRevision === item.itemRevision && !item.isCompleted) {
      item = { ...item, mountedResourceCd: mount.resourceCd, mountedPalletNo: mount.resourceCd ? mount.palletNo ?? null : null };
    }
    const overlay = completionOverlay.get(item.itemId);
    if (!overlay || overlay.siteKey !== siteKey) return item;
    const savedPiece = item.kind === 'piece' && overlay.saved;
    if (savedPiece && (item.pieceSetVersion ?? 0) >= (overlay.item.pieceSetVersion ?? 0)) {
      return overlay.clearMount && item.pieceSetVersion === overlay.item.pieceSetVersion && item.mountedResourceCd
        ? { ...item, mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null } : item;
    }
    if (item.completionSource === 'import' && !(savedPiece && (item.pieceSetVersion ?? 0) < (overlay.item.pieceSetVersion ?? 0))) return item;
    return { ...item, ...(overlay.clearMount ? { mountedResourceCd: null } : {}), ...(item.kind === 'piece' && overlay.item.ops?.length ? { completedOpNos: overlay.item.completedOpNos } : {}), ...(savedPiece ? { itemRevision: overlay.item.itemRevision, pieceSetVersion: overlay.item.pieceSetVersion } : {}), isCompleted: overlay.isCompleted, completionSource: overlay.completionSource };
  };
  const visible = (item: any) => isPlaceholderData || status === 'all' ||
    (status === 'incomplete' && item.quantityWarning) || item.isCompleted === (status === 'complete');
  const items = [...queuedItems];
  const itemIds = new Set(items.map(item => item.itemId));
  for (const [itemId, overlay] of completionOverlay) {
    if (overlay.plant !== plant) continue;
    const matchesSource = scheduleSource === 'both' || (isPlaceholderData || scopeReady === false
      ? overlay.scheduleSource === scheduleSource : seibanOrder?.includes(overlay.item.fseiban));
    if (overlay.item.kind !== 'piece' && !itemIds.has(itemId) && overlay.siteKey === siteKey &&
      (category === 'all' || overlay.category === category) && matchesSource) items.push(overlay.item);
  }
  const displayItems: Item[] = [], hiddenCompletedItems: Item[] = [], pieces: Item[] = [];
  for (const source of items) {
    const arrived = applyArrival(source), row = apply(arrived);
    if (arrived.kind === 'piece') pieces.push(arrived);
    if (visible(row)) displayItems.push(row);
    else if (row.isCompleted) hiddenCompletedItems.push(row);
  }
  return { displayItems, hiddenCompletedItems, pieces };
}

export function fullBlockedIds(pieces: any[], { writePending, bulkReady, exclusiveItemIds, completionPendingParentIds,
  completionPendingItemIds, mountPendingIds, localOperationEnabled, hasPendingItem }: any) {
  const disabled = new Set<string>([...completionPendingItemIds, ...mountPendingIds, ...exclusiveItemIds]);
  const queueable = new Set<string>();
  for (const item of pieces) {
    if (writePending || !bulkReady || !item.pieceId || item.pieceSetVersion == null || !item.parentItemId) disabled.add(item.itemId);
    else if (completionPendingParentIds.has(item.parentItemId)) {
      disabled.add(item.itemId);
      if (!localOperationEnabled && !completionPendingItemIds.has(item.itemId) && !mountPendingIds.has(item.itemId) && !hasPendingItem(item)) queueable.add(item.itemId);
    }
  }
  return { disabled: [...disabled].sort(), blocked: [...disabled].filter(id => !queueable.has(id)).sort() };
}

export function fullShelfItems(displayItems: Item[], hidden: Item[], queried: Item[], cutting: boolean) {
  const merged = new Map<string, any>();
  const laterIds = new Set([...hidden, ...queried].map(item => item.itemId));
  for (const source of [displayItems, hidden, queried]) for (const item of source as any[]) {
    if (source === displayItems && !item.isCompleted && !laterIds.has(item.itemId)) continue;
    const previous = merged.get(item.itemId);
    if (!previous) merged.set(item.itemId, item);
    else if (previous.isCompleted && item.isCompleted) {
      const fromShelf = cutting && source === queried;
      if (fromShelf && previous.sourceRowId !== item.sourceRowId) { merged.set(item.itemId, item); continue; }
      const completedAt = fromShelf && item.completedAt !== undefined ? item.completedAt : previous.completedAt ?? item.completedAt;
      merged.set(item.itemId, { ...previous, completedAt,
        completionBlinking: fromShelf ? item.completionBlinking : previous.completionBlinking,
        completionBlinkCreatedAt: fromShelf ? item.completionBlinkCreatedAt : previous.completionBlinkCreatedAt });
    }
  }
  return [...merged.values()].filter(item => item.isCompleted);
}

export function fullChainItems(rows: Item[], completed: Item[]) {
  const merged = new Map(rows.map(item => [item.itemId, item]));
  for (const item of completed) if (!merged.has(item.itemId)) merged.set(item.itemId, item);
  return [...merged.values()];
}

export function fullPageContent(items: any[], boardNames: Record<string, string | null>, activeFseibans: Set<string>, selected: Set<string>) {
  const itemsBySeiban = new Map<string, Item[]>();
  const machineNames = new Map(Object.entries(boardNames));
  for (const item of items) {
    itemsBySeiban.set(item.fseiban, [...itemsBySeiban.get(item.fseiban) ?? [], item]);
    if (item.machineName) machineNames.set(item.fseiban, item.machineName);
  }
  const visibleItems = items.filter(item => activeFseibans.has(item.fseiban));
  const specialDueCounts = { overnight: 0, today: 0 };
  for (const item of visibleItems) {
    const kind = item.pendingSpecialDue !== undefined ? item.pendingSpecialDue : item.specialDue?.kind;
    if (kind) specialDueCounts[kind as 'overnight' | 'today'] += 1;
  }
  const selectedIds = visibleItems.filter(item => !item.isCompleted && selected.has(item.itemId)).map(item => item.itemId);
  return { itemsBySeiban, machineNames, visibleItems, specialDueCounts, selectedIds };
}

export const fullPartKeys = (items: Item[]) => [...new Set(items.map(planningBoardPartFieldsKey))].sort();
