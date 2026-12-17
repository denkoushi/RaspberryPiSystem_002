import Fastify from 'fastify';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { inventory, requireClientDeviceMock, verifyPasswordMock } = vi.hoisted(() => ({
  inventory: {
    setImportMessageDismissed: vi.fn(), replaceItemTag: vi.fn(), listToolFieldOptions: vi.fn(), listToolFieldValues: vi.fn(), addToolFieldValue: vi.fn(), renameToolFieldValue: vi.fn(), deleteToolFieldValue: vi.fn(), toolValueVariants: vi.fn(), mergeToolValueVariants: vi.fn(),
    setReorderPoint: vi.fn(), setOrdered: vi.fn(),
    processTransaction: vi.fn(), cancelTransaction: vi.fn(),
    processTouchTransaction: vi.fn(), deleteDrawer: vi.fn(), deleteShelf: vi.fn(), deleteTag: vi.fn(), dismissImport: vi.fn(), restoreImport: vi.fn(),
  },
  requireClientDeviceMock: vi.fn(),
  verifyPasswordMock: vi.fn(),
}));
vi.mock('../../lib/kiosk-document-auth.js', () => ({ authorizeKioskClientKeyOrJwtRoles: vi.fn() }));
vi.mock('../kiosk/shared.js', () => ({ requireClientDevice: requireClientDeviceMock }));
vi.mock('../../services/item-inventory/item-inventory-service.factory.js', () => ({ getItemInventoryServices: () => ({ inventory }) }));
vi.mock('../../services/production-schedule/production-schedule-settings.service.js', () => ({
  SHARED_DUE_MANAGEMENT_PASSWORD_LOCATION: 'shared', verifyDueManagementAccessPassword: verifyPasswordMock,
}));

import { ApiError } from '../../lib/errors.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { InventoryConflictError, InventoryInsufficientStockError, ItemInventoryService } from '../../services/item-inventory/item-inventory.service.js';
import { registerItemInventoryRoutes } from './index.js';

const id = '00000000-0000-4000-8000-000000000001';
const clientHeaders = { 'x-client-key': 'kiosk-key' };
const transaction = {
  id, createdAt: new Date('2026-10-08T00:00:00Z'),
  inventoryItem: { itemCode: 'RI-2-TEST', name: '治具' },
  compartment: { drawer: { drawerNumber: 2, shelf: { area: '30007_KSJP-55', shelfNumber: 1 } } },
};
const setupRoutes = [
  { method: 'DELETE', url: `/item-inventory/drawers/${id}`, handler: inventory.deleteDrawer },
  { method: 'DELETE', url: `/item-inventory/shelves/${id}`, handler: inventory.deleteShelf },
  { method: 'DELETE', url: `/item-inventory/tags/${id}`, handler: inventory.deleteTag },
  { method: 'POST', url: `/item-inventory/imports/${id}/dismiss`, handler: inventory.dismissImport },
  { method: 'POST', url: `/item-inventory/imports/${id}/restore`, handler: inventory.restoreImport },
] as const;

async function request(method: 'POST' | 'DELETE' | 'PUT' | 'GET', url: string, headers: Record<string, string>, payload?: object) {
  const app = Fastify();
  registerErrorHandler(app);
  registerItemInventoryRoutes(app);
  try {
    return await app.inject({ method, url, headers, payload });
  } finally {
    await app.close();
  }
}

describe('inventory phase 2 API contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const fn of [inventory.listToolFieldOptions, inventory.listToolFieldValues, inventory.addToolFieldValue, inventory.renameToolFieldValue, inventory.deleteToolFieldValue, inventory.toolValueVariants, inventory.mergeToolValueVariants]) fn.mockReset().mockResolvedValue({});
    requireClientDeviceMock.mockImplementation(async (key: string) => {
      if (key !== 'kiosk-key') throw new ApiError(401, '無効な端末', undefined, 'CLIENT_KEY_INVALID');
      return { clientDevice: { id: 'terminal-1' } };
    });
    verifyPasswordMock.mockResolvedValue({ success: true });
    inventory.processTouchTransaction.mockReset().mockResolvedValue({ transaction, replayed: false });
    inventory.processTransaction.mockReset().mockResolvedValue({ transaction, replayed: false });
    inventory.cancelTransaction.mockReset().mockResolvedValue(transaction);
    for (const route of setupRoutes) route.handler.mockReset().mockResolvedValue({ id });
    inventory.dismissImport.mockResolvedValue({ id, status: 'DISMISSED' });
    inventory.restoreImport.mockResolvedValue({ id, status: 'PENDING' });
  });

  it('requires setup authorization and a boolean for message dismissal and undo', async () => {
    const url = `/item-inventory/import-messages/${id}/dismissed`;
    const headers = { ...clientHeaders, 'x-kiosk-access-password': '1234' };
    expect((await request('PUT', url, clientHeaders, { dismissed: true })).statusCode).toBe(401);
    verifyPasswordMock.mockResolvedValueOnce({ success: false });
    expect((await request('PUT', url, headers, { dismissed: true })).statusCode).toBe(403);
    expect((await request('PUT', url, headers, { dismissed: 'true' })).statusCode).toBe(400);
    expect(inventory.setImportMessageDismissed).not.toHaveBeenCalled();
    for (const dismissed of [true, false]) {
      inventory.setImportMessageDismissed.mockResolvedValueOnce({ id, dismissedAt: dismissed ? new Date('2026-10-29') : null });
      const response = await request('PUT', url, headers, { dismissed, plant: 'sendai' });
      expect(response.statusCode).toBe(200);
      expect(inventory.setImportMessageDismissed).toHaveBeenLastCalledWith(id, dismissed, 'sendai');
    }
  });

  it.each([undefined, 'default', 'seigi'])('passes scope %s through every choice endpoint', async scope => {
    const headers = { ...clientHeaders, 'x-kiosk-access-password': '1234' };
    const query = scope ? `?scope=${scope}` : '';
    const expected = scope ?? 'default';
    for (const [path, fn] of [['tool-field-options', inventory.listToolFieldOptions], ['tool-field-values', inventory.listToolFieldValues], ['tool-value-variants', inventory.toolValueVariants]] as const) {
      expect((await request('GET', `/item-inventory/${path}${query}`, headers)).statusCode).toBe(200);
      expect(fn).toHaveBeenCalledWith(expected);
    }
    expect((await request('POST', '/item-inventory/tool-field-values', headers, { field: 'maker', value: 'A', scope })).statusCode).toBe(200);
    expect(inventory.addToolFieldValue).toHaveBeenCalledWith('maker', 'A', expected);
    expect((await request('PUT', '/item-inventory/tool-field-values', headers, { field: 'maker', from: 'A', to: 'B', scope })).statusCode).toBe(200);
    expect(inventory.renameToolFieldValue).toHaveBeenCalledWith('maker', 'A', 'B', expected);
    expect((await request('DELETE', `/item-inventory/tool-field-values?field=maker&value=A${scope ? `&scope=${scope}` : ''}`, headers)).statusCode).toBe(200);
    expect(inventory.deleteToolFieldValue).toHaveBeenCalledWith('maker', 'A', expected);
    expect((await request('POST', '/item-inventory/tool-value-variants/merge', headers, { field: 'maker', from: ['A'], to: 'B', scope })).statusCode).toBe(200);
    expect(inventory.mergeToolValueVariants).toHaveBeenCalledWith('maker', 'B', ['A'], expected);
    expect((await request('GET', '/item-inventory/tool-field-options?scope=other', headers)).statusCode).toBe(400);
  });

  it('preserves the 409 shape and serializes the added tag usage details', async () => {
    const usedBy = { itemName: 'ドリル', area: '生産技術課 北', shelfNumber: 2, drawerNumber: 3 };
    inventory.replaceItemTag.mockRejectedValueOnce(new ApiError(409, 'このUIDは既に使用されています', { usedBy }));
    const response = await request('PUT', `/item-inventory/compartments/${id}/tag`, { ...clientHeaders, 'x-kiosk-access-password': '1234' }, { uid: 'used' });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ message: 'このUIDは既に使用されています', details: { usedBy }, requestId: expect.any(String) });
  });

  it.each([id, undefined])('passes the optional expected compartment to tag transactions: %s', async (expectedCompartmentId) => {
    const payload = { itemTagUid: 'item-uid', quantityTagUid: 'quantity-uid', expectedCompartmentId };
    const response = await request('POST', '/item-inventory/transactions', clientHeaders, payload);
    expect(response.statusCode).toBe(200);
    expect(response.json().transaction.inventoryItem.name).toBe('治具');
    expect(response.json().transaction.createdAt).toBe('2026-10-08T00:00:00.000Z');
    expect(response.json().transaction.compartment).toEqual(transaction.compartment);
    expect(inventory.processTransaction).toHaveBeenCalledExactlyOnceWith({
      itemTagUid: 'item-uid', quantityTagUid: 'quantity-uid', ...(expectedCompartmentId ? { expectedCompartmentId } : {}),
      restock: false, actor: { clientId: 'terminal-1', performedByUserId: null },
    });
  });

  it('returns 409 INVENTORY_CONFLICT for a changed tag registration', async () => {
    const compartment = { id: '00000000-0000-4000-8000-000000000002', inventoryItemId: id, stockQuantity: 10 };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      inventoryNfcTag: { findUnique: vi.fn(async ({ where }: { where: { uid: string } }) => where.uid === 'item-uid'
        ? { id: 'item-tag', kind: 'ITEM', compartmentId: compartment.id }
        : { id: 'quantity-tag', kind: 'QUANTITY', quantity: 2 }) },
      inventoryCompartment: { findUnique: vi.fn(async () => ({ ...compartment })), update: vi.fn() },
      inventoryTransaction: { create: vi.fn() },
    };
    const db = { $transaction: vi.fn(async (work: (value: typeof tx) => Promise<unknown>) => work(tx)) };
    const service = new ItemInventoryService(db as never);
    inventory.processTransaction.mockImplementationOnce((input) => service.processTransaction(input));
    const response = await request('POST', '/item-inventory/transactions', clientHeaders, {
      itemTagUid: 'item-uid', quantityTagUid: 'quantity-uid', expectedCompartmentId: id,
    });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ errorCode: 'INVENTORY_CONFLICT', message: 'タグの登録が変わりました', requestId: expect.any(String), timestamp: expect.any(String) });
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(compartment.stockQuantity).toBe(10);
    expect(tx.inventoryCompartment.update).not.toHaveBeenCalled();
    expect(tx.inventoryTransaction.create).not.toHaveBeenCalled();
  });

  it('rejects a non-uuid expected compartment before invoking the service', async () => {
    const response = await request('POST', '/item-inventory/transactions', clientHeaders, {
      itemTagUid: 'item-uid', quantityTagUid: 'quantity-uid', expectedCompartmentId: 'bad',
    });
    expect(response.statusCode).toBe(400);
    expect(inventory.processTransaction).not.toHaveBeenCalled();
  });

  it('allows a touch issue with just the client key and defaults restock to false', async () => {
    const response = await request('POST', '/item-inventory/touch-transactions', clientHeaders, { compartmentId: id, quantity: 1 });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ transaction: { ...transaction, createdAt: '2026-10-08T00:00:00.000Z' }, replayed: false });
    expect(inventory.processTouchTransaction).toHaveBeenCalledWith({ compartmentId: id, quantity: 1, restock: false, actor: { clientId: 'terminal-1', performedByUserId: null } });
    expect(response.json().transaction.inventoryItem.name).toBe('治具');
    expect(verifyPasswordMock).not.toHaveBeenCalled();
  });

  it('accepts touch restock, balance check, and idempotency key and returns replayed', async () => {
    inventory.processTouchTransaction.mockResolvedValue({ transaction, replayed: true });
    const payload = { compartmentId: id, quantity: 999999, restock: true, expectedBeforeQuantity: 0, idempotencyKey: 'touch-key' };
    const response = await request('POST', '/item-inventory/touch-transactions', { ...clientHeaders, authorization: 'Bearer stale' }, payload);
    expect(response.statusCode).toBe(200);
    expect(response.json().replayed).toBe(true);
    expect(response.json().transaction.inventoryItem.name).toBe('治具');
    expect(response.json().transaction.compartment).toEqual(transaction.compartment);
    expect(inventory.processTouchTransaction).toHaveBeenCalledWith(expect.objectContaining(payload));
  });

  it('preserves transaction relations and serializes createdAt on cancellation', async () => {
    const response = await request('POST', `/item-inventory/transactions/${id}/cancel`, clientHeaders);
    expect(response.statusCode).toBe(200);
    expect(response.json().transaction.inventoryItem.name).toBe('治具');
    expect(response.json().transaction.compartment).toEqual(transaction.compartment);
    expect(response.json().transaction.createdAt).toBe('2026-10-08T00:00:00.000Z');
    expect(inventory.cancelTransaction).toHaveBeenCalledExactlyOnceWith(id, { clientId: 'terminal-1', performedByUserId: null }, { allowAnyClient: false, plant: 'mishima' });
  });

  it.each([{ quantity: 0 }, { quantity: 1000000 }, { quantity: 1.5 }, { quantity: 1, expectedBeforeQuantity: -1 }, { quantity: 1, compartmentId: 'bad' }, { quantity: 1, idempotencyKey: '' }])('rejects invalid touch body %j', async (invalid) => {
    const response = await request('POST', '/item-inventory/touch-transactions', clientHeaders, { compartmentId: id, ...invalid });
    expect(response.statusCode).toBe(400);
    expect(response.json().errorCode).toBe('VALIDATION_ERROR');
    expect(inventory.processTouchTransaction).not.toHaveBeenCalled();
  });

  it.each<Record<string, string>>([{}, { 'x-client-key': 'wrong' }])('rejects unauthorized touch requests %j', async (headers) => {
    const response = await request('POST', '/item-inventory/touch-transactions', headers, { compartmentId: id, quantity: 1 });
    expect(response.statusCode).toBe(401);
    expect(inventory.processTouchTransaction).not.toHaveBeenCalled();
  });

  it.each([
    { error: new InventoryConflictError(), code: 'INVENTORY_CONFLICT', message: '在庫が更新されています。画面を再読み込みしてください' },
    { error: new InventoryInsufficientStockError(), code: 'INVENTORY_INSUFFICIENT_STOCK', message: '在庫が不足しています' },
  ])('maps touch failure to 409 $code', async ({ error, code, message }) => {
    inventory.processTouchTransaction.mockRejectedValue(error);
    const response = await request('POST', '/item-inventory/touch-transactions', clientHeaders, { compartmentId: id, quantity: 1 });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ errorCode: code, message, requestId: expect.any(String), timestamp: expect.any(String) });
  });

  it.each(setupRoutes)('requires the existing setup PIN for $method $url', async ({ method, url, handler }) => {
    const denied = await request(method, url, clientHeaders);
    expect(denied.statusCode).toBe(401);
    expect(handler).not.toHaveBeenCalled();
    verifyPasswordMock.mockResolvedValueOnce({ success: false });
    const wrong = await request(method, url, { ...clientHeaders, 'x-kiosk-access-password': '9999' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().errorCode).toBe('INVENTORY_SETTINGS_ACCESS_DENIED');
    expect(handler).not.toHaveBeenCalled();
    const allowed = await request(method, url, { ...clientHeaders, 'x-kiosk-access-password': '1234' });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json()).toEqual({ result: { id, ...(handler === inventory.dismissImport ? { status: 'DISMISSED' } : handler === inventory.restoreImport ? { status: 'PENDING' } : {}) } });
    expect(handler).toHaveBeenCalledExactlyOnceWith(id, ...(method === 'DELETE' ? ['mishima'] : []));
    handler.mockRejectedValueOnce(new InventoryConflictError('削除・変更できません'));
    const conflict = await request(method, url, { ...clientHeaders, 'x-kiosk-access-password': '1234' });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().errorCode).toBe('INVENTORY_CONFLICT');
  });
});


describe('inventory reorder and setup restock API', () => {
  const headers = { ...clientHeaders, 'x-kiosk-access-password': '1234' };
  beforeEach(() => {
    vi.clearAllMocks();
    requireClientDeviceMock.mockImplementation(async (key: string) => {
      if (key !== 'kiosk-key') throw new ApiError(401, '無効な端末');
      return { clientDevice: { id: 'terminal-1' } };
    });
    verifyPasswordMock.mockReset().mockResolvedValue({ success: true });
    inventory.setReorderPoint.mockReset().mockResolvedValue({ id, reorderPoint: 5, reorderedAt: null });
    inventory.setOrdered.mockReset().mockResolvedValue({ id, reorderedAt: new Date('2026-11-04T00:00:00Z') });
    inventory.processTouchTransaction.mockReset().mockResolvedValue({ transaction, replayed: false });
  });

  const writes = [
    { method: 'PUT' as const, path: 'reorder-point', body: { reorderPoint: 5 }, fn: inventory.setReorderPoint },
    { method: 'PUT' as const, path: 'ordered', body: { ordered: true }, fn: inventory.setOrdered },
    { method: 'POST' as const, path: 'restock', body: { quantity: 3 }, fn: inventory.processTouchTransaction },
  ];
  it.each(writes)('requires setup authorization for $path', async ({ method, path, body, fn }) => {
    const url = `/item-inventory/compartments/${id}/${path}`;
    expect((await request(method, url, clientHeaders, body)).statusCode).toBe(401);
    expect(fn).not.toHaveBeenCalled();
    verifyPasswordMock.mockResolvedValueOnce({ success: false });
    expect((await request(method, url, headers, body)).statusCode).toBe(403);
    expect(fn).not.toHaveBeenCalled();
    expect((await request(method, url, headers, body)).statusCode).toBe(200);
    expect(fn).toHaveBeenCalledOnce();
  });

  it.each([null, 0, 5])('sets or clears a threshold %s', async reorderPoint => {
    expect((await request('PUT', `/item-inventory/compartments/${id}/reorder-point`, headers, { reorderPoint })).statusCode).toBe(200);
    expect(inventory.setReorderPoint).toHaveBeenCalledWith(id, reorderPoint, 'mishima');
  });
  it.each([-1, 0.5, 2147483648, '5', undefined])('rejects invalid thresholds %s', async reorderPoint => {
    expect((await request('PUT', `/item-inventory/compartments/${id}/reorder-point`, headers, { reorderPoint })).statusCode).toBe(400);
    expect(inventory.setReorderPoint).not.toHaveBeenCalled();
  });
  it.each([true, false])('passes ordered %s to the service', async ordered => {
    const response = await request('PUT', `/item-inventory/compartments/${id}/ordered`, headers, { ordered });
    expect(response.statusCode).toBe(200);
    expect(inventory.setOrdered).toHaveBeenCalledWith(id, ordered, 'mishima');
    expect(response.json().compartment.reorderedAt).toBe('2026-11-04T00:00:00.000Z');
  });
  it('returns 4xx when stock is above the threshold and rejects non-booleans', async () => {
    inventory.setOrdered.mockRejectedValueOnce(new ApiError(400, '在庫が発注点以下のときだけ発注済みにできます'));
    expect((await request('PUT', `/item-inventory/compartments/${id}/ordered`, headers, { ordered: true })).statusCode).toBe(400);
    inventory.setOrdered.mockClear();
    expect((await request('PUT', `/item-inventory/compartments/${id}/ordered`, headers, { ordered: 'true' })).statusCode).toBe(400);
    expect(inventory.setOrdered).not.toHaveBeenCalled();
  });
  it('restocks through the existing transaction path with the kiosk actor and idempotency key', async () => {
    const response = await request('POST', `/item-inventory/compartments/${id}/restock`, headers, { quantity: 7, idempotencyKey: 'restock-1' });
    expect(response.statusCode).toBe(200);
    expect(inventory.processTouchTransaction).toHaveBeenCalledWith({ compartmentId: id, quantity: 7, restock: true, plant: 'mishima', idempotencyKey: 'restock-1', actor: { clientId: 'terminal-1', performedByUserId: null } });
    expect(response.json()).toMatchObject({ replayed: false, transaction: { id, createdAt: transaction.createdAt.toISOString() } });
  });
  it.each([0, -1, 0.5, 1000000])('rejects invalid restock quantity %s', async quantity => {
    expect((await request('POST', `/item-inventory/compartments/${id}/restock`, headers, { quantity })).statusCode).toBe(400);
    expect(inventory.processTouchTransaction).not.toHaveBeenCalled();
  });
});
