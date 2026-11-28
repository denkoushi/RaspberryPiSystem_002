import { randomUUID } from 'node:crypto';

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
});
