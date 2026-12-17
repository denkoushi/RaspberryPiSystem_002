import { productionSchedulePlantSchema } from '../../services/production-schedule/plant.js';
import { overlayRegionBBoxSchema } from '@raspi-system/shared-types';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { normalizeClientKey } from '../../lib/client-key.js';
import { authorizeKioskClientKeyOrJwtRoles } from '../../lib/kiosk-document-auth.js';
import { prisma } from '../../lib/prisma.js';
import { PhotoRegionReadService } from '../../services/item-inventory/photo-region-read.service.js';
import { ToolFieldSuggestionService } from '../../services/item-inventory/tool-field-suggestion.service.js';
import { ApiError } from '../../lib/errors.js';
import { requireClientDevice } from '../kiosk/shared.js';
import { BackupConfigLoader } from '../../services/backup/backup-config.loader.js';
import { getItemInventoryServices } from '../../services/item-inventory/item-inventory-service.factory.js';
import { DEFAULT_INVENTORY_PLANT } from '../../services/item-inventory/item-inventory.helpers.js';
import { INVENTORY_OPTION_FIELDS } from '../../services/item-inventory/item-inventory.service.js';
import {
  SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION,
  verifyDueManagementAccessPassword
} from '../../services/production-schedule/production-schedule-settings.service.js';

const uidQuery = z.object({ uid: z.string().trim().min(1).max(256) });
const idParams = z.object({ id: z.string().guid() });
const importPhotoParams = z.object({ payloadId: z.string().guid(), photoId: z.string().guid() });
const itemPhotoParams = z.object({ itemId: z.string().guid(), photoId: z.string().guid() });
const compartmentParams = z.object({ id: z.string().guid() });
const labelNumberParams = z.object({
  labelNumber: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().positive().max(2147483647)),
});
const manage = authorizeRoles('ADMIN', 'MANAGER');
const read = async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
  await authorizeKioskClientKeyOrJwtRoles(request, reply, ['ADMIN', 'MANAGER', 'VIEWER']);
};
const inventorySettingsRateLimit = { max: 10, timeWindow: '1 minute' };
const inventorySettingsFailedAttemptLimit = 10;
const inventorySettingsFailedAttempts = new Map<string, { count: number; resetAt: number }>();

const adminAuthorizedRequests = new WeakSet<FastifyRequest>();

function inventorySettingsAttemptKey(request: FastifyRequest): string {
  // Use the same normalization as the client key lookup, so one terminal has one counter.
  const clientKey = normalizeClientKey(request.headers['x-client-key']) ?? '';
  return `${request.ip}:${clientKey}`;
}

function pruneInventorySettingsFailedAttempts(now: number): void {
  for (const [key, entry] of inventorySettingsFailedAttempts) {
    if (entry.resetAt <= now) inventorySettingsFailedAttempts.delete(key);
  }
}

function inventorySettingsAttemptsBlocked(request: FastifyRequest): boolean {
  const now = Date.now();
  pruneInventorySettingsFailedAttempts(now);
  return (inventorySettingsFailedAttempts.get(inventorySettingsAttemptKey(request))?.count ?? 0) >= inventorySettingsFailedAttemptLimit;
}

function recordInventorySettingsFailedAttempt(request: FastifyRequest): void {
  const now = Date.now();
  const key = inventorySettingsAttemptKey(request);
  const current = inventorySettingsFailedAttempts.get(key);
  if (!current || current.resetAt <= now) {
    inventorySettingsFailedAttempts.set(key, { count: 1, resetAt: now + 60000 });
    return;
  }
  current.count += 1;
}

function clearInventorySettingsFailedAttempts(request: FastifyRequest): void {
  inventorySettingsFailedAttempts.delete(inventorySettingsAttemptKey(request));
}

async function writeOrKiosk(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.headers.authorization) {
    try {
      await manage(request, reply);
      adminAuthorizedRequests.add(request);
      return;
    } catch (error) {
      if (!request.headers['x-client-key']) throw error;
    }
  }
  await requireClientDevice(request.headers['x-client-key']);
  // A stale token makes `authenticate` set 401 on the reply before it throws. The request is
  // authorized by the client key now, so the response must not keep that status.
  if (reply.statusCode === 401) reply.code(200);
}

async function cancelWrite(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.headers['x-kiosk-access-password']) {
    await authorizeManageOrKiosk(request, reply);
    return;
  }
  await writeOrKiosk(request, reply);
}

// Kiosk stock correction is daily work: a registered terminal may correct without the
// settings password. A request that does send the password keeps the settings checks.
async function correctionWrite(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  if (request.headers['x-kiosk-access-password']) {
    await authorizeManageOrKiosk(request, reply);
    return;
  }
  await writeOrKiosk(request, reply);
}

async function authorizeManageOrKiosk(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const rawPassword = request.headers['x-kiosk-access-password'];
  if (rawPassword) {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    if (inventorySettingsAttemptsBlocked(request)) {
      throw new ApiError(429, '操作パスワードの試行回数が上限に達しました。しばらくしてから再試行してください', undefined, 'INVENTORY_SETTINGS_ACCESS_RATE_LIMITED');
    }
    const password = Array.isArray(rawPassword) ? rawPassword[0] : rawPassword;
    if (!password || !/^\d{4}$/.test(password.trim())) {
      recordInventorySettingsFailedAttempt(request);
      throw new ApiError(403, '在庫設定の操作パスワードが違います', undefined, 'INVENTORY_SETTINGS_ACCESS_DENIED');
    }
    const result = await verifyDueManagementAccessPassword({
      location: SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION,
      clientDeviceId: clientDevice.id,
      ip: request.ip,
      password: password.trim()
    });
    if (!result.success) {
      recordInventorySettingsFailedAttempt(request);
      throw new ApiError(403, '在庫設定の操作パスワードが違います', undefined, 'INVENTORY_SETTINGS_ACCESS_DENIED');
    }
    clearInventorySettingsFailedAttempts(request);
    // A verified PIN grants the same cross-terminal cancellation scope as an
    // ADMIN request, while the actor remains the kiosk client device.
    adminAuthorizedRequests.add(request);
    return;
  }
  await manage(request, reply);
  adminAuthorizedRequests.add(request);
}

async function actor(request: FastifyRequest) {
  const raw = request.headers['x-client-key'];
  const key = typeof raw === 'string' ? raw : raw?.[0];
  const device = key ? await requireClientDevice(key) : null;
  return { clientId: device?.clientDevice.id ?? null, performedByUserId: request.user?.id ?? null };
}

const registerBody = z.object({
  plant: productionSchedulePlantSchema.optional(),
  mode: z.enum(['NEW_ITEM', 'EXISTING_ITEM']),
  itemId: z.string().guid().optional(),
  name: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  usage: z.string().max(500).optional(),
  shelfId: z.string().guid().optional(),
  drawerId: z.string().guid().optional(),
  itemTagUid: z.string().max(256).optional(),
  initialQuantity: z.number().int().min(0).optional(),
  reviewNote: z.string().max(1000).optional(),
  unit: z.string().max(40).nullable().optional(),
  maker: z.string().max(100).optional(),
  toolName: z.string().max(100).optional(),
  workMaterial: z.string().max(100).optional(),
  toolSize: z.string().max(100).optional(),
});

const DASHBOARD_WEEKS = { '4': 4, '12': 12, '26': 26, '52': 52 } as const;
const DASHBOARD_WEEK_KEYS = Object.keys(DASHBOARD_WEEKS) as [keyof typeof DASHBOARD_WEEKS, ...(keyof typeof DASHBOARD_WEEKS)[]];
const plantQuery = z.object({ plant: productionSchedulePlantSchema.default(DEFAULT_INVENTORY_PLANT) });
const transactionBody = z.object({
  itemTagUid: z.string().trim().min(1).max(256),
  expectedCompartmentId: z.string().guid().optional(),
  quantityTagUid: z.string().trim().min(1).max(256),
  restockTagUid: z.string().trim().min(1).max(256).optional(),
  restock: z.boolean().default(false),
  plant: productionSchedulePlantSchema.optional(),
  machineId: z.string().guid().optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});
const touchTransactionBody = z.object({
  compartmentId: z.string().guid(),
  quantity: z.number().int().min(1).max(999999),
  restock: z.boolean().default(false),
  expectedBeforeQuantity: z.number().int().min(0).optional(),
  plant: productionSchedulePlantSchema.optional(),
  machineId: z.string().guid().optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});
const inventorySettingsAccessPasswordBody = z.object({
  password: z.string().trim().regex(/^\d{4}$/, '操作パスワードは4桁の数字で入力してください')
});

export function registerItemInventoryRoutes(app: FastifyInstance): void {
  const services = getItemInventoryServices();

  app.post('/kiosk/item-inventory/settings/verify-access-password', { config: { rateLimit: inventorySettingsRateLimit } }, async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const body = inventorySettingsAccessPasswordBody.parse(request.body ?? {});
    return verifyDueManagementAccessPassword({
      location: SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION,
      clientDeviceId: clientDevice.id,
      ip: request.ip,
      password: body.password
    });
  });

  app.get('/item-inventory/machines', async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    return { machines: await services.inventory.listMachines(clientDevice.id, plantQuery.parse(request.query).plant) };
  });

  app.put('/item-inventory/machines/order', async (request) => {
    const { clientDevice } = await requireClientDevice(request.headers['x-client-key']);
    const { machineIds, plant } = plantQuery.extend({ machineIds: z.array(z.string().guid()) }).parse(request.body);
    await services.inventory.saveMachineOrder(clientDevice.id, machineIds, plant);
    return { success: true };
  });

  app.get('/item-inventory/tags/resolve', { preHandler: [read] }, async (request) => {
    const query = uidQuery.extend(plantQuery.shape).parse(request.query ?? {});
    return { tag: await services.inventory.resolveTag(query.uid, query.plant) };
  });

  app.get('/item-inventory/compartments/by-label/:labelNumber', { preHandler: [read] }, async (request) => {
    const { labelNumber } = labelNumberParams.parse(request.params);
    return { tag: await services.inventory.resolveCompartmentByLabelNumber(labelNumber, plantQuery.parse(request.query).plant) };
  });

  app.get('/item-inventory/dashboard', { preHandler: [read] }, async (request) => {
    const query = plantQuery.extend({ weeks: z.enum(DASHBOARD_WEEK_KEYS).default('12'), machine: z.string().trim().min(1).max(400).optional() }).parse(request.query ?? {});
    return services.inventory.dashboard(DASHBOARD_WEEKS[query.weeks], query.machine, query.plant);
  });
  const scopeSchema = z.enum(['default', 'seigi']).default('default');
  const scopeQuery = z.object({ scope: scopeSchema });
  const variantField = z.enum(['maker', 'toolName', 'model', 'toolSize', 'workMaterial', 'usage']);
  const variantValue = z.string().min(1).max(400).refine(value => value.trim().length > 0);
  app.get('/item-inventory/tool-value-variants', { preHandler: [read] }, async (request) => services.inventory.toolValueVariants(scopeQuery.parse(request.query ?? {}).scope));
  app.post('/item-inventory/tool-value-variants/merge', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ scope: scopeSchema, field: variantField, to: variantValue, from: z.array(variantValue).min(1).max(100) }).parse(request.body ?? {});
    return services.inventory.mergeToolValueVariants(body.field, body.to, body.from, body.scope);
  });
  app.post('/item-inventory/tool-value-variants/dismiss', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ field: variantField, values: z.array(variantValue).min(2).max(100) }).parse(request.body ?? {});
    return services.inventory.dismissToolValueVariants(body.field, body.values);
  });

  app.get('/item-inventory/tool-field-options', { preHandler: [read] }, async (request) => ({ options: await services.inventory.listToolFieldOptions(scopeQuery.parse(request.query ?? {}).scope) }));
  const toolFieldValueBody = z.object({ scope: scopeSchema, field: z.enum(INVENTORY_OPTION_FIELDS), value: z.string().max(400) });
  app.get('/item-inventory/tool-field-values', { preHandler: [authorizeManageOrKiosk] }, async (request) => ({ values: await services.inventory.listToolFieldValues(scopeQuery.parse(request.query ?? {}).scope) }));
  app.post('/item-inventory/tool-field-values', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = toolFieldValueBody.parse(request.body ?? {});
    return await services.inventory.addToolFieldValue(body.field, body.value, body.scope);
  });
  app.put('/item-inventory/tool-field-values', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ scope: scopeSchema, field: z.enum(INVENTORY_OPTION_FIELDS), from: z.string().max(400), to: z.string().max(400) }).parse(request.body ?? {});
    return await services.inventory.renameToolFieldValue(body.field, body.from, body.to, body.scope);
  });
  app.delete('/item-inventory/tool-field-values', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const query = toolFieldValueBody.parse(request.query ?? {});
    return await services.inventory.deleteToolFieldValue(query.field, query.value, query.scope);
  });
  app.get('/item-inventory/units', { preHandler: [read] }, async () => ({ units: await services.inventory.listUnits() }));
  app.post('/item-inventory/units', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ name: z.string().max(40) }).parse(request.body ?? {});
    return { unit: await services.inventory.createUnit(body.name) };
  });
  app.put('/item-inventory/items/:id/unit', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = z.object({ unit: z.string().max(40).nullable() }).parse(request.body ?? {});
    return { item: await services.inventory.setItemUnit(id, body.unit) };
  });
  const itemDetailsBody = z.object({
    unitPrice: z.number().int().min(0).max(10_000_000).nullable().optional(),
    name: z.string().max(400).optional(),
    maker: z.string().max(400).optional(),
    toolName: z.string().max(400).optional(),
    workMaterial: z.string().max(400).optional(),
    toolSize: z.string().max(400).optional(),
    model: z.string().max(400).optional(),
    usage: z.string().max(400).optional(),
  });
  app.put('/item-inventory/items/:id/details', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = itemDetailsBody.parse(request.body ?? {});
    return { item: await services.inventory.updateItemDetails(id, body) };
  });
  app.get('/item-inventory/tags', { preHandler: [read] }, async (request) => ({ tags: await services.inventory.listTags(plantQuery.parse(request.query).plant) }));
  app.get('/item-inventory/locations', { preHandler: [read] }, async (request) => ({ locations: await services.inventory.listLocations(plantQuery.parse(request.query).plant) }));
  app.get('/item-inventory/machine-optional-departments', { preHandler: [read] }, async () => ({ departments: await services.inventory.listMachineOptionalDepartments() }));
  app.put('/item-inventory/machine-optional-departments', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ department: z.string().trim().min(1).max(200), machineRequired: z.boolean() }).parse(request.body);
    return services.inventory.setDepartmentMachineRequired(body.department, body.machineRequired);
  });

  app.get('/item-inventory/items', { preHandler: [read] }, async (request) => {
    const { plant, catalog } = plantQuery.extend({ catalog: z.literal('true').optional() }).parse(request.query);
    return { items: await services.inventory.listItems(plant, catalog === 'true') };
  });
  app.get('/item-inventory/history', { preHandler: [read] }, async (request) => {
    const query = plantQuery.extend({
      limit: z.coerce.number().int().min(1).max(500).default(100),
      compartmentId: z.string().guid().optional(),
    }).parse(request.query ?? {});
    return { history: await services.inventory.listHistory(query.limit, { compartmentId: query.compartmentId, plant: query.plant }) };
  });
  // The daily screen lists pending candidates without the settings password; registering still needs it.
  app.get('/item-inventory/import-summaries', { preHandler: [read] }, async (request) => ({ imports: await services.inventory.listPendingImportSummaries(plantQuery.parse(request.query).plant) }));
  app.get('/item-inventory/imports', { preHandler: [authorizeManageOrKiosk] }, async (request) => ({ imports: await services.inventory.listPendingImports(plantQuery.parse(request.query).plant) }));
  app.get('/item-inventory/import-messages', { preHandler: [authorizeManageOrKiosk] }, async (request) => ({ messages: await services.inventory.listImportMessages(plantQuery.parse(request.query).plant) }));

  app.put('/item-inventory/import-messages/:id/dismissed', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const { dismissed, plant } = plantQuery.extend({ dismissed: z.boolean() }).parse(request.body ?? {});
    return { message: await services.inventory.setImportMessageDismissed(id, dismissed, plant) };
  });

  app.post('/item-inventory/transactions', { preHandler: [writeOrKiosk] }, async (request) => {
    const body = transactionBody.parse(request.body ?? {});
    const result = await services.inventory.processTransaction({ ...body, actor: await actor(request) });
    return { ...result, transaction: { ...result.transaction, createdAt: result.transaction.createdAt.toISOString() } };
  });

  app.post('/item-inventory/touch-transactions', { preHandler: [writeOrKiosk] }, async (request) => {
    const body = touchTransactionBody.parse(request.body ?? {});
    const result = await services.inventory.processTouchTransaction({ ...body, actor: await actor(request) });
    return { ...result, transaction: { ...result.transaction, createdAt: result.transaction.createdAt.toISOString() } };
  });

  app.post('/item-inventory/transactions/:id/cancel', { preHandler: [cancelWrite] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const transaction = await services.inventory.cancelTransaction(id, await actor(request), { plant: plantQuery.parse(request.body ?? {}).plant, allowAnyClient: adminAuthorizedRequests.has(request) });
    return { transaction: { ...transaction, createdAt: transaction.createdAt.toISOString() } };
  });

  app.post('/item-inventory/corrections', { preHandler: [correctionWrite] }, async (request) => {
    const body = plantQuery.extend({
      compartmentId: z.string().guid(),
      desiredQuantity: z.number().int().min(0),
      expectedBeforeQuantity: z.number().int().min(0).optional(),
      note: z.string().max(1000).optional(),
    }).parse(request.body ?? {});
    const transaction = await services.inventory.correctStock(
      body.compartmentId,
      body.desiredQuantity,
      await actor(request),
      body.note,
      { plant: body.plant, expectedBeforeQuantity: body.expectedBeforeQuantity },
    );
    return { transaction: { ...transaction, createdAt: transaction.createdAt.toISOString() } };
  });

  app.post('/item-inventory/locations/shelves', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = plantQuery.extend({ area: z.string().trim().min(1).max(200), shelfNumber: z.number().int().min(1) }).parse(request.body ?? {});
    return { shelf: await services.inventory.createShelf(body.area, body.shelfNumber, body.plant) };
  });
  app.put('/item-inventory/locations/areas', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = plantQuery.extend({ from: z.string().trim().min(1).max(200), to: z.string().trim().min(1).max(200) }).parse(request.body ?? {});
    return await services.inventory.renameArea(body.from, body.to, body.plant);
  });
  app.post('/item-inventory/locations/drawers', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = plantQuery.extend({ shelfId: z.string().guid(), drawerNumber: z.number().int().min(1) }).parse(request.body ?? {});
    return { drawer: await services.inventory.createDrawer(body.shelfId, body.drawerNumber, body.plant) };
  });
  app.post('/item-inventory/tags/quantity', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ uid: z.string().trim().min(1).max(256), quantity: z.number().int().min(1) }).parse(request.body ?? {});
    return { tag: await services.inventory.upsertQuantityTag(body.uid, body.quantity) };
  });
  app.post('/item-inventory/tags/restock', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = z.object({ uid: z.string().trim().min(1).max(256) }).parse(request.body ?? {});
    return { tag: await services.inventory.upsertRestockTag(body.uid) };
  });

  app.delete('/item-inventory/drawers/:id', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    return { result: await services.inventory.deleteDrawer(id, plantQuery.parse(request.query).plant) };
  });
  app.delete('/item-inventory/shelves/:id', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    return { result: await services.inventory.deleteShelf(id, plantQuery.parse(request.query).plant) };
  });
  app.delete('/item-inventory/tags/:id', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    return { result: await services.inventory.deleteTag(id, plantQuery.parse(request.query).plant) };
  });
  app.post('/item-inventory/imports/:id/dismiss', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    return { result: await services.inventory.dismissImport(id) };
  });
  app.post('/item-inventory/imports/:id/restore', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    return { result: await services.inventory.restoreImport(id) };
  });

  app.post('/item-inventory/import-photos/suggest-tool-fields', { preHandler: [authorizeManageOrKiosk], config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (request, reply) => {
    const body = z.discriminatedUnion('source', [
      z.object({ source: z.literal('import'), payloadId: z.string().guid(), photoId: z.string().guid() }).strict(),
      z.object({ source: z.literal('item'), itemId: z.string().guid(), photoId: z.string().guid() }).strict(),
    ]).parse(request.body ?? {});
    const photo = body.source === 'import'
      ? await prisma.inventoryImportPhoto.findFirst({ where: { id: body.photoId, payloadId: body.payloadId }, select: { photoUrl: true } })
      : await prisma.inventoryItemPhoto.findFirst({ where: { id: body.photoId, inventoryItemId: body.itemId, inventoryItem: { deletedAt: null } }, select: { photoUrl: true } });
    if (!photo) throw new ApiError(404, '写真が見つかりません');
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.on('close', abort);
    try {
      return await new ToolFieldSuggestionService().suggest(photo.photoUrl, controller.signal);
    } finally { reply.raw.off('close', abort); }
  });

  app.post('/item-inventory/photos/read-region', { preHandler: [authorizeManageOrKiosk], config: { rateLimit: { max: 4, timeWindow: '1 minute' } } }, async (request, reply) => {
    const body = z.discriminatedUnion('source', [
      z.object({ source: z.literal('import'), payloadId: z.string().guid(), photoId: z.string().guid(), bbox: overlayRegionBBoxSchema }).strict(),
      z.object({ source: z.literal('item'), itemId: z.string().guid(), photoId: z.string().guid(), bbox: overlayRegionBBoxSchema }).strict(),
    ]).parse(request.body ?? {});
    const photo = body.source === 'import'
      ? await prisma.inventoryImportPhoto.findFirst({ where: { id: body.photoId, payloadId: body.payloadId }, select: { photoUrl: true } })
      : await prisma.inventoryItemPhoto.findFirst({ where: { id: body.photoId, inventoryItemId: body.itemId, inventoryItem: { deletedAt: null } }, select: { photoUrl: true } });
    if (!photo) throw new ApiError(404, '写真が見つかりません');
    const controller = new AbortController();
    const abort = () => { if (!reply.raw.writableEnded) controller.abort(); };
    reply.raw.on('close', abort);
    try {
      return await new PhotoRegionReadService().read(photo.photoUrl, body.bbox, controller.signal);
    } finally { reply.raw.off('close', abort); }
  });

  app.post('/item-inventory/imports/:id/register', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = registerBody.parse(request.body ?? {});
    return { result: await services.inventory.registerImport({ ...body, payloadId: id, actor: await actor(request) }) };
  });

  app.post('/item-inventory/imports/:payloadId/photos/:photoId/rotate', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { payloadId, photoId } = importPhotoParams.parse(request.params);
    return { result: await services.inventory.rotateImportPhoto(payloadId, photoId) };
  });

  app.delete('/item-inventory/imports/:payloadId/photos/:photoId', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { payloadId, photoId } = importPhotoParams.parse(request.params);
    return { result: await services.inventory.deleteImportPhoto(payloadId, photoId) };
  });

  app.put('/item-inventory/imports/:id/photos/order', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const body = z.object({ photoIds: z.array(z.string().guid()) }).parse(request.body ?? {});
    return { result: await services.inventory.reorderImportPhotos(id, body.photoIds) };
  });

  app.post('/item-inventory/items/:itemId/photos/:photoId/rotate', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { itemId, photoId } = itemPhotoParams.parse(request.params);
    return { result: await services.inventory.rotateInventoryItemPhoto(itemId, photoId) };
  });

  app.delete('/item-inventory/items/:itemId/photos/:photoId', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { itemId, photoId } = itemPhotoParams.parse(request.params);
    return { result: await services.inventory.deleteInventoryItemPhoto(itemId, photoId) };
  });

  app.delete('/item-inventory/items/:id', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    return { result: await services.inventory.deleteItem(id, plantQuery.parse(request.query).plant) };
  });

  app.put('/item-inventory/items/:itemId/photos/order', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { itemId } = z.object({ itemId: z.string().guid() }).parse(request.params);
    const body = z.object({ photoIds: z.array(z.string().guid()) }).parse(request.body ?? {});
    return { result: await services.inventory.reorderInventoryItemPhotos(itemId, body.photoIds) };
  });

  app.post('/item-inventory/compartments', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const body = plantQuery.extend({
      itemId: z.string().guid(),
      shelfId: z.string().guid(),
      drawerId: z.string().guid(),
      itemTagUid: z.string().trim().min(1).max(256),
      initialQuantity: z.number().int().min(0),
    }).parse(request.body ?? {});
    return { result: await services.inventory.bindCompartment({ ...body, actor: await actor(request) }) };
  });

  app.post('/item-inventory/import-messages/:id/retry', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = idParams.parse(request.params);
    const config = await BackupConfigLoader.load();
    const result = await services.ingestion.retryRecord(id, { config, allowWait: true });
    return { result };
  });

  app.put('/item-inventory/compartments/:id/reorder-point', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = compartmentParams.parse(request.params);
    const { reorderPoint, plant } = plantQuery.extend({ reorderPoint: z.number().int().min(0).max(2147483647).nullable() }).parse(request.body ?? {});
    return { compartment: await services.inventory.setReorderPoint(id, reorderPoint, plant) };
  });

  app.put('/item-inventory/compartments/:id/ordered', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = compartmentParams.parse(request.params);
    const { ordered, plant } = plantQuery.extend({ ordered: z.boolean() }).parse(request.body ?? {});
    return { compartment: await services.inventory.setOrdered(id, ordered, plant) };
  });

  app.post('/item-inventory/compartments/:id/restock', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = compartmentParams.parse(request.params);
    const body = plantQuery.extend({ quantity: z.number().int().min(1).max(999999), idempotencyKey: z.string().trim().min(1).max(200).optional() }).parse(request.body ?? {});
    const result = await services.inventory.processTouchTransaction({ ...body, compartmentId: id, restock: true, actor: await actor(request) });
    return { ...result, transaction: { ...result.transaction, createdAt: result.transaction.createdAt.toISOString() } };
  });

  app.put('/item-inventory/compartments/:id/location', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = compartmentParams.parse(request.params);
    const body = plantQuery.extend({ drawerId: z.string().guid() }).parse(request.body ?? {});
    return { transaction: await services.inventory.moveLocation(id, body.drawerId, await actor(request), body.plant) };
  });
  app.put('/item-inventory/compartments/:id/tag', { preHandler: [authorizeManageOrKiosk] }, async (request) => {
    const { id } = compartmentParams.parse(request.params);
    const body = plantQuery.extend({ uid: z.string().trim().min(1).max(256) }).parse(request.body ?? {});
    return { tag: await services.inventory.replaceItemTag(id, body.uid, await actor(request), body.plant) };
  });

  app.post('/item-inventory/ingest', { preHandler: [manage] }, async (request, reply) => {
    const body = z.object({ messageId: z.string().trim().min(1).optional() }).default({}).parse(request.body ?? {});
    const config = await BackupConfigLoader.load();
    const result = await services.ingestion.runOnce({ config, allowWait: true, manual: true, messageId: body.messageId });
    return reply.code(202).send({ result });
  });
}
