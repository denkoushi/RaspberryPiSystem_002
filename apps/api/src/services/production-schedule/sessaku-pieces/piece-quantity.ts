import type { PieceSyncWinner } from './piece-sync-filter.js';
import { deletePieceBoardRecords } from './piece-board-records.js';
import { isPlanningBoardUnitSplitEnabled, SESSAKU_PIECE_LIMIT } from '@raspi-system/shared-types';
import { stateOrder } from '../grinding-planning-board/state.js';
import { sessakuPieceIdFromItemId, sessakuPieceParentItemId } from './piece-key.js';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { SessakuPieceQuantityWarning } from '@raspi-system/shared-types';
import { encodeSessakuPieceKey, sessakuPieceItemIds, acquireSessakuPieceBoardStateLocks, findSessakuPieceWinner, isGrindingPieceKey, piecesReferencing, readSessakuPieceSet, type SessakuPieceSet, type SessakuPieceLogicalKey } from './piece-key.js';
import { reconcileSessakuPieceProgress } from './piece-completion.js';

export type QuantityPiece = { id: string; position: number; quantity: number; isCompleted: boolean };
export function planSessakuPieceQuantities(pieces: readonly QuantityPiece[], nextTotal: number | null, externalCompleted: boolean, nextPosition: number, protectedIds: ReadonlySet<string> = new Set(), unitSplitEnabled = false, createId: () => string = randomUUID, enteredPieceIds?: ReadonlySet<string>): {
  pieces: QuantityPiece[]; quantityWarning: SessakuPieceQuantityWarning | null; nextPosition: number;
} {
  const sorted = [...pieces].sort((a, b) => a.position - b.position).map((p) => ({ ...p }));
  if (!sorted.length) return { pieces: sorted, quantityWarning: null, nextPosition };
  if (nextTotal == null || !Number.isSafeInteger(nextTotal) || nextTotal < 0 || nextTotal > 2_147_483_647) {
    return { pieces: sorted.filter((p) => p.quantity > 0), quantityWarning: 'INVALID_PLANNED_QUANTITY', nextPosition };
  }
  const completedTotal = sorted.filter((p) => p.isCompleted || externalCompleted || protectedIds.has(p.id)).reduce((n, p) => n + p.quantity, 0);
  if (completedTotal > nextTotal) return { pieces: sorted.filter((p) => p.quantity > 0), quantityWarning: 'COMPLETED_QUANTITY_EXCEEDS_PLAN', nextPosition };
  let delta = nextTotal - sorted.reduce((n, p) => n + p.quantity, 0);
  const unfinished = sorted.filter((p) => !p.isCompleted && !externalCompleted && !protectedIds.has(p.id)).reverse();
  if (delta > 0) {
    if (unitSplitEnabled && sorted.every((piece) => piece.quantity === 1)) {
      // Reserve the final available slot for overflow so the set never exceeds 50 pieces.
      while (delta > 0 && sorted.length < SESSAKU_PIECE_LIMIT) {
        const quantity = sorted.length === SESSAKU_PIECE_LIMIT - 1 ? delta : 1;
        const piece = { id: createId(), position: nextPosition++, quantity, isCompleted: false };
        sorted.push(piece);
        unfinished.unshift(piece);
        delta -= quantity;
      }
    }
    if (delta > 0) {
      if (unfinished[0]) unfinished[0].quantity += delta;
      else if (sorted.length >= SESSAKU_PIECE_LIMIT) {
        return { pieces: sorted, quantityWarning: 'INVALID_PLANNED_QUANTITY', nextPosition };
      } else sorted.push({ id: createId(), position: nextPosition++, quantity: delta, isCompleted: false });
    }
  } else {
    // Keep manually queued work when the reduced plan still has room for it.
    if (enteredPieceIds?.size) unfinished.sort((a, b) => Number(enteredPieceIds.has(a.id)) - Number(enteredPieceIds.has(b.id)));
    for (const piece of unfinished) {
      const reduction = Math.min(piece.quantity, -delta);
      piece.quantity -= reduction;
      delta += reduction;
      if (delta === 0) break;
    }
  }
  return { pieces: sorted.filter((p) => p.quantity > 0), quantityWarning: null, nextPosition };
}

type LinkedQuantityPiece = QuantityPiece & { sourcePieceId: string | null };

/** Cutting quantities are the baseline; the later row's own plan absorbs the difference at its tail. */
export function planLaterProcessPieceQuantities(pieces: readonly LinkedQuantityPiece[], sources: readonly QuantityPiece[], nextTotal: number | null, externalCompleted: boolean, nextPosition: number, consolidateUnfinished = false, protectedIds: ReadonlySet<string> = new Set()) {
  if (nextTotal == null || !Number.isSafeInteger(nextTotal) || nextTotal < 0 || nextTotal > 2_147_483_647) {
    return { pieces: pieces.filter((piece) => piece.quantity > 0).map((piece) => ({ ...piece })), quantityWarning: 'INVALID_PLANNED_QUANTITY' as const, nextPosition };
  }
  // External completion protects existing evidence; it must not recreate missing source pieces.
  if (externalCompleted) {
    return { pieces: pieces.filter((piece) => piece.quantity > 0).map((piece) => ({ ...piece })),
      quantityWarning: pieces.reduce((sum, piece) => sum + piece.quantity, 0) > nextTotal ? 'COMPLETED_QUANTITY_EXCEEDS_PLAN' as const : null, nextPosition };
  }
  let lastPosition = 0;
  // Reserve detached work first, even after cancellation; source-linked work absorbs the difference at the tail.
  const baseline: LinkedQuantityPiece[] = pieces.filter((piece) => piece.sourcePieceId === null || protectedIds.has(piece.id) && !sources.some((source) => source.id === piece.sourcePieceId))
    .map((piece) => ({ ...piece, position: ++lastPosition }));
  baseline.push(...sources.flatMap((source): LinkedQuantityPiece[] => {
    const previous = pieces.filter((piece) => piece.sourcePieceId === source.id);
    const completedTotal = previous.filter((piece) => piece.isCompleted || externalCompleted || protectedIds.has(piece.id)).reduce((sum, piece) => sum + piece.quantity, 0);
    let assignedUnfinished = false;
    const mapped = previous.flatMap((piece) => {
      if (piece.isCompleted || externalCompleted || protectedIds.has(piece.id)) return { ...piece };
      if (assignedUnfinished && consolidateUnfinished) return [];
      const quantity = assignedUnfinished ? 0 : Math.max(0, source.quantity - completedTotal);
      assignedUnfinished = true;
      return { ...piece, quantity };
    });
    if (!assignedUnfinished && completedTotal < source.quantity) {
      mapped.push({ id: randomUUID(), sourcePieceId: source.id, quantity: source.quantity - completedTotal, isCompleted: false, position: source.position });
    }
    return mapped.map((piece) => {
      lastPosition = Math.max(lastPosition + 1, source.position);
      return { ...piece, position: lastPosition };
    });
  }));
  const plan = planSessakuPieceQuantities(baseline, nextTotal, externalCompleted, Math.max(nextPosition, lastPosition + 1), protectedIds);
  // Additional work after all later pieces completed still belongs to the final cutting piece.
  lastPosition = 0;
  const linked = plan.pieces.map((piece) => {
    const previous = baseline.find((old) => old.id === piece.id);
    const sourcePieceId = previous ? previous.sourcePieceId : sources[sources.length - 1]?.id ?? null;
    return { ...piece, sourcePieceId };
  }).sort((a, b) => Number(a.sourcePieceId === null) - Number(b.sourcePieceId === null)).map((piece) => {
    // Keep the existing source order before detached work; assign positions after removing zero quantities.
    const sourcePosition = sources.find((source) => source.id === piece.sourcePieceId)?.position ?? 0;
    lastPosition = Math.max(lastPosition + 1, sourcePosition);
    return { ...piece, position: lastPosition };
  });
  // Completed later evidence can keep tails apart; never grow a later set past the 50-piece cap.
  const current = pieces.filter((piece) => piece.quantity > 0);
  if (linked.length > SESSAKU_PIECE_LIMIT && linked.length > current.length) {
    return { pieces: current.map((piece) => ({ ...piece })), quantityWarning: 'INVALID_PLANNED_QUANTITY' as const, nextPosition };
  }
  return { ...plan, pieces: linked };
}

export function quantityPlanChanges(set: SessakuPieceSet, plan: ReturnType<typeof planSessakuPieceQuantities>, nextTotal: number | null, sourcePieceSetId?: string) {
  plan = { ...plan, pieces: plan.pieces.filter((piece) => piece.quantity > 0) };
  const plannedQuantity = nextTotal != null && Number.isSafeInteger(nextTotal) && nextTotal >= 0 && nextTotal <= 2_147_483_647 ? nextTotal : null;
  const ids = new Set(plan.pieces.map((piece) => piece.id));
  const removed = set.pieces.filter((piece) => !ids.has(piece.id)).map((piece) => piece.id);
  const changed = !!sourcePieceSetId || removed.length > 0 || plan.pieces.some((piece) => {
    const old = set.pieces.find((old) => old.id === piece.id);
    return old?.quantity !== piece.quantity || old?.position !== piece.position;
  }) || plannedQuantity !== set.plannedQuantity || plan.quantityWarning !== set.quantityWarning;
  return { plan, plannedQuantity, removed, changed };
}

async function saveQuantityPlan(tx: Prisma.TransactionClient, set: SessakuPieceSet, input: ReturnType<typeof planSessakuPieceQuantities>, nextTotal: number | null, sources?: Map<string, string | null>, deferRemoval = false, sourcePieceSetId?: string) {
  const { plan, plannedQuantity, removed, changed } = quantityPlanChanges(set, input, nextTotal, sourcePieceSetId);
  if (!changed) return false;
  if (removed.length && !deferRemoval) await removeQuantityPieces(tx, set.csvDashboardId, removed);
  // Move survivors out of the position range before a changed source order is applied.
  const moved = plan.pieces.some((piece) => { const old = set.pieces.find((old) => old.id === piece.id); return old && old.position !== piece.position; });
  if (moved) await tx.productionScheduleSessakuPiece.updateMany({ where: { pieceSetId: set.id }, data: { position: { increment: Math.max(set.nextPosition, ...set.pieces.map((piece) => piece.position), ...plan.pieces.map((piece) => piece.position)) + plan.pieces.length + 1 } } });
  const added = plan.pieces.filter((piece) => !set.pieces.some((old) => old.id === piece.id));
  for (const piece of plan.pieces) {
    const old = set.pieces.find((old) => old.id === piece.id);
    if (old && (moved || old.quantity !== piece.quantity)) await tx.productionScheduleSessakuPiece.update({ where: { id: piece.id }, data: { quantity: piece.quantity, position: piece.position } });
  }
  if (added.length) await tx.productionScheduleSessakuPiece.createMany({ data: added.map((piece) => ({ ...piece,
    completedAt: piece.isCompleted ? new Date() : null, pieceSetId: set.id, sourcePieceId: sources?.get(piece.id) })) });
  await tx.productionScheduleSessakuPieceSet.update({ where: { id: set.id }, data: { sourcePieceSetId, plannedQuantity, quantityWarning: plan.quantityWarning, nextPosition: plan.nextPosition, version: { increment: 1 } } });
  return true;
}
async function removeQuantityPieces(tx: Prisma.TransactionClient, csvDashboardId: string, ids: string[]) {
  if (!ids.length) return;
  // Defence in depth: quantity correction must never cascade-delete operation evidence.
  const removable = await tx.productionScheduleSessakuPiece.findMany({
    where: { id: { in: ids }, isCompleted: false, opCompletions: { none: {} } }, select: { id: true, opSplits: true }
  });
  ids = removable.map((piece) => piece.id);
  if (!ids.length) return;
  await acquireSessakuPieceBoardStateLocks(tx);
  await deletePieceBoardRecords(tx, { csvDashboardId, itemKey: { in: removable.flatMap(sessakuPieceItemIds) } });
  await tx.productionScheduleSessakuPiece.deleteMany({ where: { id: { in: ids }, isCompleted: false, opCompletions: { none: {} } } });
}
async function readQuantitySource(tx: Prisma.TransactionClient, key: SessakuPieceLogicalKey, winners?: ReadonlyMap<string, PieceSyncWinner>) {
  const cached = winners?.get(encodeSessakuPieceKey(key));
  const winner = cached ?? await findSessakuPieceWinner(tx, key);
  if (!winner) return { hasWinner: false, external: false, manualCompleted: false, plannedQuantity: null };
  const [external, supplement, progress] = await Promise.all([
    cached ? { isExternallyCompleted: cached.external } : tx.productionScheduleExternalCompletion.findUnique({ where: { csvDashboardRowId: winner.id } }),
    cached ?? tx.productionScheduleOrderSupplement.findUnique({ where: { csvDashboardRowId: winner.id } }),
    tx.productionScheduleProgress.findUnique({ where: { csvDashboardRowId: winner.id } })
  ]);
  return { hasWinner: true, manualCompleted: progress?.isCompleted === true, external: external?.isExternallyCompleted === true, plannedQuantity: supplement?.plannedQuantity ?? null };
}

/** Import callers have no site; use the resources new pieces inherit on boards displaying this lot. */
async function readUnitSplitEnabled(tx: Prisma.TransactionClient, set: SessakuPieceSet): Promise<boolean> {
  const states = await tx.productionScheduleGrindingPlanningBoardProcessState.findMany({ where: { process: 'cutting', csvDashboardId: set.csvDashboardId } });
  const sites = states.filter((state) => stateOrder(state).includes(set.fseiban.trim())).map((state) => state.siteKey);
  if (!sites.length) return false;
  const parentId = sessakuPieceParentItemId(set);
  const [overrides, capacities] = await Promise.all([
    tx.productionScheduleGrindingPlanningBoardOverride.findMany({ where: { csvDashboardId: set.csvDashboardId, siteKey: { in: sites },
      itemKey: parentId } }),
    tx.productionScheduleGrindingPlanningBoardResourceCapacity.findMany({ where: { csvDashboardId: set.csvDashboardId, siteKey: { in: sites } } })
  ]);
  return sites.some((site) => {
    const parent = overrides.find((override) => override.siteKey === site && override.itemKey === parentId);
    const resourceCd = (parent?.overrideResourceCd ?? set.fsigencd).trim();
    return capacities.find((capacity) => capacity.siteKey === site && capacity.resourceCd === resourceCd)?.unitSplitEnabled
      ?? isPlanningBoardUnitSplitEnabled(resourceCd);
  });
}

export function protectedQuantityIds(set: SessakuPieceSet, records: readonly { pieceId: string; piece: { sourcePieceId: string | null } }[]) {
  const protectedIds = new Set(records.flatMap((record) => record.piece.sourcePieceId ? [record.pieceId, record.piece.sourcePieceId] : [record.pieceId]));
  for (const piece of set.pieces) if (piece.opSplits?.length) protectedIds.add(piece.id);
  return protectedIds;
}

/** Caller holds all related logical locks. Progress for the requested row is published by its caller. */
export async function reconcileSessakuPieceQuantities(tx: Prisma.TransactionClient, key: SessakuPieceLogicalKey, nextTotal: number | null, consolidateUnfinished = false,
  initialLinkedSource?: { set: SessakuPieceSet; plannedQuantity: number | null; target?: SessakuPieceSet },
  winners?: ReadonlyMap<string, PieceSyncWinner>): Promise<boolean> {
  if (isGrindingPieceKey(key)) return false;
  const set = initialLinkedSource?.target ?? await readSessakuPieceSet(tx, key);
  if (!set || !set.pieces.length && !set.sourcePieceSetId) return false;
  // The split caller already locked and checked this unfinished winner and its source.
  // Reuse those facts for an empty linked set instead of re-reading both CSV rows per process.
  if (initialLinkedSource && !set.pieces.length && set.sourcePieceSetId === initialLinkedSource.set.id) {
    const total = nextTotal ?? initialLinkedSource.plannedQuantity ?? initialLinkedSource.set.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
    const plan = planLaterProcessPieceQuantities([], initialLinkedSource.set.pieces, total, false, set.nextPosition, consolidateUnfinished);
    return saveQuantityPlan(tx, set, plan, total, new Map(plan.pieces.map((piece) => [piece.id, piece.sourcePieceId])));
  }
  const records = await tx.productionScheduleSessakuPieceOpCompletion.findMany({
    where: { piece: { pieceSet: { csvDashboardId: set.csvDashboardId, fseiban: key.fseiban, fhincd: key.fhincd } } },
    select: { pieceId: true, piece: { select: { sourcePieceId: true } } }
  });
  const protectedIds = protectedQuantityIds(set, records);
  const source = await readQuantitySource(tx, key, winners);
  const linked = set.pieces.filter((piece) => piece.sourcePieceId);
  if (linked.length || set.sourcePieceSetId) {
    if (!source.hasWinner) return false;
    const cutting = set.sourcePieceSetId
      ? await tx.productionScheduleSessakuPieceSet.findUnique({ where: { id: set.sourcePieceSetId }, include: { pieces: { orderBy: { position: 'asc' } } } })
      : (await tx.productionScheduleSessakuPiece.findFirst({ where: { id: linked[0].sourcePieceId! }, include: { pieceSet: { include: { pieces: { orderBy: { position: 'asc' } } } } } }))?.pieceSet;
    if (!cutting) return false;
    const cuttingSource = await readQuantitySource(tx, cutting, winners);
    const total = nextTotal ?? cuttingSource.plannedQuantity ?? cutting.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
    const plan = planLaterProcessPieceQuantities(set.pieces, cutting.pieces, total, source.external, set.nextPosition, consolidateUnfinished, protectedIds);
    if (!set.pieces.length && source.manualCompleted) plan.pieces = plan.pieces.map((piece) => ({ ...piece, isCompleted: true }));
    return saveQuantityPlan(tx, set, plan, total, new Map(plan.pieces.map((piece) => [piece.id, piece.sourcePieceId])), false, set.sourcePieceSetId ? undefined : cutting.id);
  }
  const later = await tx.productionScheduleSessakuPieceSet.findMany({
    where: { csvDashboardId: set.csvDashboardId, OR: [{ sourcePieceSetId: set.id }, { pieces: { some: { sourcePieceId: { in: set.pieces.map((piece) => piece.id) } } } }] },
    include: { pieces: { orderBy: { position: 'asc' } } }
  });
  const unitSplitEnabled = nextTotal != null && nextTotal > set.pieces.reduce((sum, piece) => sum + piece.quantity, 0)
    && set.pieces.every((piece) => piece.quantity === 1) && await readUnitSplitEnabled(tx, set);
  const shrinking = nextTotal != null && nextTotal < set.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
  const entered = shrinking ? await tx.productionScheduleGrindingPlanningBoardOverride.findMany({
    where: { csvDashboardId: set.csvDashboardId, entered: true, itemKey: { in: set.pieces.flatMap(sessakuPieceItemIds) } },
    select: { itemKey: true }
  }) : [];
  const enteredPieceIds = new Set(entered.flatMap(row => {
    const id = sessakuPieceIdFromItemId(row.itemKey);
    return id ? [id] : [];
  }));
  const plan = planSessakuPieceQuantities(set.pieces, nextTotal, source.external, set.nextPosition, protectedIds, unitSplitEnabled, undefined, enteredPieceIds);
  const removed = set.pieces.filter((piece) => !plan.pieces.some((next) => next.id === piece.id)).map((piece) => piece.id);
  // Never discard completed evidence in a later process to satisfy a reduced cutting plan.
  const laterDetails = await Promise.all(later.map((process) => readQuantitySource(tx, process, winners)));
  const plannedTotal = plan.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
  const cuttingShrinks = plannedTotal < set.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
  if (later.some((process, index) => laterDetails[index].hasWinner && (
    (cuttingShrinks && process.pieces.filter((piece) => piece.isCompleted || laterDetails[index].external).reduce((sum, piece) => sum + piece.quantity, 0) > plannedTotal)
    || set.pieces.some((cutting) => {
      const completed = process.pieces.filter((piece) => piece.sourcePieceId === cutting.id && (piece.isCompleted || laterDetails[index].external)).reduce((sum, piece) => sum + piece.quantity, 0);
      const nextQuantity = plan.pieces.find((piece) => piece.id === cutting.id)?.quantity ?? 0;
      return nextQuantity < cutting.quantity && completed > nextQuantity;
    })))) {
    plan.pieces = set.pieces;
    plan.quantityWarning = 'COMPLETED_QUANTITY_EXCEEDS_PLAN';
    removed.length = 0;
  }
  // Invalid later plans retain their source references; retain the cutting pieces too.
  if (removed.length && later.some((process, index) => {
    if (isGrindingPieceKey(process)) {
      return piecesReferencing(process.pieces, removed).length > 0;
    }
    const detail = laterDetails[index];
    if (!detail.hasWinner) return false;
    const total = detail.plannedQuantity ?? nextTotal ?? plan.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
    return piecesReferencing(planLaterProcessPieceQuantities(process.pieces as LinkedQuantityPiece[], plan.pieces, total, detail.external, process.nextPosition, false, protectedIds).pieces, removed).length > 0;
  })) {
    plan.pieces = set.pieces;
    plan.quantityWarning = 'INVALID_PLANNED_QUANTITY';
    removed.length = 0;
  }
  const changed = await saveQuantityPlan(tx, set, plan, nextTotal, undefined, true);
  for (const [index, process] of later.entries()) {
    if (isGrindingPieceKey(process)) continue;
    const detail = laterDetails[index];
    if (!detail.hasWinner) {
      const references = piecesReferencing(process.pieces, removed);
      if (references.length) {
        await removeQuantityPieces(tx, set.csvDashboardId, references.filter((piece) => !piece.isCompleted && !protectedIds.has(piece.id)).map((piece) => piece.id));
        await tx.productionScheduleSessakuPiece.updateMany({ where: { id: { in: references.filter((piece) => piece.isCompleted || protectedIds.has(piece.id)).map((piece) => piece.id) } }, data: { sourcePieceId: null } });
        await tx.productionScheduleSessakuPieceSet.update({ where: { id: process.id }, data: { version: { increment: 1 } } });
      }
      continue;
    }
    const total = detail.plannedQuantity ?? nextTotal ?? plan.pieces.reduce((sum, piece) => sum + piece.quantity, 0);
    const laterPlan = planLaterProcessPieceQuantities(process.pieces as LinkedQuantityPiece[], plan.pieces, total, detail.external, process.nextPosition, false, protectedIds);
    if (!process.pieces.length && detail.manualCompleted) laterPlan.pieces = laterPlan.pieces.map((piece) => ({ ...piece, isCompleted: true }));
    await saveQuantityPlan(tx, process, laterPlan, total, new Map(laterPlan.pieces.map((piece) => [piece.id, piece.sourcePieceId])), false, process.sourcePieceSetId ? undefined : set.id);
    await reconcileSessakuPieceProgress(tx, process, { emptyIsIncomplete: true, winner: winners?.get(encodeSessakuPieceKey(process)) });
  }
  if (removed.length) await removeQuantityPieces(tx, set.csvDashboardId, removed);
  return changed;
}
