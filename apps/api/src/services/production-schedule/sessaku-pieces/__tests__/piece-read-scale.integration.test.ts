import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../constants.js';
import { readSessakuPieceSetsByKeys } from '../piece-key.js';

const { hasDedicatedDatabase } = await vi.hoisted(async () => {
  // Hoisted above the imports, so the service singleton connects to the same dedicated database.
  const { ciWorkerDatabaseUrl } = await import('../../../../test/ci-worker-database.js');
  const url = process.env.TEST_DATABASE_URL ?? ciWorkerDatabaseUrl();
  const hasDedicatedDatabase = Boolean(url) && !['/borrow_return', '/postgres', '/template1'].includes(new URL(url!).pathname);
  if (hasDedicatedDatabase) process.env.DATABASE_URL = url;
  return { hasDedicatedDatabase };
});
const describeDb = hasDedicatedDatabase ? describe : describe.skip;
// PostgreSQL accepts 32,767 bind values in one statement.
const SETS = 110;
const PIECES = 300;

describeDb('piece read beyond the bind value limit', () => {
  const fseiban = `SCALE-${randomUUID().slice(0, 8)}`;
  const key = (index: number, fkojun: string) => ({
    fseiban, fhincd: `P${index}`, fsigencd: '021', fkojun, productNo: String(index).padStart(10, '0')
  });
  const source = Array.from({ length: SETS }, (_, index) => ({ id: randomUUID(), key: key(index, '10') }));
  const later = Array.from({ length: SETS }, (_, index) => ({ id: randomUUID(), key: key(index, '20') }));
  const sourcePieces = source.flatMap(({ id }) => Array.from({ length: PIECES }, (_, index) => ({
    id: randomUUID(), pieceSetId: id, position: PIECES - index, quantity: 1
  })));

  beforeAll(async () => {
    await prisma.csvDashboard.upsert({ where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID }, update: {},
      create: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID, name: 'piece-scale', columnDefinitions: [], templateConfig: {} } });
    await prisma.productionScheduleSessakuPieceSet.createMany({ data: [...source, ...later].map((set) => ({
      id: set.id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, ...set.key
    })) });
    await prisma.productionScheduleSessakuPiece.createMany({ data: sourcePieces });
    await prisma.productionScheduleSessakuPiece.createMany({ data: sourcePieces.map((piece, index) => ({
      pieceSetId: later[Math.floor(index / PIECES)]!.id, position: piece.position, quantity: 1, sourcePieceId: piece.id
    })) });
    await prisma.productionScheduleSessakuPieceOpSplit.createMany({ data: [30, 10, 20].map((fromOpNo) => ({
      pieceId: sourcePieces[0]!.id, fromOpNo, sourceResourceCd: '021'
    })) });
  }, 120_000);

  afterAll(async () => {
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { id: { in: later.map(({ id }) => id) } } });
    await prisma.productionScheduleSessakuPieceSet.deleteMany({ where: { id: { in: source.map(({ id }) => id) } } });
  }, 120_000);

  it('returns every piece in order with its splits and the last split of its source', async () => {
    expect(sourcePieces.length).toBeGreaterThan(32_767);
    const sets = [...(await readSessakuPieceSetsByKeys(prisma, [...source, ...later].map((set) => set.key))).values()];
    expect(sets).toHaveLength(SETS * 2);
    for (const set of sets) expect(set.pieces.map((piece) => piece.position)).toEqual(Array.from({ length: PIECES }, (_, index) => index + 1));
    const pieces = sets.flatMap((set) => set.pieces);
    expect(pieces.find((piece) => piece.id === sourcePieces[0]!.id)?.opSplits?.map((split) => split.fromOpNo)).toEqual([10, 20, 30]);
    expect(pieces.find((piece) => piece.sourcePieceId === sourcePieces[0]!.id)?.sourcePiece?.opSplits).toEqual([{ fromOpNo: 30 }]);
  }, 120_000);
});
