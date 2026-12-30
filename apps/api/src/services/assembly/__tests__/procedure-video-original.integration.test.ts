import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

import { sha256Hex } from '../../../lib/sha256.js';
import { prisma } from '../../../lib/prisma.js';
import { FileStorageIntegrityCatalog } from '../../file-storage/file-storage-integrity-catalog.js';
import { LocalDurableFileStore } from '../../file-storage/local-durable-file-store.js';
import { ProcedureVideoProcessingService } from '../procedure-video-processing.service.js';
import { ProcedureVideoService } from '../procedure-video.service.js';

it('keeps an identical attachment received while deletion of the previous original is delayed', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'procedure-video-original-'));
  const store = new LocalDurableFileStore(root, new FileStorageIntegrityCatalog(root), { minimumFreeBytes: 1 });
  const processing = new ProcedureVideoProcessingService(undefined, prisma, store);
  const receiver = new ProcedureVideoService(prisma, store);
  const buffer = Buffer.from(randomUUID());
  const sha256 = sha256Hex(buffer);
  const first = randomUUID(), second = randomUUID();
  const ingest = (id: string) => receiver.ingest(
    { buffer, sha256, gmailDedupeKey: id, filename: 'test.mp4', contentType: 'video/mp4' },
    { gmailMessageId: id, fromEmail: null, subjectHint: null, receivedAt: new Date() }
  );
  try {
    await store.initialize(['procedure-videos']);
    await ingest(first);
    const ready = await prisma.procedureVideo.update({ where: { gmailDedupeKey: first }, data: { status: 'READY' } });
    const remove = store.delete.bind(store);
    // Start receiving another message after the old reference has been cleared but before unlink.
    const deletion = vi.spyOn(store, 'delete').mockImplementationOnce(async (key, options) => {
      await ingest(second);
      await remove(key, options);
    });
    await processing['cleanupOriginal'](ready.id, ready.sourceStorageKey!);
    expect(deletion).toHaveBeenCalledOnce();
    expect(await prisma.procedureVideo.findUniqueOrThrow({ where: { id: ready.id } })).toMatchObject({ sourceStorageKey: null });
    const pending = await prisma.procedureVideo.findUniqueOrThrow({ where: { gmailDedupeKey: second } });
    expect(pending.status).toBe('PENDING');
    expect(await store.read(pending.sourceStorageKey!, { verifyIntegrity: true })).toEqual(buffer);
    expect(pending.sourceStorageKey).not.toBe(ready.sourceStorageKey);
    await expect(store.stat(ready.sourceStorageKey!)).rejects.toThrow();
    const retry = await Promise.all([ingest(second), ingest(second)]);
    expect(retry).toEqual([false, false]);
    expect(await store.read(pending.sourceStorageKey!, { verifyIntegrity: true })).toEqual(buffer);
  } finally {
    await prisma.procedureVideo.deleteMany({ where: { gmailDedupeKey: { in: [first, second] } } });
    await rm(root, { recursive: true, force: true });
  }
});
