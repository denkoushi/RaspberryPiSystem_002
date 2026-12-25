import { encodeSessakuPieceKey, isGrindingPieceKey, sessakuPieceLockName, type SessakuPieceLogicalKey, type SessakuPieceSet } from './piece-key.js';
import { pieceProgressPlan } from './piece-completion.js';
import { planLaterProcessPieceQuantities, planSessakuPieceQuantities, protectedQuantityIds, quantityPlanChanges } from './piece-quantity.js';

export type PieceSyncWinner = { id: string; external: boolean; plannedQuantity: number | null };
export type PieceWinnerState = Omit<PieceSyncWinner, 'id'> & { previousCompleted?: boolean };

function partNeedsSync(sets: SessakuPieceSet[], winners: ReadonlyMap<string, PieceWinnerState>, changed: ReadonlySet<string>) {
  const byId = new Map(sets.map(set => [set.id, set]));
  const records = sets.flatMap(set => set.pieces.filter(piece => piece.opCompletions?.length)
    .map(piece => ({ pieceId: piece.id, piece })));
  return sets.some(set => {
    if (isGrindingPieceKey(set)) return false;
    const key = encodeSessakuPieceKey(set);
    const winner = winners.get(key);
    if (!winner || changed.has(key) || set.quantityWarning || !set.pieces.length || set.pieces.some(p => p.quantity <= 0)) return true;
    const source = set.sourcePieceSetId ? byId.get(set.sourcePieceSetId) : undefined;
    if (set.sourcePieceSetId && (!source || source.sourcePieceSetId || isGrindingPieceKey(source))) return true;
    if (set.pieces.some(p => p.sourcePieceId && !source?.pieces.some(s => s.id === p.sourcePieceId))) return true;
    const total = winner.plannedQuantity ?? (source && winners.get(encodeSessakuPieceKey(source))?.plannedQuantity);
    if (total == null || total !== set.pieces.reduce((sum, piece) => sum + piece.quantity, 0)) return true;
    if (pieceProgressPlan(set, winner.external, winner.previousCompleted, winner.plannedQuantity).write) return true;
    if (!source) {
      const plan = planSessakuPieceQuantities(set.pieces, total, winner.external, set.nextPosition, protectedQuantityIds(set, records));
      return quantityPlanChanges(set, plan, total).changed;
    }
    // 後工程自身と切削からの連動では、opSplits で保護する片が異なる。
    return [set, source].some(origin => {
      const plan = planLaterProcessPieceQuantities(set.pieces, source.pieces, total, winner.external, set.nextPosition, false, protectedQuantityIds(origin, records));
      return quantityPlanChanges(set, plan, total).changed;
    });
  });
}

export function filterPieceSyncKeys<T extends SessakuPieceLogicalKey>(keys: readonly T[], live: readonly SessakuPieceSet[],
  winners: ReadonlyMap<string, PieceWinnerState>, changed: ReadonlySet<string>) {
  // 組間の参照は同じ部品内に閉じる。連動更新を落とさないよう部品ごとに残し、元の順序を保つ。
  const parts = new Map<string, SessakuPieceSet[]>();
  const seen = new Set<string>();
  for (const set of live) {
    const part = sessakuPieceLockName(set);
    if (!parts.has(part)) parts.set(part, []);
    parts.get(part)!.push(set);
    seen.add(encodeSessakuPieceKey(set));
  }
  const needed = new Set<string>();
  for (const key of keys) if (!seen.has(encodeSessakuPieceKey(key))) needed.add(sessakuPieceLockName(key));
  for (const [part, sets] of parts) if (partNeedsSync(sets, winners, changed)) needed.add(part);
  return keys.filter(key => needed.has(sessakuPieceLockName(key)));
}
