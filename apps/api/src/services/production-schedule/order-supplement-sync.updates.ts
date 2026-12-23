import { Prisma, type PrismaClient } from '@prisma/client';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import type { ExistingSupplementMap, ReplacementUpdateInput } from './order-supplement-sync.pipeline.js';
import { sessakuPieceKeyFromRow } from './sessaku-pieces/piece-key.js';

const BATCH_SIZE = 2_000;

function partKey({ fseiban, fhincd }: { fseiban: string; fhincd: string }): string {
  return JSON.stringify([fseiban, fhincd]);
}

export async function splitSupplementUpdates(
  client: PrismaClient,
  inputs: ReplacementUpdateInput[],
  existingByKey: ExistingSupplementMap,
  pieceQuantityByRowId: ReadonlyMap<string, number | null>,
  now: Date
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

  if (candidates.size) {
    const sets = await client.productionScheduleSessakuPieceSet.findMany({
      where: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        OR: [{ pieces: { some: {} } }, { sourcePieceSetId: { not: null } }]
      },
      select: { fseiban: true, fhincd: true }
    });
    const partsWithSets = new Set(sets.map(partKey));
    if (partsWithSets.size) {
      const rowIds = [...new Set(candidates.values())];
      const unrelated = new Set<string>();
      for (let i = 0; i < rowIds.length; i += BATCH_SIZE) {
        const rows = await client.csvDashboardRow.findMany({
          where: { id: { in: rowIds.slice(i, i + BATCH_SIZE) } },
          select: { id: true, rowData: true }
        });
        for (const row of rows) {
          if (!partsWithSets.has(partKey(sessakuPieceKeyFromRow(row.rowData)))) unrelated.add(row.id);
        }
      }
      for (const [id, rowId] of candidates) {
        if (!unrelated.has(rowId)) candidates.delete(id);
      }
    }
  }

  const ids = [...candidates.keys()];
  return {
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
