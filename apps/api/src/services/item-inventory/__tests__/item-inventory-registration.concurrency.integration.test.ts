import { randomUUID } from 'node:crypto';

import { afterAll, describe, expect, it } from 'vitest';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl() || '';
const databaseName = (() => {
  try {
    return new URL(testDatabaseUrl).pathname.replace(/^\//, '').split('?')[0] ?? '';
  } catch {
    return '';
  }
})();
const hasDedicatedDatabase = Boolean(testDatabaseUrl) && !['borrow_return', 'postgres', 'template1'].includes(databaseName);
const originalDatabaseUrl = process.env.DATABASE_URL;

type PrismaClient = import('@prisma/client').PrismaClient;
type ItemInventoryServiceInstance = import('../item-inventory.service.js').ItemInventoryService;
type ItemInventoryServiceConstructor = typeof import('../item-inventory.service.js').ItemInventoryService;
let dbClient: PrismaClient | undefined;
let ItemInventoryServiceConstructor: ItemInventoryServiceConstructor | undefined;

if (hasDedicatedDatabase) {
  process.env.DATABASE_URL = testDatabaseUrl;
  ({ prisma: dbClient } = await import('../../../lib/prisma.js'));
  ({ ItemInventoryService: ItemInventoryServiceConstructor } = await import('../item-inventory.service.js'));
}

const describeIntegration = hasDedicatedDatabase ? describe : describe.skip;

function db(): PrismaClient {
  if (!dbClient) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return dbClient;
}

function service(): ItemInventoryServiceInstance {
  if (!ItemInventoryServiceConstructor) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return new ItemInventoryServiceConstructor(db());
}

describeIntegration('item inventory registration concurrency and label numbers', () => {
  afterAll(async () => {
    await dbClient?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('assigns increasing distinct label numbers and never reuses a deleted compartment number', async () => {
    const database = db();
    const suffix = randomUUID();
    const itemTagUids = ['a', 'b', 'c'].map((part) => `inventory-label-${suffix}-${part}`);
    const shelf = await database.inventoryShelf.create({ data: { area: `TEST-${suffix}`, shelfNumber: 1 } });
    const drawer = await database.inventoryDrawer.create({ data: { shelfId: shelf.id, drawerNumber: 1 } });
    const item = await database.inventoryItem.create({ data: { itemCode: `TEST-${suffix}`, name: '番号テスト' } });
    const bind = (itemTagUid: string) => service().bindCompartment({
      itemId: item.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid, initialQuantity: 7,
    });

    try {
      const first = await bind(itemTagUids[0]!);
      const second = await bind(itemTagUids[1]!);
      expect(first.compartment.labelNumber).toBeGreaterThan(0);
      expect(second.compartment.labelNumber).toBeGreaterThan(first.compartment.labelNumber);
      await database.inventoryCompartment.delete({ where: { id: second.compartment.id } });
      const third = await bind(itemTagUids[2]!);
      expect(third.compartment.labelNumber).toBeGreaterThan(second.compartment.labelNumber);
      expect(new Set([first.compartment.labelNumber, second.compartment.labelNumber, third.compartment.labelNumber]).size).toBe(3);
      await expect(service().resolveCompartmentByLabelNumber(second.compartment.labelNumber)).rejects.toMatchObject({ statusCode: 404 });
      await expect(service().resolveCompartmentByLabelNumber(third.compartment.labelNumber)).resolves.toMatchObject({
        compartment: { labelNumber: third.compartment.labelNumber, item: { id: item.id } },
      });
      await expect(service().listHistory(100, { compartmentId: third.compartment.id })).resolves.toMatchObject([{
        compartment: { labelNumber: third.compartment.labelNumber },
      }]);
      await database.inventoryItem.update({ where: { id: item.id }, data: { deletedAt: new Date() } });
      await expect(service().resolveCompartmentByLabelNumber(third.compartment.labelNumber)).rejects.toMatchObject({ statusCode: 404 });
    } finally {
      await database.inventoryTransaction.deleteMany({ where: { inventoryItemId: item.id } });
      await database.inventoryNfcTag.deleteMany({ where: { uid: { in: itemTagUids } } });
      await database.inventoryCompartment.deleteMany({ where: { inventoryItemId: item.id } });
      await database.inventoryItem.delete({ where: { id: item.id } });
      await database.inventoryDrawer.delete({ where: { id: drawer.id } });
      await database.inventoryShelf.delete({ where: { id: shelf.id } });
    }
  });

  it('registers one item when two transactions claim the same candidate concurrently', async () => {
    const database = db();
    const sourceItemId = 900000 + Math.floor(Math.random() * 9999);
    const suffix = randomUUID();
    const itemTagUids = [`inventory-concurrency-${suffix}-a`, `inventory-concurrency-${suffix}-b`];
    const shelf = await database.inventoryShelf.create({ data: { area: `TEST-${suffix}`, shelfNumber: 1 } });
    const drawer = await database.inventoryDrawer.create({ data: { shelfId: shelf.id, drawerNumber: 1 } });
    const payload = await database.inventoryImportPayload.create({
      data: {
        contentHash: randomUUID().replaceAll('-', ''),
        sourceSystem: 'integration-test',
        sourceList: 'integration-test',
        sourceItemId,
        sourceModified: new Date(),
        area: shelf.area,
        manifest: {},
      },
    });

    try {
      const results = await Promise.allSettled(itemTagUids.map((itemTagUid) => service().registerImport({
        payloadId: payload.id,
        mode: 'NEW_ITEM',
        name: '同時登録テスト',
        shelfId: shelf.id,
        drawerId: drawer.id,
        itemTagUid,
        initialQuantity: 7,
      })));

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({ statusCode: 409 });

      const registeredPayload = await database.inventoryImportPayload.findUniqueOrThrow({ where: { id: payload.id } });
      if (!registeredPayload.registeredItemId) throw new Error('Concurrent registration did not record a registered item');
      const registeredItemId = registeredPayload.registeredItemId;
      const items = await database.inventoryItem.findMany({ where: { id: registeredItemId } });
      const compartments = await database.inventoryCompartment.findMany({ where: { inventoryItemId: registeredItemId } });
      const transactions = await database.inventoryTransaction.findMany({ where: { inventoryItemId: registeredItemId, action: 'REGISTER' } });
      expect(items).toHaveLength(1);
      expect(compartments).toHaveLength(1);
      expect(compartments[0]?.stockQuantity).toBe(7);
      expect(compartments[0]?.labelNumber).toBeGreaterThan(0);
      expect(transactions).toHaveLength(1);
    } finally {
      const registered = await database.inventoryImportPayload.findUnique({ where: { id: payload.id }, select: { registeredItemId: true } });
      if (registered?.registeredItemId) {
        await database.inventoryTransaction.deleteMany({ where: { inventoryItemId: registered.registeredItemId } });
        await database.inventoryNfcTag.deleteMany({ where: { uid: { in: itemTagUids } } });
        await database.inventoryCompartment.deleteMany({ where: { inventoryItemId: registered.registeredItemId } });
        await database.inventoryItem.delete({ where: { id: registered.registeredItemId } });
      }
      await database.inventoryImportPayload.delete({ where: { id: payload.id } });
      await database.inventoryDrawer.delete({ where: { id: drawer.id } });
      await database.inventoryShelf.delete({ where: { id: shelf.id } });
    }
  });

  it('reuses a released tag from a deleted item and refuses the loser with 409 on concurrent replaceItemTag', async () => {
    const database = db();
    const suffix = randomUUID();
    const uidA = `inventory-retag-${suffix}-a`;
    const uidB = `inventory-retag-${suffix}-b`;
    const uidReleased = `inventory-retag-${suffix}-released`;
    const shelf = await database.inventoryShelf.create({ data: { area: `TEST-${suffix}`, shelfNumber: 1 } });
    const drawer = await database.inventoryDrawer.create({ data: { shelfId: shelf.id, drawerNumber: 1 } });
    const item = await database.inventoryItem.create({ data: { itemCode: `TEST-${suffix}`, name: 'タグ交換競合テスト' } });
    const deletedItem = await database.inventoryItem.create({ data: { itemCode: `TEST-${suffix}-del`, name: '削除品テスト' } });

    try {
      const first = await service().bindCompartment({ itemId: item.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid: uidA, initialQuantity: 3 });
      const second = await service().bindCompartment({ itemId: item.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid: uidB, initialQuantity: 5 });
      await service().bindCompartment({ itemId: deletedItem.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid: uidReleased, initialQuantity: 1 });
      await service().deleteItem(deletedItem.id);

      const results = await Promise.allSettled([
        service().replaceItemTag(first.compartment.id, uidReleased, {}),
        service().replaceItemTag(second.compartment.id, uidReleased, {}),
      ]);

      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({ statusCode: 409 });

      const winnerId = results[0]!.status === 'fulfilled' ? first.compartment.id : second.compartment.id;
      const loserId = winnerId === first.compartment.id ? second.compartment.id : first.compartment.id;
      const winnerOldUid = winnerId === first.compartment.id ? uidA : uidB;
      const loserOldUid = loserId === first.compartment.id ? uidA : uidB;

      const tags = await database.inventoryNfcTag.findMany({ where: { uid: { in: [uidA, uidB, uidReleased] } } });
      const byUid = new Map(tags.map((tag) => [tag.uid, tag.compartmentId]));
      expect(byUid.get(uidReleased)).toBe(winnerId);
      expect(byUid.get(winnerOldUid)).toBeNull();
      expect(byUid.get(loserOldUid)).toBe(loserId);
    } finally {
      await database.inventoryTransaction.deleteMany({ where: { inventoryItemId: { in: [item.id, deletedItem.id] } } });
      await database.inventoryNfcTag.deleteMany({ where: { uid: { in: [uidA, uidB, uidReleased] } } });
      await database.inventoryCompartment.deleteMany({ where: { inventoryItemId: { in: [item.id, deletedItem.id] } } });
      await database.inventoryItem.deleteMany({ where: { id: { in: [item.id, deletedItem.id] } } });
      await database.inventoryDrawer.delete({ where: { id: drawer.id } });
      await database.inventoryShelf.delete({ where: { id: shelf.id } });
    }
  });

  it('prevents concurrent bindCompartment and replaceItemTag from stealing the same released tag', async () => {
    const database = db();
    const suffix = randomUUID();
    const uidExisting = `inventory-bind-retag-${suffix}-existing`;
    const uidReleased = `inventory-bind-retag-${suffix}-released`;
    const shelf = await database.inventoryShelf.create({ data: { area: `TEST-${suffix}`, shelfNumber: 1 } });
    const drawer = await database.inventoryDrawer.create({ data: { shelfId: shelf.id, drawerNumber: 1 } });
    const item = await database.inventoryItem.create({ data: { itemCode: `TEST-${suffix}`, name: '区画登録とタグ交換競合テスト' } });
    const deletedItem = await database.inventoryItem.create({ data: { itemCode: `TEST-${suffix}-del`, name: '削除品テスト2' } });

    try {
      const existing = await service().bindCompartment({ itemId: item.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid: uidExisting, initialQuantity: 3 });
      await service().bindCompartment({ itemId: deletedItem.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid: uidReleased, initialQuantity: 1 });
      await service().deleteItem(deletedItem.id);

      const results = await Promise.allSettled([
        service().bindCompartment({ itemId: item.id, shelfId: shelf.id, drawerId: drawer.id, itemTagUid: uidReleased, initialQuantity: 4 }),
        service().replaceItemTag(existing.compartment.id, uidReleased, {}),
      ]);

      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.reason).toMatchObject({ statusCode: 409 });

      const compartments = await database.inventoryCompartment.findMany({ where: { inventoryItemId: item.id } });
      const releasedTag = await database.inventoryNfcTag.findUniqueOrThrow({ where: { uid: uidReleased } });
      const oldTag = await database.inventoryNfcTag.findUniqueOrThrow({ where: { uid: uidExisting } });
      if (results[0]!.status === 'fulfilled') {
        expect(compartments).toHaveLength(2);
        expect(releasedTag.compartmentId).toBe(results[0]!.value.compartment.id);
        expect(oldTag.compartmentId).toBe(existing.compartment.id);
      } else {
        expect(compartments).toHaveLength(1);
        expect(releasedTag.compartmentId).toBe(existing.compartment.id);
        expect(oldTag.compartmentId).toBeNull();
      }
    } finally {
      await database.inventoryTransaction.deleteMany({ where: { inventoryItemId: { in: [item.id, deletedItem.id] } } });
      await database.inventoryNfcTag.deleteMany({ where: { uid: { in: [uidExisting, uidReleased] } } });
      await database.inventoryCompartment.deleteMany({ where: { inventoryItemId: { in: [item.id, deletedItem.id] } } });
      await database.inventoryItem.deleteMany({ where: { id: { in: [item.id, deletedItem.id] } } });
      await database.inventoryDrawer.delete({ where: { id: drawer.id } });
      await database.inventoryShelf.delete({ where: { id: shelf.id } });
    }
  });
});
