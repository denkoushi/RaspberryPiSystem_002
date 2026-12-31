import { grindingPlanningBoardLaneKey, testBarFields } from '@raspi-system/shared-types';
import { useLayoutEffect } from 'react';

import { planningBoardItemResource } from './planningBoardItemResource';
import { PieceOperationBlockedError } from './planningBoardPieceOps';
import { samePlanningBoardReorderBand } from './planningBoardReorderBand';
import { planningBoardWriteErrorMessage } from './planningBoardWriteConflict';

import type { PlacementOperation } from './planningBoardPlacements';
import type { ConfirmedPlanningBoardItem, KeptMountTiming, SavedLaneRevision, SavedPlacement } from './planningBoardWriteProjection';
import type { PlanningBoardWrite, PlanningBoardWriteResult, QueuedWrite } from './usePlanningBoardWriteQueue';
import type { AlternateRows, GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardLaneRevisions, GrindingPlanningBoardResponse, GrindingPlanningBoardTestBar, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

export const PLANNING_BOARD_REFRESH_TIMEOUT_MS = 30_000;
/** A silent reread has no one waiting, so a slow line may take longer before it is given up. */
export const PLANNING_BOARD_SILENT_REFRESH_TIMEOUT_MS = 60_000;

export type RefreshedPlanningBoard = Pick<GrindingPlanningBoardResponse, 'items' | 'sourceRevision'> & { alternatePartKeys?: string[]; alternateRows?: AlternateRows } &
  Partial<Pick<GrindingPlanningBoardResponse, 'laneRevisions' | 'testBars' | 'nextTestBarSequence' |
    'registeredFseibans' | 'uncheckedFseibans' | 'excelNonMachineFseibans' | 'category' | 'resourceCategories' | 'processStates'>>;

export function readRefreshedBoard(result: unknown, requiredLanes: ReadonlySet<string>) {
  if (!result || typeof result !== 'object' || !('isError' in result) || result.isError !== false) {
    throw new Error('Planning board refresh failed');
  }
  const board = ('data' in result ? result.data : undefined) as Partial<RefreshedPlanningBoard> | undefined;
  if (typeof board?.sourceRevision !== 'string' || !board.sourceRevision || !Array.isArray(board.items) ||
    [...requiredLanes].some((lane) => !board.laneRevisions?.[lane]) ||
    [...board.items, ...board.testBars ?? []].some((item) => !item.itemRevision || !Number.isSafeInteger(item.version))) {
    throw new Error('Planning board refresh is missing revisions');
  }
  return board as RefreshedPlanningBoard;
}

export async function waitForPlanningBoardRead(read: () => Promise<unknown>, signal: AbortSignal, timeoutMs = PLANNING_BOARD_REFRESH_TIMEOUT_MS) {
  signal.throwIfAborted();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('Planning board refresh interrupted'));
    signal.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => reject(new Error('Planning board refresh timed out')), timeoutMs);
  });
  try {
    return await Promise.race([interrupted, Promise.resolve().then(() => { signal.throwIfAborted(); return read(); })]);
  } finally {
    clearTimeout(timeout);
    if (abort) signal.removeEventListener('abort', abort);
  }
}

export const laneKey = grindingPlanningBoardLaneKey;

export function viewedLaneGuard(baseline: GrindingPlanningBoardLaneRevisions | undefined, sent: Map<string, string>) {
  return baseline && ((resources: readonly (string | null)[]) => Object.fromEntries(resources.flatMap(cd => {
    const key = laneKey(cd), revision = baseline[key];
    if (!revision) return [];
    sent.set(key, revision);
    return [[key, revision]];
  })));
}

export function requireViewedLanes(required: Set<string>, keys: Iterable<string>, viewed: GrindingPlanningBoardLaneRevisions | undefined) {
  for (const key of keys) if (viewed?.[key]) required.add(key);
}

type LaneWrite = Pick<PlanningBoardWrite, 'itemWrite' | 'laneBaseline' | 'laneResources'>;
export const guardsLane = (write: LaneWrite, key: string) =>
  !write.itemWrite && Boolean(write.laneBaseline?.[key] && write.laneResources?.some((cd) => laneKey(cd) === key));

export const sharesLane = (a: PlanningBoardWrite, b: PlanningBoardWrite) =>
  a.laneResources?.some((resource) => b.laneResources?.some((other) => laneKey(resource) === laneKey(other))) ?? false;

/** A placement names its own bars and is not checked against the whole lane, so after a completion only bars it changed without a known revision need the read. */
export function placesUnreadBars({ payload }: PlacementOperation, affected: ReadonlySet<string>, answered: readonly GrindingPlanningBoardItem[] = [],
  confirmed?: ReadonlyMap<string, ConfirmedPlanningBoardItem>) {
  const revisions = new Map(answered.map((piece) => [piece.itemId, piece.itemRevision]));
  return payload.placements.some(group => group.items.some(bar => {
    const saved = confirmed?.get(bar.itemId);
    return affected.has(bar.itemId) && !saved?.proven.has(bar.itemRevision) &&
      (saved?.item.itemRevision ?? revisions.get(bar.itemId)) !== bar.itemRevision;
  }));
}

/** A machine lane holds thousands of bars, so look the IDs up in a set. */
export function sharesId(a: readonly string[], b: readonly string[]) {
  const ids = new Set(b);
  return a.some((id) => ids.has(id));
}

export function overlap(a: PlanningBoardWrite, b: PlanningBoardWrite, scopedOrder = false) {
  return Boolean(a.order && b.order && (!scopedOrder || !a.laneResources?.length || !b.laneResources?.length || sharesLane(a, b))) ||
    sharesId(a.itemIds, b.itemIds) ||
    Boolean((a.wholeSeiban || b.wholeSeiban) && a.seibans.some((id) => b.seibans.includes(id)));
}

type BoardView = Pick<GrindingPlanningBoardResponse, 'items' | 'sourceRevision' | 'laneRevisions'> & { snapshotId?: string };
export function sameBoardView(a: BoardView, b: BoardView) {
  return a.items === b.items && a.sourceRevision === b.sourceRevision && a.laneRevisions === b.laneRevisions && a.snapshotId === b.snapshotId;
}

/** The bars a write reaches: its own, the pieces of its parent and every bar of its part. */
const reaches = (ids: { has(id: string): boolean }, part: string | null | undefined, row: GrindingPlanningBoardItem) =>
  ids.has(row.itemId) || ids.has(row.parentItemId ?? '') || Boolean(part && row.fhincd?.trim() === part);

export function refreshDependency(next: PlanningBoardWrite, result: PlanningBoardWriteResult, requestItems: GrindingPlanningBoardItem[],
  unproven: Set<string>, confirmed: ReadonlyMap<string, ConfirmedPlanningBoardItem>) {
  const affected = new Set([...next.itemIds, ...(result.pieceSet?.affectedItemIds ?? [])]);
  const part = next.refreshPart ? next.itemWrite?.part : undefined;
  const changedRows = [...requestItems, ...(result.pieceSet?.pieces ?? [])].filter(item => reaches(affected, part, item));
  const itemRefresh = next.refreshLanes || next.refreshPart;
  const lanes = itemRefresh
    ? new Set([...(next.laneResources ?? []), ...changedRows.map(planningBoardItemResource)].map(laneKey)) : unproven;
  const dependsOnRead = (pending: PlanningBoardWrite) => {
    const previous = next.itemWrite;
    if ((previous?.rowCompletion || previous?.pieceParent) && pending.localRequest?.operationType === 'placements') {
      return placesUnreadBars(pending.localRequest, affected, result.pieceSet?.pieces, confirmed);
    }
    const independent = (previous?.rowCompletion && pending.itemWrite?.rowCompletion) ||
      (previous?.pieceParent && previous.pieceParent === pending.itemWrite?.pieceParent);
    const samePart = part && (pending.itemWrite?.part === part || pending.waiting?.some(row => row.fhincd?.trim() === part));
    if (itemRefresh && !independent && (samePart || overlap(next, pending, true) || pending.itemIds.some(id => affected.has(id)))) return true;
    return [...lanes].some(lane => guardsLane(pending, lane) && (itemRefresh || pending.laneBaseline?.[lane] !== result.laneRevisions?.[lane]));
  };
  return { lanes, dependsOnRead };
}

/** Writes other than bar writes and drags that may stay queued until the board is read. */
export const canAwaitRead = (write: PlanningBoardWrite) => Boolean(write.targets) || write.localRequest?.operationType === 'due-scope';

export function needsRead(current: ReturnType<typeof createState>, pending: PlanningBoardWrite) {
  return current.refreshDependencies.some(depends => depends(pending)) ||
    Boolean(pending.waiting && pending.seibans.some(id => current.awaitingItems.has(id)));
}

type WatchedWrite = PlanningBoardWrite & Pick<QueuedWrite, 'checked' | 'invalidTarget'>;

export function useEditorTargets(editor: ReturnType<typeof createState>['editor'], snapshot: {
  items: GrindingPlanningBoardItem[]; resources: string[]; laneRevisions?: GrindingPlanningBoardLaneRevisions; retry?: boolean
} | null) {
  useLayoutEffect(() => {
    if (!snapshot || snapshot.retry) return;
    const { items, resources, laneRevisions } = snapshot;
    // Only revision checks see the draft. It never enters the send queue.
    editor.current = { targets: items, itemIds: items.map(item => item.itemId), seibans: items.map(item => item.fseiban),
      laneResources: [...resources, ...items.map(planningBoardItemResource)], laneBaseline: laneRevisions,
      label: '', apply: display => display, save: async () => { throw new Error('Unsubmitted editor'); } };
    return () => { editor.current = undefined; };
  }, [editor, snapshot]);
  return () => {
    if (!editor.current) return {};
    const { targets, checked, invalidTarget, laneBaseline } = editor.current;
    return { targets, checked, invalidTarget, laneBaseline };
  };
}

export const watchedWrites = ({ writes, editor }: ReturnType<typeof createState>): WatchedWrite[] =>
  editor.current ? [...writes, editor.current] : writes;

// Follow only revisions linked to the viewed bar by our own save. A lane can change for unrelated reasons.
export function checkTargets(current: ReturnType<typeof createState>, board: RefreshedPlanningBoard, due = false) {
  const writes = watchedWrites(current);
  if (!writes.some(w => w.targets)) return;
  const rows = new Map<string, GrindingPlanningBoardBar>([...board.items, ...board.testBars ?? []].map(row => [row.itemId, row]));
  for (const write of writes) {
    // A test bar's own change, such as its minutes, does not move the lane revision.
    if (!write.targets || !(write === current.editor.current || needsRead(current, write) || write.seibans.some(id => current.awaitingItems.has(id)) || due && (write.targets.some(target => target.kind === 'test') || write.laneResources?.some(cd =>
      guardsLane(write, laneKey(cd)) && write.laneBaseline?.[laneKey(cd)] !== board.laneRevisions?.[laneKey(cd)])))) continue;
    if (write.targets.length !== write.itemIds.length) write.invalidTarget = true;
    const checked = new Map<string, GrindingPlanningBoardBar>();
    for (const target of write.targets) {
      const row = rows.get(target.itemId);
      const viewed = write.checked?.get(target.itemId) ?? target;
      const scope = viewed.kind !== 'test' ? current.awaitingItems.get(viewed.fseiban) : undefined;
      const answer = scope?.answers?.get(viewed.itemId);
      if (!row && target.kind === 'test' && target.deletedAt) { checked.set(target.itemId, target); continue; } // Restore still sends the deleted version.
      const saved = current.confirmed.get(target.itemId);
      let before = saved?.proven.has(viewed.itemRevision) ? saved.item : viewed;
      if (answer && answer.itemRevision !== before.itemRevision) {
        if (answer.previousItemRevision !== before.itemRevision || answer.previousOverrideVersion !== before.version) write.invalidTarget = true;
        else before = answer;
      }
      const set = target.kind !== 'test' && current.pieceSets.get(target.parentItemId ?? target.itemId);
      if (set && set.previousItemRevisions?.[target.itemId] === before.itemRevision)
        before = set.pieces.find(piece => piece.itemId === target.itemId) ?? set.parentItem ?? before;
      // Completing an ordinary row changes its revision without returning it, so compare what the operator saw of a process.
      if (!row || row.version !== before.version || (row.itemRevision !== before.itemRevision &&
        (answer || row.kind === 'test' || before.kind === 'test' || !sameTarget(row, before, !!scope && !scope.answers)))) write.invalidTarget = true;
      else checked.set(row.itemId, row);
    }
    if (write.laneResources?.some(cd => guardsLane(write, laneKey(cd)) && !board.laneRevisions?.[laneKey(cd)])) write.invalidTarget = true;
    write.checked = checked;
    write.laneBaseline = board.laneRevisions;
  }
}

export function cancelWrites<T extends PlanningBoardWrite>(current: { writes: T[] }, matches: (pending: T) => boolean, error: unknown, failed?: T, reported = true) {
  const cancelled: T[] = [];
  current.writes = current.writes.filter((candidate) => {
    if (!matches(candidate)) return true;
    cancelled.push(candidate);
    return false;
  });
  // The failed write reports itself; a bar write waiting behind it is only put back, with its reason but no second notice.
  const putBack = () => new PieceOperationBlockedError(planningBoardWriteErrorMessage(error, '保存できませんでした。時間をおいて再試行してください。'));
  for (const candidate of cancelled.reverse()) candidate.onFailed?.(reported && candidate !== failed && candidate.itemWrite ? putBack() : error);
  return cancelled.length > 0;
}

export type OrderRefusal = 'blocked' | 'busy' | 'seiban' | 'changed' | 'reported' | { limit: number };

export function refuseWrite(write: PlanningBoardWrite, reason: OrderRefusal) {
  write.onRefused?.(reason);
  return false;
}

export type WaitingBar = GrindingPlanningBoardItem & { dueReset?: boolean; missing?: boolean };

export const placedIds = (op: Pick<PlacementOperation, 'payload'>) => op.payload.placements.flatMap(group => group.items.map(i => i.itemId));

export function waitingBars(op: PlacementOperation, rows: GrindingPlanningBoardItem[]): WaitingBar[] {
  const ids = new Set(placedIds(op));
  return rows.filter(row => ids.has(row.itemId));
}

// A scope save rereads the whole seiban. Only a changed due can clear an unentered bar's rank.
export function expectDueReset(waiting: WaitingBar[], due: PlanningBoardWrite, returned?: Map<string, GrindingPlanningBoardItem>) {
  const projected = due.apply({ items: waiting, order: [], uncheckedFseibans: [] }).items;
  waiting.forEach((row, i) => {
    if (!due.seibans.includes(row.fseiban)) return;
    const read = returned?.get(row.itemId);
    waiting[i] = { ...row, missing: !!returned && (!read || read.isCompleted),
      dueReset: !row.entered && projected[i] !== row };
  });
}

function unchanged(before: WaitingBar, row: GrindingPlanningBoardItem) {
  return !before.missing && !row.isCompleted && planningBoardItemResource(row) === planningBoardItemResource(before) &&
    samePlanningBoardReorderBand(row, before) && row.orderPinned === before.orderPinned && (row.alternateRank === before.alternateRank ||
      (before.dueReset && row.alternateRank == null && row.effectiveDueDate !== before.effectiveDueDate));
}

export function currentPlacementRows({ waiting, localRequest: op }: PlanningBoardWrite, rows: GrindingPlanningBoardItem[]) {
  if (!waiting || op?.operationType !== 'placements' || waiting.length !== op.payload.placements.reduce((n, group) => n + group.items.length, 0)) return;
  const current = new Map(rows.map(row => [row.itemId, row]));
  for (const before of waiting) {
    const row = current.get(before.itemId);
    if (!row || !unchanged(before, row)) return;
  }
  return current;
}

// The first drag may itself have advanced to a read revision before it was sent.
export function advanceWaiting(writes: PlanningBoardWrite[], item: GrindingPlanningBoardItem, proven: Set<string>, sent?: GrindingPlanningBoardItem) {
  for (const { waiting } of writes) {
    if (!waiting) continue;
    const index = waiting.findIndex(row => row.itemId === item.itemId);
    const row = waiting[index];
    if (row && (proven.has(row.itemRevision) || (sent && proven.has(sent.itemRevision) && unchanged(row, sent)))) waiting[index] = item;
  }
}

export function dependsOnFailure(pending: PlanningBoardWrite, failed: PlanningBoardWrite) {
  const ids = new Set(failed.itemIds);
  return pending.waiting?.some(row => reaches(ids, failed.itemWrite?.part, row) || (failed.wholeSeiban && failed.seibans.includes(row.fseiban)));
}

/** A drag after a failed move or lane order started where the bar never was, so its undo would return the bar to the wrong place. */
export function continuesMove(pending: PlanningBoardWrite, { localRequest: failed }: PlanningBoardWrite) {
  const moved = failed?.operationType === 'placements' ? placedIds(failed)
    : failed?.operationType === 'resource-order/bulk' ? failed.payload.items.map(i => i.itemId)
    : failed?.operationType === 'overrides' ? failed.payload.items.filter(i => 'resourceCd' in i).map(i => i.itemId) : [];
  return pending.waiting?.some(row => moved.includes(row.itemId));
}

export function cancelDependents<T extends PlanningBoardWrite>(current: { writes: T[] }, next: T, conflict: boolean, error: unknown) {
  const cancelled = [next];
  cancelWrites(current, candidate => {
    if (candidate === next) return true;
    if (!cancelled.some(prior => candidate.waiting ? continuesMove(candidate, prior)
      : overlap(prior, candidate, conflict) || (conflict && sharesLane(prior, candidate)))) return false;
    cancelled.push(candidate);
    return true;
  }, error, next);
}

const ownItem = (write: PlanningBoardWrite['itemWrite'], original: GrindingPlanningBoardItem) => {
  const own = write?.own?.get(original.itemId);
  return own?.proven.has(original.itemRevision) ? own.item : original;
};

/** The revisions a waiting write has seen carry over when this save started from the last one it followed. */
const followed = (write: NonNullable<PlanningBoardWrite['itemWrite']>, item: GrindingPlanningBoardItem, proven: ReadonlySet<string>) => {
  const last = write.own?.get(item.itemId);
  return { item, proven: new Set([...(last && proven.has(last.item.itemRevision) ? last.proven : []), ...proven]) };
};

const testBarState = (bar: GrindingPlanningBoardTestBar) => JSON.stringify([bar.resourceCd, testBarFields(bar)]);

/** After a save, a waiting bar write either follows the revision that save returned or needs a read first. */
export function prepareItemReads(current: ReturnType<typeof createState>, next: QueuedWrite, result: PlanningBoardWriteResult,
  proofs: ReadonlyMap<string, ConfirmedPlanningBoardItem>) {
  const saved = result.testBar;
  const seen = saved && (next.checked?.get(saved.itemId) ?? next.targets?.find(t => t.itemId === saved.itemId));
  const bars = new Map([...result.items ?? [], ...result.testBars ?? []].map((bar): [string, GrindingPlanningBoardBar] => [bar.itemId, bar]));
  // Follow the test bar this save changed, and other bars it only renumbered.
  const follow = (viewed: GrindingPlanningBoardBar) => {
    if (saved && saved.itemId === viewed.itemId && viewed.itemRevision === seen?.itemRevision) return saved;
    const proof = proofs.get(viewed.itemId);
    if (proof?.proven.has(viewed.itemRevision)) return proof.item;
    // The board read after a due save may already include another terminal's changes.
    if (result.dueBoard || result.awaitItemRefresh) return viewed;
    const bar = bars.get(viewed.itemId);
    const same = bar && bar.version > viewed.version && (bar.kind === 'test' ? viewed.kind === 'test' && testBarState(bar) === testBarState(viewed)
      : viewed.kind !== 'test' && sameTarget(bar, viewed, false));
    return same ? bar : viewed;
  };
  for (const pending of watchedWrites(current)) if (pending.targets) {
    pending.targets = pending.targets.map(follow);
    pending.checked?.forEach((bar, id) => pending.checked!.set(id, follow(bar)));
  }
  for (const { itemWrite: write, ...pending } of current.writes) {
    if (!write) continue;
    const depends = current.refreshDependencies.some(needs => needs({ ...pending, itemWrite: write }));
    if (!overlap(next, pending, true)) { if (depends) write.read = true; continue; }
    const { target, own: earlier } = write, before = result.pieceSet?.previousItemRevisions, own = new Map(result.pieceSet ? [] : earlier);
    // The API checks the completed piece only, so another piece is followed from the revision it had before this save.
    if (result.pieceSet) for (const item of result.pieceSet.pieces) {
      const previous = before?.[item.itemId];
      if (previous) own.set(item.itemId, followed(write, item, new Set([previous])));
    } else for (const { itemId, itemRevision } of result.items ?? []) {
      const proof = proofs.get(itemId);
      if (proof?.item.itemRevision === itemRevision) own.set(itemId, followed(write, proof.item, proof.proven));
      else own.delete(itemId);
    }
    write.own = own;
    if (result.pieceSet) { write.read = own.get(target.itemId)?.proven.has(target.itemRevision) ? undefined : true; continue; }
    const answered = result.items?.some(item => item.itemId === target.itemId), saved = answered ? own.get(target.itemId) : undefined;
    // An order save that names only a sibling leaves this bar, and what it waits for, as it was.
    if (!answered && !next.wholeSeiban && !next.itemIds.includes(target.itemId)) { if (depends) write.read = true; continue; }
    write.read = !depends && saved?.proven.has(target.itemRevision) &&
      saved.item.pieceSetVersion === ownItem({ ...write, own: earlier }, target).pieceSetVersion ? undefined : true;
  }
}

export function checkedItem(write: PlanningBoardWrite['itemWrite'], original: GrindingPlanningBoardItem,
  proofs: ReadonlyMap<string, ConfirmedPlanningBoardItem>, stale: () => Error) {
  const viewed = ownItem(write, original), saved = proofs.get(original.itemId);
  const before = saved?.proven.has(viewed.itemRevision) ? saved.item : viewed;
  if (!Array.isArray(write?.read)) return before;
  const row = write.read.find(item => item.itemId === original.itemId);
  if (!row || row.version < before.version || !sameBar(row, before)) throw stale();
  return row;
}

/** `ownDue`: our own due scope save changed this seiban and its board read failed, so the date is expected to differ. */
const sameTarget = (a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem, ownDue: boolean) => sameBar(a, b) && samePlanningBoardReorderBand(a, b) &&
  (ownDue || a.effectiveDueDate === b.effectiveDueDate) && a.orderPinned === b.orderPinned;
const sameBar = (a: GrindingPlanningBoardItem, b: GrindingPlanningBoardItem) => barState(a) === barState(b);
const barState = (row: GrindingPlanningBoardItem) => JSON.stringify([planningBoardItemResource(row), row.isCompleted, row.completionSource,
  row.parentItemId, row.pieceId, row.pieceSetVersion, row.quantity, row.plannedQuantity, row.parentPlannedQuantity, row.opRange?.fromOpNo, row.opRange?.toOpNo,
  row.ops?.map(op => op.opNo), [...row.completedOpNos ?? []].sort((x, y) => x - y), row.mountedResourceCd, row.mountedPalletNo].map(value => value ?? null));

type DueAnswer = NonNullable<PlanningBoardWriteResult['dueItems']>[number];
export type AwaitingItems = { answers?: Map<string, DueAnswer>; due: PlanningBoardWrite; items: GrindingPlanningBoardItem[]; sourceRevision: string; stale: Map<string, Set<string>> };

export function savedDueScope(current: ReturnType<typeof createState>, next: PlanningBoardWrite, result: PlanningBoardWriteResult,
  requestItems: GrindingPlanningBoardItem[], readRevision: string) {
  if (result.awaitItemRefresh || (result.dueBoard && watchedWrites(current).some(w => w.targets))) {
    const answers = result.dueItems && new Map(result.dueItems.map(row => [row.itemId, row]));
    const stale = new Map([...current.confirmed].map(([id, saved]) => [id, new Set([...saved.stale, saved.item.itemRevision])]));
    for (const seiban of next.seibans) current.awaitingItems.set(seiban, { answers, due: next, items: requestItems, sourceRevision: readRevision, stale });
  }
  if (next.wholeSeiban) {
    const returned = result.items && new Map(result.items.map(row => [row.itemId, row]));
    for (const pending of current.writes) if (pending.waiting) expectDueReset(pending.waiting, next, returned);
  }
}

export const createState = (options: { scope: string; sourceRevision: string }) => ({ scope: options.scope, editor: { current: undefined as WatchedWrite | undefined }, writes: [] as QueuedWrite[], confirmed: new Map<string, ConfirmedPlanningBoardItem>(),
  pieceSets: new Map<string, SessakuPiecesMutationResponse>(), placements: [] as SavedPlacement[],
  mountTimings: new Map<string, KeptMountTiming>(), laneRevisions: new Map<string, SavedLaneRevision>(),
  requiredLanes: new Set<string>(), recovery: undefined as { abort: AbortController; done: Promise<boolean>; blocking: boolean; silent?: boolean } | undefined,
  refreshDependencies: [] as Array<(write: PlanningBoardWrite) => boolean>,
  refreshed: undefined as { board: RefreshedPlanningBoard; viewed: BoardView } | undefined,
  saving: false, unreadSaves: new Set<string>(),
  confirmedOrder: null as null | { order: string[]; alternatePartKeys?: string[]; alternateRows?: AlternateRows; uncheckedFseibans: string[]; sourceRevision: string; stale: Set<string> },
  sourceRevision: options.sourceRevision, savedRevision: undefined as string | undefined, staleRevisions: new Set<string>(),
  awaitingItems: new Map<string, AwaitingItems>(),
  blockedAt: null as null | { items: GrindingPlanningBoardItem[]; sourceRevision: string }, running: false, blocked: false });

/** A piece save moves the board version too; follow it only when nothing else moved it in between. */
export const pieceSavedRevision = (saved: { previousSourceRevision?: string; sourceRevision?: string } | undefined, own: string) =>
  saved?.sourceRevision && saved.previousSourceRevision === own ? saved.sourceRevision : undefined;
