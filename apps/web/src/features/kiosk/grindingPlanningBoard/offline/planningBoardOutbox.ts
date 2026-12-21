import { classifyPlanningBoardConflict, PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS } from '@raspi-system/shared-types';
import { openDB } from 'idb';

import { samePlanningBoardReorderBand } from '../planningBoardReorderBand';
import { resolveGrindingPlanningBoardResource, sortGrindingPlanningBoardItems, sortMixedPlanningBoardLane } from '../sortGrindingPlanningBoardItems';

import type {
  GrindingPlanningBoardResponse as Board, GrindingPlanningBoardOverridesResponse as Result,
  PlanningBoardOperation as Operation, PlanningBoardOperationScope as Scope, PlanningBoardOperationRequest as Request,
  PlanningBoardConflictDetails
} from '@raspi-system/shared-types';
import type { DBSchema } from 'idb';

export class PlanningBoardOutboxPreconditionError extends Error {}
export class PlanningBoardOutboxInvalidResponseError extends Error {}
type BaseQuery = { view: string; completionFilter: string; dueSource: string };
export type Confirmed = Scope & { board: Board } & Partial<Pick<BaseQuery, 'completionFilter' | 'dueSource'>>;
export const scopeKey = (s: Scope) => JSON.stringify([s.devicePartition, s.siteKey, s.plant, s.scheduleSource, s.category]);
const sameScope = (a: Scope, b: Scope) => scopeKey(a) === scopeKey(b);

export function project(confirmed: Confirmed, operations: readonly Operation[]): Board {
  const seen = new Set<string>();
  let board = confirmed.board;
  for (const op of operations.filter(o => sameScope(o, confirmed)).sort((a, b) => a.sequence - b.sequence)) {
    if (seen.has(op.operationId)) continue;
    seen.add(op.operationId);
    if (op.operationType === 'pins') {
      const { pinned } = op.payload;
      const ids = new Set(op.payload.items.map(i => i.itemId));
      board = { ...board, items: board.items.map(i => ids.has(i.itemId) ? { ...i, orderPinned: pinned } : i) };
    } else if (op.operationType === 'rank') {
      const { itemId, alternateRank } = op.payload;
      board = { ...board, items: board.items.map(i => i.itemId === itemId ? { ...i, alternateRank } : i) };
    } else {
      let ids: string[];
      if (op.operationType === 'resource-order/bulk') {
        ids = op.payload.items.map(i => i.itemId);
        const pins = new Map(op.payload.items.map(({ itemId, orderPinned }: { itemId: string; orderPinned?: boolean }) => [itemId, orderPinned]));
        board = { ...board, items: board.items.map(item => pins.get(item.itemId) === undefined
          ? item : { ...item, orderPinned: pins.get(item.itemId) }) };
      } else {
        const { itemId, targetItemId, placement } = op.payload;
        const source = board.items.find(i => i.itemId === itemId);
        if (!source || source.isCompleted || source.standardHoursMissing) continue;
        const resource = resolveGrindingPlanningBoardResource(source, 'alternate');
        const lane = board.items.filter(i => !i.isCompleted && !i.standardHoursMissing &&
          resolveGrindingPlanningBoardResource(i, 'alternate') === resource && samePlanningBoardReorderBand(i, source));
        const tests = board.testBars?.filter(t => !t.isCompleted && !t.deletedAt && t.resourceCd === resource);
        const ordered = !source.specialDue && tests?.length
          ? sortMixedPlanningBoardLane([...lane, ...tests])
          : sortGrindingPlanningBoardItems(lane, board.registeredFseibans, 'resource', 'alternate', board);
        ids = ordered.map(i => i.itemId).filter(id => id !== itemId);
        if (!ids.includes(targetItemId)) continue;
        ids.splice(ids.indexOf(targetItemId) + Number(placement === 'after'), 0, itemId);
      }
      const ranks = new Map(ids.map((id, i) => [id, i + 1]));
      const rank = <T extends { itemId: string }>(i: T) => ranks.has(i.itemId) ? { ...i, alternateRank: ranks.get(i.itemId)! } : i;
      board = { ...board, items: board.items.map(rank), testBars: board.testBars?.map(rank) };
    }
  }
  return board;
}

function versions({ payload: p }: Request) {
  const items = 'items' in p ? p.items : [
    { itemId: p.itemId, itemRevision: p.itemRevision, overrideVersion: p.overrideVersion },
    ...('targetItemId' in p ? [{ itemId: p.targetItemId, itemRevision: p.targetItemRevision, overrideVersion: p.targetOverrideVersion }] : [])
  ];
  return { sourceRevision: p.sourceRevision, items, laneRevisions: 'laneRevisions' in p ? p.laneRevisions : undefined };
}

function overlaps(a: Operation, b: Operation) {
  return a.siteKey === b.siteKey && (a.targetIds.some(id => b.targetIds.includes(id)) ||
    (a.plant === b.plant && Object.keys(a.expected.laneRevisions ?? {}).some(key => b.expected.laneRevisions?.[key])));
}

type BoardBar = Board['items'][number] | NonNullable<Board['testBars']>[number];

function sameItemExceptRank(before: BoardBar, after: BoardBar) {
  if (before.kind !== after.kind || before.alternateRank === after.alternateRank || after.version !== (before.version ?? 0) + 1) return false;
  const ignored = new Set(['alternateRank', 'itemRevision', 'version']);
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  const lhs = before as unknown as Record<string, unknown>;
  const rhs = after as unknown as Record<string, unknown>;
  for (const key of keys) {
    if (ignored.has(key)) continue;
    if (JSON.stringify(lhs[key]) !== JSON.stringify(rhs[key])) return false;
  }
  return true;
}

function advance(next: Operation, prior: Operation, result: Result, base: Board) {
  if (next.state !== 'pending' || next.devicePartition !== prior.devicePartition || next.siteKey !== prior.siteKey) return;
  if (!overlaps(next, prior) && !result.items.some(row => next.targetIds.includes(row.itemId))) return;
  next.dependencyIds = next.dependencyIds.filter(id => id !== prior.operationId);
  const p = next.payload;
  const sameLaneScope = next.plant === prior.plant && next.category === prior.category;
  const sharedLane = sameLaneScope && prior.operationType === 'resource-order' && 'laneRevisions' in p && Boolean(p.laneRevisions) &&
    Object.entries(p.laneRevisions!).some(([key, value]) => value === prior.expected.laneRevisions?.[key]);
  if (p.sourceRevision === prior.expected.sourceRevision) p.sourceRevision = result.sourceRevision;
  if (sameLaneScope && 'laneRevisions' in p && p.laneRevisions) {
    for (const [key, value] of Object.entries(p.laneRevisions)) {
      if (value === prior.expected.laneRevisions?.[key] && result.laneRevisions?.[key]) p.laneRevisions[key] = result.laneRevisions[key];
    }
  }
  const rows: BoardBar[] = [...result.items, ...(result.testBars ?? [])];
  for (const ref of next.expected.items) {
    const row = rows.find(i => i.itemId === ref.itemId);
    if (!row) continue;
    const expected = prior.expected.items.find(i => i.itemId === ref.itemId);
    const provedByExpected = Boolean(expected && expected.itemRevision === ref.itemRevision && expected.overrideVersion === ref.overrideVersion);
    const before = !provedByExpected && sharedLane
      ? (base.items.find(i => i.itemId === ref.itemId) ?? base.testBars?.find(i => i.itemId === ref.itemId))
      : undefined;
    const provedByLaneRankStep = Boolean(before && before.itemRevision === ref.itemRevision && before.version === ref.overrideVersion &&
      sameItemExceptRank(before, row));
    if (!provedByExpected && !provedByLaneRankStep) continue;
    if ('targetItemId' in p && p.targetItemId === ref.itemId) {
      p.targetItemRevision = row.itemRevision;
      p.targetOverrideVersion = row.version;
    } else {
      const item = 'items' in p ? p.items.find(i => i.itemId === ref.itemId) : p;
      if (item) { item.itemRevision = row.itemRevision; item.overrideVersion = row.version; }
    }
  }
  next.expected = versions(next);
  next.updatedAt = Date.now();
}

export type OutboxData = { sequence: number; operations: Operation[]; bases: Record<string, Board>; baseQueries?: Record<string, BaseQuery> };
interface OutboxDB extends DBSchema {
  devices: { key: string; value: OutboxData };
}
const empty = (): OutboxData => ({ sequence: 0, operations: [], bases: {} });
const locks = new Map<string, Promise<void>>();
async function exclusive(name: string, run: () => Promise<void>) {
  if (globalThis.navigator?.locks) return navigator.locks.request(name, run);
  const task = (locks.get(name) ?? Promise.resolve()).catch(() => undefined).then(run);
  locks.set(name, task);
  try { await task; } finally { if (locks.get(name) === task) locks.delete(name); }
}

export function createPlanningBoardOutbox(devicePartition: string, options: {
  canSend(op: Operation): Promise<boolean>;
  current(op: Operation): boolean;
  send(op: Operation, base: Board): Promise<Result>;
  changed(data: OutboxData): void;
}) {
  const db = openDB<OutboxDB>('kiosk-planning-board-outbox', 1, {
    upgrade(database) { database.createObjectStore('devices'); }
  });
  // One record per device keeps sequence allocation, accepted operations and
  // recovery boards in a single serializable IndexedDB transaction.
  async function read() { return (await (await db).get('devices', devicePartition)) ?? empty(); }
  async function commit(update: (data: OutboxData) => void) {
    const tx = (await db).transaction('devices', 'readwrite');
    try {
      const data = (await tx.store.get(devicePartition)) ?? empty();
      update(data);
      await tx.store.put(data, devicePartition);
      await tx.done;
      options.changed(data);
    } catch (error) {
      try { tx.abort(); } catch { /* already aborted */ }
      await tx.done.catch(() => undefined);
      throw error;
    }
  }
  async function enqueue(input: Confirmed & Request & { targetIds: string[] }): Promise<void> {
    const { board, completionFilter, dueSource, ...request } = structuredClone(input);
    const key = scopeKey(request);
    const now = Date.now();
    const expected = versions(request);
    if (request.devicePartition !== devicePartition || board.siteKey !== request.siteKey || board.nextCursor != null ||
        (request.operationType !== 'pins' && !Object.keys(expected.laneRevisions ?? {}).length)) throw new PlanningBoardOutboxPreconditionError('確定版を取得してください');
    await commit(data => {
      const op: Operation = { ...request, schemaVersion: 1, sequence: ++data.sequence, operationId: crypto.randomUUID(),
        expected, dependencyIds: [], state: 'pending', createdAt: now, updatedAt: now, attempts: 0 };
      op.dependencyIds = data.operations.filter(o => overlaps(o, op)).map(o => o.operationId);
      if (!data.operations.some(o => sameScope(o, op))) {
        data.bases[key] = board;
        if (completionFilter != null && dueSource != null) {
          data.baseQueries ??= {};
          data.baseQueries[key] = { view: board.view, completionFilter, dueSource };
        } else delete data.baseQueries?.[key];
      }
      data.operations.push(op);
    });
  }
  async function replay(): Promise<void> {
    await exclusive('planning-board:' + devicePartition, async () => {
      const initial = await read();
      options.changed(initial);
      for (const { operationId, state } of initial.operations) {
        if (state === 'failed' || state === 'conflict') continue;
        const data = await read();
        const op = data.operations.find(o => o.operationId === operationId);
        if (!op || op.schemaVersion !== 1 || op.devicePartition !== devicePartition ||
            (op.state !== 'pending' && op.state !== 'sending') || (op.retryAt ?? 0) > Date.now() ||
            data.operations.some(o => o.sequence < op.sequence && (op.dependencyIds.includes(o.operationId) || overlaps(o, op)))) continue;
        const key = scopeKey(op);
        if (op.firstSentAt && Date.now() - op.firstSentAt >= PLANNING_BOARD_OPERATION_LEDGER_RETENTION_MS) {
          await commit(d => Object.assign(d.operations.find(o => o.operationId === operationId)!, {
            state: 'failed', error: '再送期限超過', updatedAt: Date.now()
          }));
          continue;
        }
        if (!data.bases[key] || !await options.canSend(op)) continue;
        if (!options.current(op)) return;
        await commit(d => {
          const current = d.operations.find(o => o.operationId === operationId)!;
          current.state = 'sending';
          current.firstSentAt ??= Date.now();
          current.updatedAt = Date.now();
          current.attempts++;
        });
        if (!options.current(op)) return;
        let result: Result;
        try {
          result = await options.send(op, data.bases[key]);
          if (typeof result?.sourceRevision !== 'string' || !Array.isArray(result.items)) throw new PlanningBoardOutboxInvalidResponseError('未確認の応答');
        } catch (error) {
          const response = (error as { response?: { status: number; data?: {
            errorCode?: string; details?: { conflict?: PlanningBoardConflictDetails }
          } } })?.response;
          await commit(d => {
            const current = d.operations.find(o => o.operationId === operationId)!;
            current.updatedAt = Date.now();
            if (error instanceof PlanningBoardOutboxInvalidResponseError) {
              current.error = error.message;
              current.state = 'failed';
              return;
            }
            current.error = response?.data?.errorCode ?? String(response?.status ?? 'network');
            if (response && response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) {
              current.conflict = response.data?.details?.conflict ?? { kind: classifyPlanningBoardConflict(response.data?.errorCode), origin: 'unknown' };
              current.state = response.status === 409 && current.conflict.kind === 'version_conflict' ? 'conflict' : 'failed';
            } else {
              current.retryAt = Date.now() + Math.min(300_000, 1000 * 2 ** (current.attempts - 1));
            }
          });
          if (!(error instanceof PlanningBoardOutboxInvalidResponseError) && (!response || response.status >= 500)) return;
          continue;
        }
        await commit(d => {
          const base = d.bases[key];
          const rows = new Map(result.items.map(item => [item.itemId, item]));
          const provedItems = new Map(op.expected.items.map(item => [item.itemId, item]));
          const updateBoard = (target: Board, full: boolean): Board => {
            const allowedResources = target.resources
              ? new Set([...target.resources, ...(target.testBars ?? []).map(b => b.resourceCd)]) : undefined;
            const nextLanes = target.laneRevisions && result.laneRevisions
              ? Object.fromEntries(Object.entries(target.laneRevisions).map(([lane, rev]) => [
                lane, full || rev === op.expected.laneRevisions?.[lane] ? (result.laneRevisions![lane] ?? rev) : rev
              ]))
              : target.laneRevisions;
            return {
              ...target,
              sourceRevision: full || target.sourceRevision === op.expected.sourceRevision ? result.sourceRevision : target.sourceRevision,
              items: target.items.map(i => {
                const updated = rows.get(i.itemId);
                if (!updated) return i;
                if (full) return updated;
                const proved = provedItems.get(i.itemId);
                return proved && proved.itemRevision === i.itemRevision && proved.overrideVersion === i.version ? updated : i;
              }),
              laneRevisions: full ? { ...target.laneRevisions, ...result.laneRevisions } : nextLanes,
              testBars: full
                ? (result.testBars && allowedResources
                  ? result.testBars.filter(b => allowedResources.has(b.resourceCd)) : result.testBars ?? target.testBars)
                : target.testBars
            };
          };
          for (const [otherKey, otherBoard] of Object.entries(d.bases)) {
            if (otherKey === key) d.bases[otherKey] = updateBoard(otherBoard, true);
            else if (otherBoard.siteKey === op.siteKey) d.bases[otherKey] = updateBoard(otherBoard, false);
          }
          d.operations = d.operations.filter(o => o.operationId !== operationId);
          for (const next of d.operations) if (next.sequence > op.sequence) advance(next, op, result, base);
        });
      }
    });
  }
  return { enqueue, read, replay, close: async () => (await db).close() };
}
