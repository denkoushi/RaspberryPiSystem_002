import { randomUUID } from 'node:crypto';

import sharp from 'sharp';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../config/env/load-dotenv.js', () => ({}));

const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() || (process.env.CI ? process.env.DATABASE_URL : undefined);
const originalDatabaseUrl = process.env.DATABASE_URL;

// Opt in only to an explicitly supplied test database (see the revision integration test).
if (testDatabaseUrl) process.env.DATABASE_URL = testDatabaseUrl;

const { prisma } = await import('../../../lib/prisma.js');
const { AssemblyProcedureAssetGcService, deleteAssemblyProcedureAssetFileIfUnreferenced, lockAssemblyProcedureAssetFile } =
  await import('../../assembly-procedure-assets/index.js');

const describeIntegration = testDatabaseUrl ? describe : describe.skip;

const metadata = { kind: 'OVERLAY_IMAGE' as const, contentType: 'image/png', byteSize: 1, sha256: 'b'.repeat(64) };

describeIntegration('AssemblyProcedureAsset shared storageKey deletion', () => {
  const createdIds: string[] = [];

  async function createAsset(storageKey: string) {
    const id = randomUUID();
    createdIds.push(id);
    await prisma.assemblyProcedureAsset.create({ data: { ...metadata, id, storageKey } });
    return id;
  }

  afterAll(async () => {
    await prisma.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  afterEach(async () => {
    await prisma.assemblyProcedureAsset.deleteMany({ where: { id: { in: createdIds } } });
    createdIds.length = 0;
  });

  it('deletes the file only when the last row sharing the storageKey is collected', async () => {
    const storageKey = `shared-${randomUUID()}.png`;
    const first = await createAsset(storageKey);
    const second = await createAsset(storageKey);
    const storage = { delete: vi.fn(async () => undefined) };
    const gc = new AssemblyProcedureAssetGcService({ storage });

    await expect(gc.collect({ minAgeMs: 0, candidateAssetIds: [first] })).resolves.toMatchObject({ claimed: 1, physicallyDeleted: 0 });
    expect(storage.delete).not.toHaveBeenCalled();
    await expect(gc.collect({ minAgeMs: 0, candidateAssetIds: [second] })).resolves.toMatchObject({ claimed: 1, physicallyDeleted: 1 });
    expect(storage.delete).toHaveBeenCalledExactlyOnceWith({ storageKey });
  });

  it('waits for a lock holder that inserts a row with the same storageKey, then keeps the file', async () => {
    const storageKey = `racing-${randomUUID()}.png`;
    const storage = { delete: vi.fn(async () => undefined) };
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockHeld = new Promise<void>((resolve) => { locked = resolve; });

    const holder = prisma.$transaction(async (tx) => {
      await lockAssemblyProcedureAssetFile(tx, storageKey);
      const id = randomUUID();
      createdIds.push(id);
      await tx.assemblyProcedureAsset.create({ data: { ...metadata, id, storageKey } });
      locked();
      await released;
    });
    await lockHeld;

    const deletion = deleteAssemblyProcedureAssetFileIfUnreferenced(storageKey, storage);
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const [{ waiting }] = await prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND objid = ((hashtext(${storageKey}::text))::bigint & 4294967295)::oid`;
      if (waiting > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (attempt === 499) throw new Error('deletion never waited on the advisory lock');
    }
    expect(storage.delete).not.toHaveBeenCalled();

    release();
    await holder;
    await expect(deletion).resolves.toBe(false);
    expect(storage.delete).not.toHaveBeenCalled();
  });

  it('writes a new file when the candidate row is deleted while placement waits for the file lock', async () => {
    const materialStorageKey = `material-${randomUUID()}`;
    const candidateKey = `assembly-procedure-assets/candidate-${randomUUID()}.png`;
    const document = await prisma.assemblyProcedureDocument.create({ data: { name: materialStorageKey, imageRelativePath: '/test.png' } });
    const candidate = randomUUID();
    createdIds.push(candidate);
    await prisma.assemblyProcedureAsset.create({ data: { ...metadata, id: candidate, storageKey: candidateKey, materialStorageKey } });
    const save = vi.fn(async (input: { extension: string }) => ({
      assetId: randomUUID(), storageKey: `assembly-procedure-assets/new-${randomUUID()}${input.extension}`,
      relativeUrl: '/new', sha256: 'c'.repeat(64), size: 1, contentType: 'image/png'
    }));
    const { AssemblyProcedureDocumentAssetsService } = await import('../assembly-procedure-document-assets.service.js');
    const service = new AssemblyProcedureDocumentAssetsService({ storage: { save, delete: vi.fn() } as never, accessService: { requireAccessPassword: vi.fn() } as never, textCandidates: {} as never });
    vi.spyOn(service as never, 'lockEditableDocument' as never).mockResolvedValue({} as never);

    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const lockHeld = new Promise<void>((resolve) => { locked = resolve; });
    const holder = prisma.$transaction(async (tx) => {
      await lockAssemblyProcedureAssetFile(tx, candidateKey);
      locked();
      await released;
      await tx.assemblyProcedureAsset.delete({ where: { id: candidate } });
    });
    await lockHeld;
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#fff' } }).png().toBuffer();
    const placing = prisma.$transaction((tx) => service.placeMaterialImage({ documentId: document.id, bytes: png, contentType: 'image/png', materialStorageKey }, tx));
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const [{ waiting }] = await prisma.$queryRaw<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'advisory' AND NOT granted
          AND objid = ((hashtext(${candidateKey}::text))::bigint & 4294967295)::oid`;
      if (waiting > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (attempt === 499) throw new Error('placement never waited on the advisory lock');
    }
    release();
    await holder;
    const placed = await placing;
    createdIds.push(placed.assetId);
    expect(save).toHaveBeenCalledTimes(1);
    expect(placed.storageKey).not.toBe(candidateKey);
    await expect(prisma.assemblyProcedureAsset.findUnique({ where: { id: placed.assetId } })).resolves.toMatchObject({ materialStorageKey });
    await prisma.assemblyProcedureDocument.delete({ where: { id: document.id } });
  });
});
