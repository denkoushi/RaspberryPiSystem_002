import { api } from '../http';

import type { ProductionSchedulePlant, InventoryToolScope, InventoryDashboard, InventoryValueVariants, InventoryVariantField, OverlayBBox } from '@raspi-system/shared-types';

function inventorySettingsHeaders(accessPassword?: string) {
  return accessPassword ? { 'x-kiosk-access-password': accessPassword } : undefined;
}

export type InventoryTagKind = 'ITEM' | 'QUANTITY' | 'RESTOCK';
export type InventoryMachine = { id: string; name: string; shortName: string | null; equipmentManagementNumber: string };
export async function getInventoryMachines(plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ machines: InventoryMachine[] }>('/item-inventory/machines', { params: { plant } });
  return data.machines;
}
export async function saveInventoryMachineOrder(machineIds: string[], plant: ProductionSchedulePlant = 'mishima') {
  await api.put('/item-inventory/machines/order', { machineIds, plant });
}
export type InventoryPhoto = { id: string; photoIndex: number; photoUrl: string; originalFilename: string };
export type InventoryImportPhoto = { id: string; photoIndex: number; filename: string; photoUrl: string; sha256: string };
type InventoryItemFields = {
  id: string;
  itemCode: string;
  name: string;
  model: string | null;
  usage: string | null;
  category: string | null;
  area: string | null;
  note: string | null;
  /** Unit the item is counted in; null means 個. */
  unit: string | null;
  unitPrice?: number | null;
  maker?: string | null;
  toolName?: string | null;
  workMaterial?: string | null;
  toolSize?: string | null;
  photos: InventoryPhoto[];
};
export type InventoryItemSummary = InventoryItemFields;
export type InventoryItem = InventoryItemFields & {
  compartments: InventoryCompartment[];
};
export type InventoryCompartment = {
  id: string;
  labelNumber: number;
  stockQuantity: number;
  reorderPoint: number | null;
  reorderedAt: string | null;
  area: string;
  shelfNumber: number;
  drawerNumber: number;
  itemTagUid: string | null;
  item: InventoryItemSummary;
  /** When this drawer was last issued (item list only); null if never. */
  lastIssuedAt?: string | null;
};
export type InventoryTag = {
  id: string;
  uid: string;
  kind: InventoryTagKind;
  quantity: number | null;
  compartment: InventoryCompartment | null;
  machine?: never;
};
export type ResolvedInventoryTag = InventoryTag | { kind: 'MACHINE'; machine: Pick<InventoryMachine, 'id' | 'name' | 'shortName'>; id?: never; uid?: never; quantity?: never; compartment?: never };
export type InventoryShelf = {
  id: string;
  area: string;
  shelfNumber: number;
  drawers: Array<{
    id: string;
    drawerNumber: number;
    shelf: { area: string; shelfNumber: number };
    compartments: InventoryCompartment[];
  }>;
};
export type InventoryImport = {
  id: string;
  sourceItemId: number;
  area: string;
  category: string | null;
  note: string | null;
  manifest: unknown;
  status: string;
  createdAt: string;
  photos: InventoryImportPhoto[];
  messages: Array<{ gmailMessageId: string; outcome: string; errorMessage: string | null }>;
};
/** A pending candidate as the daily item list shows it; details need the settings password. */
export type InventoryImportSummary = {
  id: string;
  sourceItemId: number;
  area: string;
  category: string | null;
  createdAt: string;
  photoUrl: string | null;
  photoCount: number;
};
export type InventoryHistoryEntry = {
  id: string;
  machine?: Pick<InventoryMachine, 'id' | 'name' | 'shortName'> | null;
  action: string;
  inventoryItemId: string;
  compartmentId: string | null;
  clientId: string | null;
  delta: number;
  beforeQuantity: number;
  afterQuantity: number;
  createdAt: string;
  inventoryItem: { itemCode: string; name: string };
  compartment: { drawer: { shelf: { area: string; shelfNumber: number }; drawerNumber: number } } | null;
};

// Older APIs return movement rows without the relations included by history.
export type InventoryMovementTransaction = Omit<InventoryHistoryEntry, 'inventoryItem' | 'compartment'>
  & Partial<Pick<InventoryHistoryEntry, 'inventoryItem' | 'compartment'>>;

export async function resolveInventoryTag(uid: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ tag: ResolvedInventoryTag | null }>('/item-inventory/tags/resolve', { params: { plant, uid } });
  return data.tag;
}

export async function resolveInventoryLabelNumber(labelNumber: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ tag: InventoryTag }>(`/item-inventory/compartments/by-label/${labelNumber}`, { params: { plant } });
  return data.tag;
}

export type InventoryToolFieldSuggestion = { model: string[]; maker: string[]; status: 'ok' | 'unavailable' };
export async function suggestInventoryToolFields(input: { source: 'import'; payloadId: string; photoId: string } | { source: 'item'; itemId: string; photoId: string }, accessPassword?: string) {
  const { data } = await api.post<InventoryToolFieldSuggestion>('/item-inventory/import-photos/suggest-tool-fields', input, {
    headers: inventorySettingsHeaders(accessPassword), timeout: 35000,
  });
  return data;
}

export type InventoryPhotoSource = { source: 'import'; payloadId: string } | { source: 'item'; itemId: string };
export type InventoryPhotoRegionResult = { candidates: string[]; status: 'ok' | 'unavailable' };
export async function readInventoryPhotoRegion(input: InventoryPhotoSource & { photoId: string; bbox: OverlayBBox }, accessPassword?: string, signal?: AbortSignal) {
  const { data } = await api.post<InventoryPhotoRegionResult>('/item-inventory/photos/read-region', input, {
    headers: inventorySettingsHeaders(accessPassword), timeout: 35000, signal,
  });
  return data;
}

export async function setInventoryReorderPoint(id: string, reorderPoint: number | null, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.put(`/item-inventory/compartments/${id}/reorder-point`, { plant, reorderPoint }, { headers: inventorySettingsHeaders(accessPassword) });
  return data;
}

export async function setInventoryOrdered(id: string, ordered: boolean, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.put(`/item-inventory/compartments/${id}/ordered`, { plant, ordered }, { headers: inventorySettingsHeaders(accessPassword) });
  return data;
}

export async function restockInventoryCompartment(input: { id: string; quantity: number; idempotencyKey: string }, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.post<{ transaction: InventoryMovementTransaction; replayed: boolean }>(`/item-inventory/compartments/${input.id}/restock`, { plant, quantity: input.quantity, idempotencyKey: input.idempotencyKey }, { headers: inventorySettingsHeaders(accessPassword) });
  return data;
}

export async function getInventoryItems(plant: ProductionSchedulePlant = 'mishima', catalog = false) {
  const { data } = await api.get<{ items: InventoryItem[] }>('/item-inventory/items', { params: { plant, catalog: catalog || undefined } });
  return data.items;
}

export async function getInventoryLocations(plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ locations: InventoryShelf[] }>('/item-inventory/locations', { params: { plant } });
  return data.locations;
}

export type InventoryUnit = { id: string; name: string };

export const INVENTORY_TOOL_FIELDS = ['maker', 'toolName', 'workMaterial', 'toolSize'] as const;
export type InventoryToolField = (typeof INVENTORY_TOOL_FIELDS)[number];
/** Fields with a pick list on the kiosk: 名前 (name), the tool fields, 型式 (model) and 用途 (usage). */
export type InventoryToolFieldOptions = Record<'name' | InventoryToolField | 'model' | 'usage', string[]>;

export async function getInventoryToolFieldOptions(scope: InventoryToolScope = 'default') {
  const { data } = await api.get<{ options: InventoryToolFieldOptions }>('/item-inventory/tool-field-options', { params: { scope } });
  return data.options;
}

export type InventoryOptionField = keyof InventoryToolFieldOptions;
export type InventoryToolFieldValue = { value: string; count: number };
export type InventoryToolFieldValues = Record<InventoryOptionField, InventoryToolFieldValue[]>;

/** Choices with how many items use each, for the pop-up edit mode (setup PIN required). */
export async function getInventoryToolFieldValues(accessPassword?: string, scope: InventoryToolScope = 'default') {
  const { data } = await api.get<{ values: InventoryToolFieldValues }>('/item-inventory/tool-field-values', {
    params: { scope }, headers: inventorySettingsHeaders(accessPassword)
  });
  return data.values;
}

export async function addInventoryToolFieldValue(field: InventoryOptionField, value: string, accessPassword?: string, scope: InventoryToolScope = 'default') {
  const { data } = await api.post<{ field: InventoryOptionField; value: string }>('/item-inventory/tool-field-values', { field, value, scope }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

/** Renames the choice and every item that uses it. */
export async function renameInventoryToolFieldValue(field: InventoryOptionField, from: string, to: string, accessPassword?: string, scope: InventoryToolScope = 'default') {
  const { data } = await api.put<{ field: InventoryOptionField; value: string; updatedItems: number }>('/item-inventory/tool-field-values', { field, from, to, scope }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function deleteInventoryToolFieldValue(field: InventoryOptionField, value: string, accessPassword?: string, scope: InventoryToolScope = 'default') {
  const { data } = await api.delete<{ field: InventoryOptionField; value: string }>('/item-inventory/tool-field-values', {
    params: { field, value, scope },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function getInventoryUnits() {
  const { data } = await api.get<{ units: InventoryUnit[] }>('/item-inventory/units');
  return data.units;
}

export async function createInventoryUnit(name: string, accessPassword?: string) {
  const { data } = await api.post<{ unit: InventoryUnit }>('/item-inventory/units', { name }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.unit;
}

export async function setInventoryItemUnit(itemId: string, unit: string | null, accessPassword?: string) {
  const { data } = await api.put(`/item-inventory/items/${itemId}/unit`, { unit }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

/** Changes one item's name and tool information; fields left out stay as they are. */
export async function updateInventoryItemDetails(itemId: string, details: Partial<Record<InventoryOptionField, string>> & { unitPrice?: number | null }, accessPassword?: string) {
  const { data } = await api.put(`/item-inventory/items/${itemId}/details`, details, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function getInventoryTags(plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ tags: InventoryTag[] }>('/item-inventory/tags', { params: { plant } });
  return data.tags;
}

export async function getInventoryImportSummaries(plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ imports: InventoryImportSummary[] }>('/item-inventory/import-summaries', { params: { plant } });
  return data.imports;
}

export async function getInventoryImports(accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ imports: InventoryImport[] }>('/item-inventory/imports', {
    params: { plant },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.imports;
}

export async function deleteInventoryImportPhoto(payloadId: string, photoId: string, accessPassword?: string) {
  const { data } = await api.delete<{ result: unknown }>(`/item-inventory/imports/${payloadId}/photos/${photoId}`, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function reorderInventoryImportPhotos(payloadId: string, photoIds: string[], accessPassword?: string) {
  const { data } = await api.put<{ result: unknown }>(`/item-inventory/imports/${payloadId}/photos/order`, { photoIds }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function deleteInventoryItemPhoto(itemId: string, photoId: string, accessPassword?: string) {
  const { data } = await api.delete<{ result: unknown }>(`/item-inventory/items/${itemId}/photos/${photoId}`, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function deleteInventoryItem(itemId: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.delete<{ result: unknown }>(`/item-inventory/items/${itemId}`, {
    params: { plant },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function reorderInventoryItemPhotos(itemId: string, photoIds: string[], accessPassword?: string) {
  const { data } = await api.put<{ result: unknown }>(`/item-inventory/items/${itemId}/photos/order`, { photoIds }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function getInventoryHistory(limit = 100, compartmentId?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ history: InventoryHistoryEntry[] }>('/item-inventory/history', {
    params: { limit, compartmentId, plant },
  });
  return data.history;
}

export async function getInventoryImportMessages(accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<{ messages: Array<{ id: string; gmailMessageId: string; outcome: string; errorMessage: string | null; updatedAt: string }> }>('/item-inventory/import-messages', {
    params: { plant },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.messages;
}

export async function ingestInventoryMail(messageId?: string) {
  const { data } = await api.post<{ result: unknown }>('/item-inventory/ingest', messageId ? { messageId } : {});
  return data.result;
}

export async function setInventoryImportMessageDismissed(id: string, dismissed: boolean, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.put(`/item-inventory/import-messages/${id}/dismissed`, { plant, dismissed }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function retryInventoryImportMessage(id: string, accessPassword?: string) {
  const { data } = await api.post(`/item-inventory/import-messages/${id}/retry`, undefined, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function registerInventoryImport(id: string, input: {
  mode: 'NEW_ITEM' | 'EXISTING_ITEM';
  itemId?: string;
  name?: string;
  model?: string;
  usage?: string;
  shelfId?: string;
  drawerId?: string;
  itemTagUid?: string;
  initialQuantity?: number;
  reviewNote?: string;
  unit?: string | null;
  maker?: string;
  toolName?: string;
  workMaterial?: string;
  toolSize?: string;
}, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.post<{ result: { mode: 'NEW_ITEM' | 'EXISTING_ITEM'; item: Omit<InventoryItemSummary, 'photos'>; compartment?: { id: string; labelNumber: number } } }>(`/item-inventory/imports/${id}/register`, { ...input, plant }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function bindInventoryCompartment(input: {
  itemId: string;
  shelfId: string;
  drawerId: string;
  itemTagUid: string;
  initialQuantity: number;
}, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.post<{ result: unknown }>('/item-inventory/compartments', { ...input, plant }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function createInventoryShelf(input: { plant?: ProductionSchedulePlant; area: string; shelfNumber: number }, accessPassword?: string) {
  const { data } = await api.post('/item-inventory/locations/shelves', input, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function renameInventoryArea(from: string, to: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.put<{ renamed: number; area: string }>('/item-inventory/locations/areas', { from, to, plant }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function createInventoryDrawer(input: { shelfId: string; drawerNumber: number }, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.post('/item-inventory/locations/drawers', { ...input, plant }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function registerInventoryQuantityTag(input: { uid: string; quantity: number }, accessPassword?: string) {
  const { data } = await api.post('/item-inventory/tags/quantity', input, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function registerInventoryRestockTag(uid: string, accessPassword?: string) {
  const { data } = await api.post('/item-inventory/tags/restock', { uid }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function processInventoryTransaction(input: {
  itemTagUid: string;
  expectedCompartmentId?: string;
  plant?: ProductionSchedulePlant;
  machineId?: string;
  quantityTagUid: string;
  restockTagUid?: string;
  restock: boolean;
  idempotencyKey: string;
}) {
  const { data } = await api.post<{ transaction: InventoryMovementTransaction; replayed?: boolean }>('/item-inventory/transactions', input);
  return data;
}

export async function processInventoryTouchTransaction(input: {
  compartmentId: string;
  plant?: ProductionSchedulePlant;
  machineId?: string;
  quantity: number;
  restock?: boolean;
  expectedBeforeQuantity?: number;
  idempotencyKey?: string;
}) {
  const { data } = await api.post<{ transaction: InventoryMovementTransaction; replayed: boolean }>('/item-inventory/touch-transactions', input);
  return data;
}

export async function deleteInventoryDrawer(id: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.delete<{ result: { id: string } }>(`/item-inventory/drawers/${id}`, {
    params: { plant },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function deleteInventoryShelf(id: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.delete<{ result: { id: string } }>(`/item-inventory/shelves/${id}`, {
    params: { plant },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function deleteInventoryTag(id: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.delete<{ result: { id: string } }>(`/item-inventory/tags/${id}`, {
    params: { plant },
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function dismissInventoryImport(id: string, accessPassword?: string) {
  const { data } = await api.post<{ result: { id: string; status: 'DISMISSED' } }>(`/item-inventory/imports/${id}/dismiss`, undefined, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function restoreInventoryImport(id: string, accessPassword?: string) {
  const { data } = await api.post<{ result: { id: string; status: 'PENDING' } }>(`/item-inventory/imports/${id}/restore`, undefined, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function cancelInventoryTransaction(id: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.post<{ transaction: InventoryMovementTransaction }>(`/item-inventory/transactions/${id}/cancel`, { plant }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function correctInventoryStock(
  input: { compartmentId: string; desiredQuantity: number; expectedBeforeQuantity?: number; note?: string },
  accessPassword?: string,
  plant: ProductionSchedulePlant = 'mishima',
) {
  const { data } = await api.post<{ transaction: InventoryHistoryEntry }>('/item-inventory/corrections', { ...input, plant }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function moveInventoryCompartment(id: string, drawerId: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.put(`/item-inventory/compartments/${id}/location`, { plant, drawerId }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export async function replaceInventoryItemTag(id: string, uid: string, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.put(`/item-inventory/compartments/${id}/tag`, { plant, uid }, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data;
}

export function inventoryThumbnailUrl(photoUrl: string): string {
  if (!photoUrl.startsWith('/api/storage/photos/')) return photoUrl;
  return photoUrl.replace('/api/storage/photos/', '/storage/thumbnails/').replace(/\.jpg$/i, '_thumb.jpg');
}

export async function getInventoryDashboard(weeks: number, machine: string | undefined, accessPassword?: string, plant: ProductionSchedulePlant = 'mishima') {
  const { data } = await api.get<InventoryDashboard>('/item-inventory/dashboard', { params: { weeks, machine, plant }, headers: inventorySettingsHeaders(accessPassword) });
  return data;
}
export async function getInventoryValueVariants(accessPassword?: string, scope: InventoryToolScope = 'default') {
  const { data } = await api.get<InventoryValueVariants>('/item-inventory/tool-value-variants', { params: { scope }, headers: inventorySettingsHeaders(accessPassword) });
  return data;
}
export async function mergeInventoryValueVariants(input: { scope?: InventoryToolScope; field: InventoryVariantField; to: string; from: string[] }, accessPassword: string) {
  const { data } = await api.post('/item-inventory/tool-value-variants/merge', input, { headers: inventorySettingsHeaders(accessPassword) });
  return data;
}
export async function dismissInventoryValueVariants(input: { field: InventoryVariantField; values: string[] }, accessPassword: string) {
  const { data } = await api.post('/item-inventory/tool-value-variants/dismiss', input, { headers: inventorySettingsHeaders(accessPassword) });
  return data;
}

export async function rotateInventoryImportPhoto(payloadId: string, photoId: string, accessPassword?: string) {
  const { data } = await api.post<{ result: { photoId: string; photoUrl: string } }>(`/item-inventory/imports/${payloadId}/photos/${photoId}/rotate`, undefined, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function rotateInventoryItemPhoto(itemId: string, photoId: string, accessPassword?: string) {
  const { data } = await api.post<{ result: { photoId: string; photoUrl: string } }>(`/item-inventory/items/${itemId}/photos/${photoId}/rotate`, undefined, {
    headers: inventorySettingsHeaders(accessPassword)
  });
  return data.result;
}

export async function getInventoryMachineOptionalDepartments() {
  const { data } = await api.get<{ departments: string[] }>('/item-inventory/machine-optional-departments');
  return data.departments;
}

export async function setInventoryDepartmentMachineRequired(input: { department: string; machineRequired: boolean }, accessPassword?: string) {
  const { data } = await api.put('/item-inventory/machine-optional-departments', input, { headers: inventorySettingsHeaders(accessPassword) });
  return data;
}
