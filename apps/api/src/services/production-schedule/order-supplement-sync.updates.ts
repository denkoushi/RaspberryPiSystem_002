import { Prisma, type PrismaClient } from '@prisma/client';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { REPLACEMENT_TX_MAX_WAIT_MS, type ExistingSupplementMap, type ReplacementUpdateInput } from './order-supplement-sync.pipeline.js';
import { loadPieceWinners, planPieces } from './sessaku-pieces/piece-sync-plan.js';
import { encodeSessakuPieceKey, LIVE_PIECE_SET, sessakuPieceKeyFromRow, type SessakuPieceLogicalKey } from './sessaku-pieces/piece-key.js';

const BATCH_SIZE = 2_000;
// Read-only and lock-free. The Pi 5 may need more than a minute, and a timeout would fail the whole sync.
const SPLIT_TX_TIMEOUT_MS = 600_000;

function partKey({ fseiban, fhincd }: { fseiban: string; fhincd: string }): string {
  return JSON.stringify([fseiban, fhincd]);
}

export async function splitSupplementUpdates(
  client: PrismaClient,
  inputs: ReplacementUpdateInput[],
  existingByKey: ExistingSupplementMap,
  pieceQuantityByRowId: ReadonlyMap<string, number | null>,
  now: Date,
  creates: Prisma.ProductionScheduleOrderSupplementCreateManyInput[] = []
) {
  const existingById = new Map([...existingByKey.values()].map((row) => [row.id, row]));
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { id } of inputs) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }

  const candidates = new Map<string, string>();
  for (const { id, data } of inputs) {
    const existing = existingById.get(id);
    if (!existing || duplicates.has(id)) continue;
    // A piece set created during this sync would take this quantity, so keep differing rows on the locked path.
    const pieceQuantity = pieceQuantityByRowId.get(existing.csvDashboardRowId);
    if (pieceQuantity !== undefined && pieceQuantity !== existing.plannedQuantity) continue;
    const unchanged = Object.entries(data).every(([field, value]) => {
      if (field === 'lastSeenAt' || value === undefined) return true;
      const previous = existing[field as keyof typeof existing];
      return value instanceof Date
        ? previous instanceof Date && previous.getTime() === value.getTime()
        : previous === value;
    });
    // A winner change always takes the locked path, which checks both old and new row IDs.
    if (unchanged) candidates.set(id, existing.csvDashboardRowId);
  }

  const createIds = new Set(creates.map(row => row.csvDashboardRowId));
  const changedRows = new Set(createIds);
  for (const { id, data } of inputs) {
    if (candidates.has(id)) continue;
    const previous = existingById.get(id);
    if (previous) changedRows.add(previous.csvDashboardRowId);
    if (typeof data.csvDashboardRowId === 'string') changedRows.add(data.csvDashboardRowId);
  }
  const withoutSets = await client.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const sets = await tx.productionScheduleSessakuPieceSet.findMany({
      where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, ...LIVE_PIECE_SET },
      select: { id: true, fseiban: true, fhincd: true, fsigencd: true, fkojun: true, productNo: true }
    });
    const partsWithSets = new Set(sets.map(partKey));
    const unrelatedCreates = new Set<string>();
    const changed = new Set<string>();
    const check = new Set<string>();
    const byRow = new Map<string, SessakuPieceLogicalKey>();
    const missing = new Set([...candidates.values(), ...changedRows]);
    const rowIds = [...missing];
    for (let i = 0; i < rowIds.length; i += BATCH_SIZE) {
      const rows = await tx.csvDashboardRow.findMany({
        where: { id: { in: rowIds.slice(i, i + BATCH_SIZE) } },
        select: { id: true, rowData: true }
      });
      for (const { id, rowData } of rows) {
        missing.delete(id);
        const key = sessakuPieceKeyFromRow(rowData);
        const part = partKey(key);
        if (!partsWithSets.has(part)) {
          if (createIds.has(id)) unrelatedCreates.add(id);
          continue;
        }
        byRow.set(id, key);
        if (changedRows.has(id)) changed.add(part);
        else check.add(part);
      }
    }
    const stable = sets.filter(set => check.has(partKey(set)) && !changed.has(partKey(set)));
    const winners = await loadPieceWinners(tx, stable, { filterBySeiban: true });
    const { keys } = await planPieces(tx, stable, winners, new Map());
    for (const key of keys) changed.add(partKey(key));
    for (const [rowId, key] of byRow) {
      const winner = winners.get(encodeSessakuPieceKey(key));
      if (winner !== undefined && winner !== rowId) changed.add(partKey(key));
    }
    for (const [id, rowId] of candidates) {
      const key = byRow.get(rowId);
      if (missing.has(rowId) || (key && changed.has(partKey(key)))) candidates.delete(id);
    }
    return unrelatedCreates;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: REPLACEMENT_TX_MAX_WAIT_MS, timeout: SPLIT_TX_TIMEOUT_MS });

  const ids = [...candidates.keys()];
  return {
    withoutSets,
    updateInputs: inputs.filter(({ id }) => !candidates.has(id)),
    lastSeenOnly: { count: ids.length, update: () => updateSupplementLastSeen(client, ids, now) }
  };
}

async function updateSupplementLastSeen(client: PrismaClient, ids: string[], now: Date) {
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE);
    const count = await client.$executeRaw`
      UPDATE "ProductionScheduleOrderSupplement"
      SET "lastSeenAt" = ${now.toISOString()}::timestamptz AT TIME ZONE 'UTC'
      WHERE "id" IN (${Prisma.join(batch)})
    `;
    if (count !== batch.length) throw new Error('Order supplement missing during lastSeenAt update');
  }
}
