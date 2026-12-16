import type { ProductionSchedulePlant } from '../production-schedule/plant.js';
import { listMachines, saveMachineOrder } from './item-inventory-machines.js';
import type { InventoryToolScope, InventoryVariantField } from '@raspi-system/shared-types';
import { Prisma, PrismaClient, InventoryImportPayloadStatus } from '@prisma/client';
import { prisma as defaultPrisma } from '../../lib/prisma.js';
import type { InventoryOptionField } from './item-inventory.fields.js';
import type { InventoryActor } from './item-inventory.errors.js';
import { assertNfcUidAvailable, runSerializable, resolveUnit } from './item-inventory.helpers.js';
import { resolveTag, resolveCompartmentByLabelNumber, listTags, listLocations, listItems, deleteItem, deleteDrawer, deleteShelf, deleteTag, dismissImport, restoreImport, changeImportStatus, listPendingImports, listPendingImportSummaries, listImportMessages, setImportMessageDismissed, listHistory, dashboard, listUnits, createUnit, setItemUnit, updateItemDetails, createShelf, renameArea, createDrawer, upsertQuantityTag, upsertRestockTag } from './item-inventory-operations.js';
import { rotateImportPhoto, rotateInventoryItemPhoto, deleteImportPhoto, reorderImportPhotos, deleteInventoryItemPhoto, reorderInventoryItemPhotos } from './item-inventory-photos.js';
import { listToolFieldOptions, listToolFieldValues, addToolFieldValue, renameToolFieldValue, deleteToolFieldValue, toolValueVariants, mergeToolValueVariants, dismissToolValueVariants } from './item-inventory-tool-fields.js';
import { registerImport } from './item-inventory-import-registration.js';
import { setReorderPoint, setOrdered, bindCompartment, processTransaction, processTouchTransaction, processStockTransaction, cancelTransaction, correctStock, moveLocation, replaceItemTag } from './item-inventory-transactions.js';

export { INVENTORY_TOOL_FIELDS, INVENTORY_OPTION_FIELDS } from './item-inventory.fields.js';
export type { InventoryToolField, InventoryOptionField } from './item-inventory.fields.js';
export { InventoryInsufficientStockError, InventoryConflictError } from './item-inventory.errors.js';
export type { InventoryActor } from './item-inventory.errors.js';

export class ItemInventoryService {
  constructor(private readonly db: PrismaClient = defaultPrisma) {}

  private async assertNfcUidAvailable(uid: string, db: PrismaClient | Prisma.TransactionClient): Promise<void> { return assertNfcUidAvailable(uid, db); }

  private async serializable<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> { return runSerializable(this.db, work); }

  async setReorderPoint(id: string, reorderPoint: number | null, plant?: ProductionSchedulePlant) { return setReorderPoint(this.db, id, reorderPoint, plant); }

  async setOrdered(id: string, ordered: boolean, plant?: ProductionSchedulePlant) { return setOrdered(this.db, id, ordered, plant); }

  async resolveTag(uid: string, plant?: ProductionSchedulePlant) { return resolveTag(this.db, uid, plant); }

  async listMachines(clientId: string, plant?: ProductionSchedulePlant) { return listMachines(this.db, clientId, plant); }

  async saveMachineOrder(clientId: string, machineIds: string[], plant?: ProductionSchedulePlant) { return saveMachineOrder(this.db, clientId, machineIds, plant); }

  async resolveCompartmentByLabelNumber(labelNumber: number, plant?: ProductionSchedulePlant) { return resolveCompartmentByLabelNumber(this.db, labelNumber, plant); }

  async listTags(plant?: ProductionSchedulePlant) { return listTags(this.db, plant); }

  async listLocations(plant?: ProductionSchedulePlant) { return listLocations(this.db, plant); }

  async listMachineOptionalDepartments(): Promise<string[]> {
    const rows = await this.db.inventoryMachineOptionalDepartment.findMany({ orderBy: { department: 'asc' } });
    return rows.map(row => row.department);
  }

  async setDepartmentMachineRequired(department: string, machineRequired: boolean) {
    if (machineRequired) {
      await this.db.inventoryMachineOptionalDepartment.deleteMany({ where: { department } });
    } else {
      await this.db.inventoryMachineOptionalDepartment.upsert({ where: { department }, create: { department }, update: {} });
    }
    return { department, machineRequired };
  }


  async listItems(plant?: ProductionSchedulePlant, catalog = false) { return listItems(this.db, plant, catalog); }

  async deleteItem(itemId: string, plant?: ProductionSchedulePlant) { return deleteItem(this.db, itemId, plant); }

  async deleteDrawer(id: string, plant?: ProductionSchedulePlant) { return deleteDrawer(this.db, id, plant); }

  async deleteShelf(id: string, plant?: ProductionSchedulePlant) { return deleteShelf(this.db, id, plant); }

  async deleteTag(id: string, plant?: ProductionSchedulePlant) { return deleteTag(this.db, id, plant); }

  async dismissImport(id: string) { return dismissImport(this.db, id); }

  async restoreImport(id: string) { return restoreImport(this.db, id); }

  private async changeImportStatus(id: string, expectedStatus: InventoryImportPayloadStatus, status: InventoryImportPayloadStatus) { return changeImportStatus(this.db, id, expectedStatus, status); }

  async listPendingImports(plant?: ProductionSchedulePlant) { return listPendingImports(this.db, plant); }

  /** Pending candidates for the kiosk item list: newest first, one thumbnail each, no manifest or mail details. */
  async listPendingImportSummaries(plant?: ProductionSchedulePlant) { return listPendingImportSummaries(this.db, plant); }

  async rotateImportPhoto(payloadId: string, photoId: string) { return rotateImportPhoto(this.db, payloadId, photoId); }

  async rotateInventoryItemPhoto(itemId: string, photoId: string) { return rotateInventoryItemPhoto(this.db, itemId, photoId); }

  async deleteImportPhoto(payloadId: string, photoId: string) { return deleteImportPhoto(this.db, payloadId, photoId); }

  async reorderImportPhotos(payloadId: string, photoIds: string[]) { return reorderImportPhotos(this.db, payloadId, photoIds); }

  async deleteInventoryItemPhoto(itemId: string, photoId: string) { return deleteInventoryItemPhoto(this.db, itemId, photoId); }

  async reorderInventoryItemPhotos(itemId: string, photoIds: string[]) { return reorderInventoryItemPhotos(this.db, itemId, photoIds); }

  async setImportMessageDismissed(id: string, dismissed: boolean, plant?: ProductionSchedulePlant) { return setImportMessageDismissed(this.db, id, dismissed, plant); }

  async listImportMessages(plant?: ProductionSchedulePlant) { return listImportMessages(this.db, plant); }

  async listHistory(limit = 100, filter: { plant?: ProductionSchedulePlant; compartmentId?: string } = {}) { return listHistory(this.db, limit, filter); }

  /** Pre-registered choices plus values already used, for each field offered in the kiosk pop-up. */
  async listToolFieldOptions(scope: InventoryToolScope = 'default'): Promise<Record<InventoryOptionField, string[]>> { return listToolFieldOptions(this.db, scope); }

  /** Each field's choices with how many items use them, for the kiosk edit mode. */
  async listToolFieldValues(scope: InventoryToolScope = 'default'): Promise<Record<InventoryOptionField, Array<{ value: string; count: number }>>> { return listToolFieldValues(this.db, scope); }

  async addToolFieldValue(field: InventoryOptionField, value: string, scope: InventoryToolScope = 'default') { return addToolFieldValue(this.db, field, value, scope); }

  /** Rename a choice and every item that uses it, in one transaction. */
  async renameToolFieldValue(field: InventoryOptionField, from: string, to: string, scope: InventoryToolScope = 'default') { return renameToolFieldValue(this.db, field, from, to, scope); }

  /** Only a choice no item uses can be removed; otherwise it would come back from the items. */
  async deleteToolFieldValue(field: InventoryOptionField, value: string, scope: InventoryToolScope = 'default') { return deleteToolFieldValue(this.db, field, value, scope); }

  async dashboard(weeks: number, machine?: string, plant?: ProductionSchedulePlant, now = new Date()) { return dashboard(this.db, weeks, machine, now, plant); }

  async toolValueVariants(scope: InventoryToolScope = 'default') { return toolValueVariants(this.db, scope); }

  async mergeToolValueVariants(field: InventoryVariantField, to: string, from: string[], scope: InventoryToolScope = 'default') { return mergeToolValueVariants(this.db, field, to, from, scope, (field, from, to) => this.renameToolFieldValue(field, from, to, scope)); }

  async dismissToolValueVariants(field: InventoryVariantField, values: string[]) { return dismissToolValueVariants(this.db, field, values); }

  async listUnits() { return listUnits(this.db); }

  async createUnit(name: string) { return createUnit(this.db, name); }

  /** A unit must be one of the offered units; null returns the item to 個. */
  private async resolveUnit(unit: string | null): Promise<string | null> { return resolveUnit(this.db, unit); }

  async setItemUnit(itemId: string, unit: string | null) { return setItemUnit(this.db, itemId, unit); }

  /** Change one item's name and tool information; fields left out stay as they are. */
  async updateItemDetails(itemId: string, input: Partial<Record<InventoryOptionField, string>> & { unitPrice?: number | null }) { return updateItemDetails(this.db, itemId, input); }

  async createShelf(area: string, shelfNumber: number, plant?: ProductionSchedulePlant) { return createShelf(this.db, area, shelfNumber, plant); }

  /** Rename an area (every shelf in it). Drawers, compartments, stock and tags stay attached. */
  async renameArea(from: string, to: string, plant?: ProductionSchedulePlant) { return renameArea(this.db, from, to, plant); }

  async createDrawer(shelfId: string, drawerNumber: number, plant?: ProductionSchedulePlant) { return createDrawer(this.db, shelfId, drawerNumber, plant); }

  async upsertQuantityTag(uid: string, quantity: number) { return upsertQuantityTag(this.db, uid, quantity); }

  async upsertRestockTag(uid: string) { return upsertRestockTag(this.db, uid); }

  async registerImport(input: {
    plant?: ProductionSchedulePlant;
    payloadId: string;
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
    actor?: InventoryActor;
  }) { return registerImport(this.db, input); }

  async bindCompartment(input: {
    plant?: ProductionSchedulePlant;
    itemId: string;
    shelfId: string;
    drawerId: string;
    itemTagUid: string;
    initialQuantity: number;
    actor?: InventoryActor;
  }) { return bindCompartment(this.db, input); }

  async processTransaction(input: {
    itemTagUid: string;
    expectedCompartmentId?: string;
    quantityTagUid: string;
    restockTagUid?: string;
    restock: boolean;
    plant?: ProductionSchedulePlant;
    machineId?: string;
    idempotencyKey?: string;
    actor?: InventoryActor;
  }) { return processTransaction(this.db, input); }

  async processTouchTransaction(input: {
    compartmentId: string;
    quantity: number;
    restock?: boolean;
    expectedBeforeQuantity?: number;
    plant?: ProductionSchedulePlant;
    machineId?: string;
    idempotencyKey?: string;
    actor?: InventoryActor;
  }) { return processTouchTransaction(this.db, input); }

  private async processStockTransaction(
    input: { machineId?: string; restock?: boolean; expectedCompartmentId?: string; expectedBeforeQuantity?: number; idempotencyKey?: string; actor?: InventoryActor },
    resolveMovement: (tx: Prisma.TransactionClient) => Promise<{
      compartmentId: string;
      quantity: number;
      quantityTagId?: string;
      details: Prisma.InputJsonValue;
    }>,
  ) { return processStockTransaction(this.db, input, resolveMovement); }

  async cancelTransaction(id: string, actor: InventoryActor, options: { plant?: ProductionSchedulePlant; allowAnyClient?: boolean } = {}) { return cancelTransaction(this.db, id, actor, options); }

  async correctStock(
    compartmentId: string,
    desiredQuantity: number,
    actor: InventoryActor,
    note?: string,
    options: { plant?: ProductionSchedulePlant; expectedBeforeQuantity?: number } = {},
  ) { return correctStock(this.db, compartmentId, desiredQuantity, actor, note, options); }

  async moveLocation(compartmentId: string, drawerId: string, actor: InventoryActor, plant?: ProductionSchedulePlant) { return moveLocation(this.db, compartmentId, drawerId, actor, plant); }

  async replaceItemTag(compartmentId: string, uid: string, actor: InventoryActor, plant?: ProductionSchedulePlant) { return replaceItemTag(this.db, compartmentId, uid, actor, plant); }
}
