import {
  CONTIGUOUS_RANKS, GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT, alternatePartSeiban, alternateRowGroups, boardTarget, grindingPlanningBoardLaneKey,
  laneHasEnteredPiece, movedBoardIds, planningBoardRankBand, resourceOrderRanks, testBarFields
} from '@raspi-system/shared-types';

import { postClientLogs } from '../../../../api/domains/clients';
import {
  getKioskGrindingPlanningBoardDueDetail, getKioskGrindingPlanningBoardPairs,
  getKioskGrindingPlanningBoardResourceMinutes, getKioskGrindingPlanningBoardSnapshot
} from '../../../../api/domains/production-schedule/grinding-planning-board';
import { api } from '../../../../api/http';
import { applyOptimisticOverride } from '../planningBoardPageModel';
import { reanchor } from '../planningBoardPlacements';
import { planningBoardLaneBars, resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { isSettings } from './planningBoardOutboxSettings';
import { project, sameScope } from './planningBoardProjection';
import { checkChanges, neighbour, reinsert } from './planningBoardSeibanEdits';
import { readSettings, regroupable, resolveSettings, settingsTargets } from './planningBoardSettingsResolution';

import type { RestoreDisplay } from '../planningBoardPageModel';
import type { OutboxData } from './planningBoardOutbox';
import type { LatestSettings, SavedSettings } from './planningBoardSettingsResolution';
import type { BoardField, BoardTargetTimes, GrindingPlanningBoardBar as Bar, GrindingPlanningBoardResponse as Board,
  PlanningBoardOperation as Operation, GrindingPlanningBoardItemReference as Ref } from '@raspi-system/shared-types';

type BoardPayload = Exclude<Operation, { operationType: 'resource-capacity' | 'resource-minutes/source' | 'same-model-resource-groups' }>['payload'];
export const MAX_REBUILDS = 10;
const page = crypto.randomUUID();
let offset: number | undefined;
const CLOCK_TOLERANCE_MS = 60_000;
/** Server time minus the device clock, kept only while the two roughly agree. */
let clockOffset: number | undefined;
export const stamp = () => ({ page, tick: performance.now() });
export function operationTime(mark?: Operation['stamp']) {
  if (mark?.page === page && offset != null) return Math.round(offset + mark.tick);
}
/**
 * When the operator made this edit. The elapsed-time clock ends with its page, so an edit from an earlier page
 * falls back to the device clock. A clock that disagrees with the server leaves the time unknown.
 */
export function editTime({ stamp: mark, createdAt }: Pick<Operation, 'stamp' | 'createdAt'>) {
  if (!mark || mark.page === page) return operationTime(mark);
  if (clockOffset != null && createdAt <= Date.now()) return Math.round(createdAt + clockOffset);
}

export async function readTimes(site: string, keys: string[]) {
  const start = performance.now(), startedAt = Date.now();
  const { data } = await api.post<BoardTargetTimes>('/kiosk/production-schedule/grinding-planning-board/target-times', { keys });
  if (data.siteKey !== site || !Number.isFinite(data.serverTime) || !data.times) throw new Error('Invalid target times');
  offset = data.serverTime - (start + performance.now()) / 2;
  const ahead = data.serverTime - (startedAt + Date.now()) / 2;
  clockOffset = Math.abs(ahead) <= CLOCK_TOLERANCE_MS ? ahead : undefined;
  return data;
}

export type Decision = Pick<Operation, 'operationId' | 'operationType' | 'operatedAt' | 'targetIds' | 'createdAt'> & {
  originalOperationId: string; comparisons: NonNullable<Operation['comparisons']>;
  reason: string; action: 'reapply' | 'cancel' | 'unconfirmed';
};
/** Why the queue gave an edit up: lost to another change, or refused by the server with this error.
 * 'partial' means part of it lost and the rest is sent again. */
export type Refusal = 'conflict' | 'partial' | { error: unknown };

/** The server turned the operation down, so it is given up instead of sent again. */
export function refusedByServer(op: Operation) {
  return op.state === 'failed' && !regroupable(op) && !['401','403','404','408','429','再送期限超過','未確認の応答'].includes(op.error ?? '');
}
export function reportDecision(context: Decision) {
  void postClientLogs({ clientId: 'kiosk-web', logs: [{ level: 'INFO', message: 'planning_board_resolution', context }] }).catch(() => undefined);
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const rows = (board: Board) => new Map([...board.items, ...board.testBars ?? []].map(row => [row.itemId, row]));
/** Where a checked part row sits: its host and the row above it. */
function rowPosition(board: Pick<Board, 'registeredFseibans' | 'alternatePartKeys' | 'alternateRows'>, key: string) {
  const rows = board.alternateRows ?? {};
  const parts = [...new Set([...board.alternatePartKeys ?? [], ...Object.values(rows).flat()])];
  const seibans = [...new Set([...Object.keys(rows), ...parts.map(alternatePartSeiban)])];
  const own = new Map(seibans.map(seiban => [seiban, parts.filter(id => alternatePartSeiban(id) === seiban)]));
  const group = alternateRowGroups(seibans, rows, own).find(({ keys }) => keys.includes(key));
  return [group?.seiban ?? alternatePartSeiban(key), group?.keys[group.keys.indexOf(key) - 1] ?? null];
}
const resource = (i: Bar) => resolveGrindingPlanningBoardResource(i, 'alternate') ?? '未設定';
const ref = (i: Bar): Ref => ({ itemId: i.itemId, itemRevision: i.itemRevision, overrideVersion: i.version });
const lane = (board: Board, cd: string) =>
  planningBoardLaneBars(cd, board.items, board.testBars, board.registeredFseibans, board).map(i => i.itemId);

export function anchorConflict(op: Operation) {
  op.state = 'conflict';
  op.error = 'STALE_PLANNING_BOARD_ANCHOR';
  op.conflict = { kind: 'version_conflict', origin: 'unknown' };
}

export function removeTestAnchors(data: OutboxData, removed: Operation, id: string, after: Board, deletedFrom?: Board) {
  if (deletedFrom && !Object.values(data.testBarIds ?? {}).some(m => m.serverItemId === id)) return;
  for (const next of data.operations) {
    if (next.sequence <= removed.sequence || !sameScope(next, removed)) continue;
    if (deletedFrom && next.operationType === 'test-bar/restore' && 'test:' + next.payload.id === id) break;
    if (next.operationType === 'placements' && next.firstSentAt == null) {
      const before = deletedFrom ?? data.originals![next.sequence]!;
      if (!reanchor(next.payload, (cd, latest) => lane(latest ? after : before, cd), { id, restoreRuns: next.restoreRuns })) anchorConflict(next);
    }
    if (!deletedFrom) after = project({ ...removed, board: after }, [next]);
  }
}

const pieceTarget = (p: { itemId?: string; pieceId?: string }) => p.itemId ?? 'piece:' + p.pieceId;

function targets(op: Operation, latest: LatestSettings) {
  if (isSettings(op)) return settingsTargets(op, latest);
  const p = op.payload as BoardPayload;
  if ('expectedMemberships' in p) return p.expectedMemberships.map(e => boardTarget('pair', e.partCode));
  if ('scopeRevision' in p) return [];
  if ('expectedVersion' in p) return ['name','minutes','mount','completion','deleted']
    .map(field => boardTarget('test-bar', 'test:' + p.id, field)).concat(boardTarget('order', 'test:' + p.id));
  if ('parentItemId' in p && 'intent' in p) return [boardTarget('completion', pieceTarget(p))];
  if ('fhincd' in p) return [...'parentItemId' in p ? [boardTarget('piece', p.parentItemId)] : [],
    ...'expectedOpIds' in p ? [boardTarget('minutes', p.fhincd, p.resourceCd)] : []];
  if ('fseibans' in p) return [...new Set([...p.fseibans, ...p.expectedSeibanOrder ?? []])].map(id => boardTarget('order', id, p.process));
  if ('uncheckedFseibans' in p) return [...new Set([...p.uncheckedFseibans, ...p.expectedUncheckedFseibans ?? [], ...Object.values((op.operationType === 'seiban-checks' && op.checkChanges) || {}).flat()])].map(id => boardTarget('checks', id, p.process))
    .concat((p.alternateChange?.keys ?? p.alternateOrder?.keys ?? (p.alternateMove ? [p.alternateMove.key] : [])).map(id => boardTarget('alternate', id, p.process)));
  const fields: BoardField[] = op.operationType === 'overrides' ? ['resourceCd','mountedResourceCd','entered','due','specialDue','order']
    : ['pin','order','resourceCd','arrival','first-process-arrival','completion','mount-timing'];
  return ('itemId' in p ? [p] : op.expected.items).flatMap(row => fields.map(field => boardTarget(field, row.itemId)));
}

export async function readRecoveryBoard(op: Operation, base: Board, query: NonNullable<OutboxData['baseQueries']>[string] | undefined) {
  const board: Board = await getKioskGrindingPlanningBoardSnapshot({
    category: op.category, scheduleSource: op.scheduleSource, view: base.view, includePieces: base.pieceCapabilities?.includePieces,
    plant: op.plant as import('../../../../api/domains/production-schedule/grinding-planning-board').PlanningBoardPlant, completionFilter: query?.completionFilter as 'all' | 'incomplete',
    dueSource: query?.dueSource as 'excel' | 'scaw'
  });
  if (board.siteKey !== op.siteKey || board.category !== op.category || board.view !== base.view || !board.sourceRevision ||
      !Array.isArray(board.items) || !Array.isArray(board.registeredFseibans)) throw new Error('Invalid recovery board');
  return board;
}

export async function resolveBoardOperation(op: Operation & RestoreDisplay, base: Board, query: NonNullable<OutboxData['baseQueries']>[string] | undefined, saved: SavedSettings) {
  const board = await readRecoveryBoard(op, base, query);
  const p = op.payload as BoardPayload;
  const latest = await readSettings(op);
  const keys = targets(op, latest), times: Record<string, number> = {}, own = new Set<string>();
  const due = 'scopeRevision' in p ? await getKioskGrindingPlanningBoardDueDetail(p.fseiban, p.dueSource) : undefined;
  const dates = new Map<string, string | null>([['seiban', due?.alternate?.dueDate ?? null]]);
  for (const d of due?.alternate?.processingTypeDueDates ?? []) dates.set('processing:' + d.processingType, d.dueDate);
  const dueTargets = new Map<string, boolean>();
  if ('scopeRevision' in p && due) {
    const ids = new Set(op.targetIds);
    const affected = (i: Board['items'][number]) => i.fseiban === p.fseiban && (ids.has(i.sourceRowId) || ids.has(i.itemId));
    // A piece split since the edit is compared with the row it came from. An item that left the board has nothing to overwrite.
    const prior = new Map(base.items.filter(affected).flatMap(i => [[i.sourceRowId, i.effectiveDueDate], [i.itemId, i.effectiveDueDate]] as const));
    for (const i of board.items.filter(affected)) {
      const id = prior.has(i.itemId) ? i.itemId : i.sourceRowId;
      dueTargets.set(boardTarget('due', i.itemId), prior.has(id) && prior.get(id) === i.effectiveDueDate);
    }
    const scope = p.scope.kind === 'processing' ? 'processing:' + p.scope.processingType.trim() : 'seiban';
    const scopes = scope === 'seiban' && !p.dueDate ? new Set([...dates.keys(), ...Object.keys(p.scopeDates ?? {})]) : [scope];
    const matches = due.scopeRevision === p.scopeRevision || dueTargets.size > 0;
    for (const key of scopes) dueTargets.set(boardTarget('due-scope', key, p.fseiban),
      p.scopeDates ? (p.scopeDates[key] ?? null) === (dates.get(key) ?? null) : matches);
    keys.push(...dueTargets.keys());
  }
  for (let i = 0; i < Math.max(keys.length, 1); i += 500) {
    const page = await readTimes(op.siteKey, keys.slice(i, i + 500));
    Object.assign(times, page.times);
    page.own?.forEach(key => own.add(key));
  }
  op.operatedAt ??= editTime(op);
  const old = rows(base), now = rows(board);
  const result: LatestSettings & { board: Board; retry: boolean; partial: boolean; conflicted: boolean; reason: string; pairs?: NonNullable<OutboxData['pairs']>[string] } = { ...latest, board, retry: false, partial: false, conflicted: false, reason: op.error ?? 'version' };
  const comparisons: NonNullable<Operation['comparisons']> = [];
  op.comparisons = comparisons;
  let lost = false, already = false;
  // Adding by due date: a seiban another terminal already registered is as wanted, so only the others can lose.
  let lostAddition: boolean | undefined;
  const compare = (key: string, matches: boolean, needed = true) => {
    const serverTime = times[key] ?? null, operatedAt = op.operatedAt ?? null;
    // Edits leave this device in the order they were made, so its own change is always the earlier one.
    const accepted = needed && (serverTime == null ? matches : own.has(key) || (Number.isFinite(serverTime) && operatedAt != null && operatedAt > serverTime));
    if (!needed) already = true;
    else if (!accepted) lost = true;
    if (comparisons.length < 50) comparisons.push({ key, accepted, operatedAt, serverTime });
    return accepted;
  };
  const keep = (key: string, before: unknown, current: unknown, wanted: unknown) =>
    compare(key, equal(before, current), !equal(current, wanted));
  const canMoveUnless = (id: string, displaced: ReadonlySet<string>, key = boardTarget('order', id)) =>
    compare(key, times[key] == null && !displaced.has(id));
  const canMove = (id: string, before: string[], current: string[], key?: string) =>
    canMoveUnless(id, new Set(movedBoardIds(before, current)), key);
  const expired = op.error === '再送期限超過';
  const invalid = op.error === '未確認の応答';
  const stopped = invalid || refusedByServer(op);
  if ('expectedMemberships' in p) result.pairs = (await getKioskGrindingPlanningBoardPairs()).pairs;
  if ('expectedOpIds' in p) result.minutes = await getKioskGrindingPlanningBoardResourceMinutes();
  if ('expectedMemberships' in p && !Array.isArray(result.pairs)) throw new Error('Invalid pairs');
  if ('expectedOpIds' in p && (!Array.isArray(result.minutes?.values) || result.minutes?.siteKey !== op.siteKey)) throw new Error('Invalid minutes site');
  if (stopped || (op.rebuildCount ?? 0) >= MAX_REBUILDS) {
    for (const key of keys.slice(0, 50)) compare(key, false, false);
    if (stopped) return result;
    return { ...result, conflicted: true, reason: 'rebuild limit' };
  }
  // Read only when the edit is given up.
  result.conflicted = true;
  result.reason = 'unchanged or unavailable';
  if ('sourceRevision' in p) p.sourceRevision = board.sourceRevision;
  if ('laneRevisions' in p) {
    const keys = new Set(Object.keys(p.laneRevisions ?? {}));
    for (const item of op.expected.items) {
      const row = now.get(item.itemId);
      if (row) keys.add(grindingPlanningBoardLaneKey(resource(row)));
    }
    p.laneRevisions = Object.fromEntries([...keys].flatMap(k => board.laneRevisions?.[k] ? [[k, board.laneRevisions[k]]] : []));
    if (!Object.keys(p.laneRevisions).length) return result;
  }
  if ('scopeRevision' in p) {
    if (!due?.sourceGenerationToken || !due.scopeRevision) throw new Error('Invalid due detail');
    result.retry = [...dueTargets].map(([key, matches]) => compare(key, matches)).every(Boolean);
    result.reason = result.retry ? 'due targets accepted' : 'due conflict';
    p.scopeRevision = due.scopeRevision;
    p.sourceGenerationToken = due.sourceGenerationToken;
    p.scopeDates = Object.fromEntries(dates);
    return result;
  }
  // An unsent edit loses its anchor only to this terminal's own edits.
  const ownAnchorLost = op.firstSentAt == null && op.error === 'STALE_PLANNING_BOARD_ANCHOR';
  // One item already as wanted does not speak for another that was dropped.
  const left = (id: string) => !now.has(id) || (now.get(id)!.isCompleted && !old.get(id)?.isCompleted);
  let dropped = 'placements' in p || ('items' in p && op.expected.items.some(({ itemId }) => left(itemId)));
  // Only what the operator changed: a lane order or a move also carries every untouched row of its lane.
  const movedIds = op.movedIds ?? ('movedIds' in p ? p.movedIds : undefined);
  const edited = 'move' in p ? [p.move.itemId] : movedIds?.length ? movedIds : 'placements' in p || ('items' in p && !('resourceCd' in p)) ? op.targetIds : [];
  const editedLeft = edited.some(id => old.has(id) && left(id));
  const decide = (): boolean => {
    if (isSettings(op)) return resolveSettings(op, saved, latest, times, comparisons, compare);
    if ('process' in p) {
      const registered = board.registeredFseibans, alternate = board.alternatePartKeys ?? [];
      const before = p.expectedSeibanOrder ?? base.registeredFseibans;
      const changes = op.operationType === 'seiban-checks' ? checkChanges(op, base.uncheckedFseibans) : undefined;
      p.expectedSeibanOrder = registered;
      p.expectedUncheckedFseibans = board.uncheckedFseibans;
      if ('fseibans' in p) {
        const refused: string[] = [];
        const registeredSet = new Set(registered), beforeSet = new Set(before), wanted = new Set(p.fseibans);
        const allowed = (id: string) => canMove(id, before, registered, boardTarget('order', id, p.process)) || !refused.push(id);
        // Several moved seibans keep a hidden one in its slot, so one whose number did not change was still moved.
        const moves = p.movedIds && p.movedIds.length > 1 ? p.movedIds : movedBoardIds(before, p.fseibans, p.movedIds);
        const moved = moves.filter(id => allowed(id) && (registeredSet.has(id) || !beforeSet.has(id)));
        if (p.movedIds) p.movedIds = moved;
        if (p.addByDueDate) lostAddition = refused.some(id => !registeredSet.has(id));
        if (p.addByDueDate && moves.every(id => registeredSet.has(id))) { already = true; lost = false; }
        if (p.addByDueDate) p.fseibans = moved.filter(id => !registeredSet.has(id));
        else p.fseibans = reinsert(registered.filter(id => !beforeSet.has(id) || wanted.has(id) || !allowed(id)), p.fseibans, moved, p.movedIds?.length ? before : undefined);
        return p.addByDueDate ? !!p.fseibans.length : !equal(p.fseibans, registered);
      }
      const prior = p.expectedAlternatePartKeys ?? base.alternatePartKeys ?? [];
      p.expectedAlternatePartKeys = alternate;
      if (p.alternateOrder) {
        const alternateSet = new Set(alternate);
        const wanted = p.alternateOrder.keys.filter(k => alternateSet.has(k));
        const moved = movedBoardIds(prior, wanted, p.alternateOrder.movedIds).filter(k => canMove(k, prior, alternate, boardTarget('alternate', k, p.process)));
        p.alternateOrder = { keys: reinsert(alternate, wanted, moved, p.alternateOrder.movedIds?.length ? prior : undefined), expectedKeys: alternate, movedIds: moved.length ? moved : undefined };
        return !equal(p.alternateOrder.keys, alternate);
      }
      if (p.alternateMove) {
        const { key, host, keys } = p.alternateMove;
        if (!alternate.includes(key) || !registered.includes(host) || !registered.includes(alternatePartSeiban(key))) return false;
        const current = rowPosition(board, key);
        // Unchecked rows above an unsaved part are not known here, so its place is always sent.
        const saved = Object.values(board.alternateRows ?? {}).some(list => list.includes(key));
        return compare(boardTarget('alternate', key, p.process), equal(rowPosition(base, key), current),
          !saved || !equal(current, [host, keys[keys.indexOf(key) - 1] ?? null]));
      }
      if (p.alternateChange) {
        const change = p.alternateChange;
        const priorSet = new Set(prior), alternateSet = new Set(alternate);
        change.keys = change.keys.filter(k => keep(boardTarget('alternate', k, p.process), priorSet.has(k), alternateSet.has(k), change.checked));
        return !!change.keys.length;
      }
      const next = new Set(board.uncheckedFseibans);
      const unchecked = new Set(changes!.unchecked), checked = new Set(changes!.checked);
      for (const id of registered) {
        const wanted = unchecked.has(id);
        if ((!wanted && !checked.has(id)) || !keep(boardTarget('checks', id, p.process), !wanted, next.has(id), wanted)) continue;
        if (wanted) next.add(id); else next.delete(id);
      }
      p.uncheckedFseibans = [...next];
      return !equal(p.uncheckedFseibans, board.uncheckedFseibans);
    }
    if ('expectedMemberships' in p || 'fhincd' in p || 'tempId' in p || 'expectedVersion' in p) {
      if ('tempId' in p) {
        if (p.afterItem) p.afterItem = now.has(p.afterItem.itemId) ? ref(now.get(p.afterItem.itemId)!) : undefined;
        return !expired;
      }
      if ('expectedVersion' in p) {
        const row = now.get('test:' + p.id);
        const key = (field: string) => boardTarget('test-bar', 'test:' + p.id, field);
        if (!row) return op.operationType === 'test-bar/restore' && op.error !== 'STALE_TEST_BAR' && compare(key('deleted'), true);
        if (row.kind !== 'test' || op.operationType === 'test-bar/restore') return false;
        const original = old.get(row.itemId);
        const before = original?.kind === 'test' ? testBarFields(original) : undefined;
        const current = testBarFields(row);
        if (op.operationType === 'test-bar/delete') {
          const latest = keys.filter(k => times[k] != null).sort((a,b) => times[b] - times[a])[0];
          if (!compare(latest ?? key('deleted'), equal(before, current) && original?.alternateRank === row.alternateRank)) return false;
        } else {
          const field = op.operationType.slice(9) as keyof typeof current;
          const wanted = field === 'mount' ? (p.intent === 'mount' ? [row.resourceCd, p.mountedPalletNo ?? null] : [null, null])
            : field === 'completion' ? p.intent === 'complete' : field === 'minutes' ? p.minutes : p.partName;
          if (!keep(key(field), before?.[field], current[field], wanted)) return false;
        }
        p.expectedVersion = row.version;
        return true;
      }
      if ('expectedMemberships' in p) {
        for (const e of p.expectedMemberships) {
          const pair = result.pairs!.find(v => [v.firstPartCode, v.secondPartCode].includes(e.partCode));
          if (!compare(boardTarget('pair', e.partCode), (pair?.id ?? null) === e.pairId)) return false;
          e.pairId = pair?.id ?? null;
          e.partner = pair ? pair.firstPartCode === e.partCode ? pair.secondPartCode : pair.firstPartCode : null;
        }
        return op.operationType === 'pair/delete' ? p.expectedMemberships.every(e => e.pairId === p.id)
          : p.expectedMemberships.every(e => !e.pairId);
      }
      if ('expectedOpIds' in p) {
        const v = result.minutes!.values.find(i => i.fhincd === p.fhincd && i.resourceCd === p.resourceCd);
        const ops = v?.ops ?? [];
        const minutes = v ? { perUnitMinutes: v.perUnitMinutes, setupMinutes: v.setupMinutes,
          ops: ops.map(i => ({ opNo: i.opNo, minutes: i.minutes, setupMinutes: i.setupMinutes ?? null })) } : null;
        const ids = ops.map(i => i.id!);
        if (!compare(boardTarget('minutes', p.fhincd, p.resourceCd), equal(minutes, p.expectedMinutes))) return false;
        p.expectedMinutes = minutes;
        p.expectedOpIds = ids;
        if (p.expectedSettingsVersion !== undefined) p.expectedSettingsVersion = result.minutes!.settingsVersion;
      }
      if ('parentItemId' in p) {
        if ('intent' in p) {
          const id = pieceTarget(p);
          const completed = (i?: Bar) => i && i.kind !== 'test' && p.opNo != null ? !!i.completedOpNos?.includes(p.opNo) : i?.isCompleted;
          if (!keep(boardTarget('completion', id), completed(old.get(id)), completed(now.get(id)), p.intent === 'complete')) return false;
        } else {
          const structure = (board: Board) => board.items.filter(i => (i.parentItemId ?? i.itemId) === p.parentItemId)
            .map(i => [i.itemId, i.piecePosition, i.quantity]).sort();
          if (!compare(boardTarget('piece', p.parentItemId), equal(structure(base), structure(board)))) return false;
        }
        for (const id of Object.keys(op.expected.expectedItemRevisions ?? {})) {
          const row = now.get(id);
          if (!row || row.kind === 'test') return false;
          const version = row.pieceSetVersion ?? 0;
          p.expectedPieceSetVersion = version;
          if ('itemRevisions' in p) p.itemRevisions[id] = row.itemRevision;
          else p.itemRevision = row.itemRevision;
        }
      }
      return true;
    }
    const pin = (id: string, wanted?: boolean) => {
      const a = old.get(id), b = now.get(id);
      return wanted != null && a && b && a.kind !== 'test' && b.kind !== 'test' && !b.isCompleted &&
        keep(boardTarget('pin', id), !!a.orderPinned, !!b.orderPinned, wanted);
    };
    if ('placements' in p) {
      if (ownAnchorLost) return false;
      for (const g of p.placements) {
        const before = lane(base, g.resourceCd), current = lane(board, g.resourceCd);
        const displaced = new Set(movedBoardIds(before, current));
        g.items = g.items.filter(item => {
          const id = item.itemId, a = old.get(id), b = now.get(id);
          if (!a || !b || b.isCompleted || b.kind === 'test' || !canMoveUnless(id, displaced)) return false;
          if (resource(b) !== g.resourceCd && !keep(boardTarget('resourceCd', id), resource(a), resource(b), g.resourceCd)) return false;
          if (item.orderPinned !== undefined && !pin(id, item.orderPinned)) delete item.orderPinned;
          Object.assign(item, ref(b), { expectedMountedResourceCd: b.mountedResourceCd ?? null });
          return true;
        });
      }
      p.placements = p.placements.filter(g => g.items.length);
      op.targetIds = p.placements.flatMap(g => g.items.map(i => i.itemId));
      if (op.movedIds && !op.movedIds.some(id => op.targetIds.includes(id))) return false;
      reanchor(p, (cd, latest) => lane(latest ? board : base, cd));
      return !!p.placements.length;
    }
    if ('items' in p) {
      if ('pinned' in p) {
        p.items = p.items.filter(i => pin(i.itemId, p.pinned)).map(i => ref(now.get(i.itemId)!));
        return !!p.items.length;
      }
      if ('move' in p || 'resourceCd' in p) {
        const move = 'move' in p ? p.move : undefined;
        const cd = 'resourceCd' in p ? p.resourceCd : p.move.resourceCd;
        const before = lane(base, cd), current = lane(board, cd), wanted = p.items.map(i => i.itemId);
        const arrivals = 'resourceCd' in p ? p.arrivedIds : undefined;
        // An override already placed arrivals in this lane. Count them as insertions, even at the visible end.
        const arriving = new Set(arrivals);
        const existing = arriving.size ? before.filter(id => !arriving.has(id)) : before;
        const requested = move ? [move.itemId] : movedBoardIds(existing, wanted, 'resourceCd' in p ? p.movedIds : undefined);
        const moved = requested.filter(id =>
          canMove(id, before, current) && (move || current.includes(id)));
        if (move) {
          const a = old.get(move.itemId), b = now.get(move.itemId);
          if (!a || !b || !moved.length || b.isCompleted || b.kind === 'test' ||
            (resource(b) !== cd && !keep(boardTarget('resourceCd', b.itemId), resource(a), resource(b), cd))) return false;
          Object.assign(move, ref(b), { expectedMountedResourceCd: b.mountedResourceCd ?? null });
        }
        const pins = new Map(p.items.filter(i => pin(i.itemId, i.orderPinned)).map(i => [i.itemId, i.orderPinned]));
        const order = reinsert(current, wanted, moved, 'resourceCd' in p && p.movedIds?.length ? before : undefined);
        if ('resourceCd' in p && p.movedIds) p.movedIds = moved;
        if ('resourceCd' in p && arrivals) p.arrivedIds = moved.filter(id => arriving.has(id));
        p.items = order.map(id => ({ ...ref(now.get(id)!), orderPinned: pins.get(id) }));
        // Neither an unchanged pin nor another row of the lane says anything about the move.
        if (requested.length) { already = moved.length === requested.length; dropped = false; }
        return order.length > 0 && (pins.size > 0 || ('resourceCd' in p && !!p.arrivedIds?.length) || !equal(order, current));
      }
      // Settle the machines first. A rank means nothing once the item stays on another machine.
      const settled = new Map<string, { destination: string; stays: boolean }>();
      for (const patch of p.items) {
        const id = patch.itemId, a = old.get(id), b = now.get(id);
        if (!a || !b || b.isCompleted) continue;
        const destination = a.kind === 'test' ? patch.resourceCd ?? resource(a) : resource(applyOptimisticOverride(a, patch));
        if (patch.resourceCd !== undefined && !keep(boardTarget('resourceCd', id), resource(a), resource(b), destination)) delete patch.resourceCd;
        if (patch.resourceCd === undefined) delete patch.restorePosition;
        if (a.kind !== 'test' && b.kind !== 'test' && patch.entered !== undefined && !keep(boardTarget('entered', id), !!a.entered, !!b.entered, patch.entered)) delete patch.entered;
        settled.set(id, { destination, stays: patch.resourceCd === undefined && resource(b) !== destination });
      }
      const ranks = new Map<string, number>();
      const retained: string[] = [];
      if (p.entryOrder) {
        const patches = new Map(p.items.map(item => [item.itemId, item]));
        // A change of band can keep the same number and omit it from the patch.
        const ranked = p.items.filter(i => settled.get(i.itemId)?.stays === false &&
          (i.alternateRank != null || (i.entered !== undefined && i.alternateRank === undefined)));
        const destination = (id: string) => settled.get(id)?.destination;
        const projected = (id: string) => {
          const item = now.get(id)!, entered = patches.get(id)?.entered;
          return item.kind === 'test' || entered === undefined ? item : { ...item, entered };
        };
        for (const cd of new Set(ranked.map(i => destination(i.itemId)!))) {
          const requested = ranked.filter(i => destination(i.itemId) === cd).map(i => i.itemId);
          const original = lane(base, cd), latest = lane(board, cd).filter(id =>
            patches.get(id)?.resourceCd === undefined || destination(id) === cd);
          const enteredFirst = laneHasEnteredPiece([...latest, ...requested].map(projected));
          const band = (id: string) => planningBoardRankBand(projected(id), enteredFirst);
          const oldEntered = laneHasEnteredPiece(original.map(id => old.get(id)!));
          const displaced = new Set(movedBoardIds(original, latest));
          for (const key of new Set(requested.map(band))) {
            const selected = new Set(requested.filter(id => band(id) === key));
            const current = latest.filter(id => band(id) === key);
            const members = new Set([...current, ...selected]);
            const before = original.filter(id => {
              const item = old.get(id)!;
              return members.has(id) && planningBoardRankBand(item, item.kind === 'test' ? enteredFirst : oldEntered) === key;
            });
            // Recover the neighbours the operator saw, including bars omitted from the sparse patch.
            const rank = (id: string) => patches.get(id)?.alternateRank ?? old.get(id)?.alternateRank ?? Infinity;
            const wanted = [...new Set([...before, ...selected])].sort((a, b) => rank(a) - rank(b));
            const candidates = movedBoardIds(before, wanted, p.movedIds);
            const moved = (candidates.every(id => selected.has(id)) ? candidates : movedBoardIds(before, wanted, [...selected]))
              .filter(id => selected.has(id) && canMoveUnless(id, displaced));
            if (!moved.length) continue;
            retained.push(...moved);
            const order = reinsert(current, wanted, moved, p.movedIds?.length ? before : undefined);
            const moving = new Set(moved);
            const next = resourceOrderRanks(order.map(id => moving.has(id) || resource(now.get(id)!) !== cd
              ? null : now.get(id)!.alternateRank), CONTIGUOUS_RANKS);
            order.forEach((id, i) => {
              const item = now.get(id)!;
              if (item.alternateRank !== next[i] || resource(item) !== cd) ranks.set(id, next[i]!);
            });
          }
        }
      }
      p.items = p.items.filter(patch => {
        const id = patch.itemId, a = old.get(id), b = now.get(id);
        if (!settled.has(id) || !a || !b) return false;
        Object.assign(patch, ref(b), { expectedMountedResourceCd: b.mountedResourceCd ?? null });
        if (patch.alternateRank != null || ranks.has(id)) patch.alternateRank = ranks.get(id);
        ranks.delete(id);
        if (b.kind === 'test' || a.kind === 'test') return patch.alternateRank != null;
        if (patch.due) {
          const date = applyOptimisticOverride(a, patch).effectiveDueDate;
          if (!keep(boardTarget('due', id), a.effectiveDueDate, b.effectiveDueDate, date)) delete patch.due;
          else if (date && patch.due.kind === 'offsetDays') patch.due = { kind: 'date', date };
        }
        if (patch.specialDue !== undefined && !keep(boardTarget('specialDue', id), a.specialDue?.kind ?? null, b.specialDue?.kind ?? null, patch.specialDue)) delete patch.specialDue;
        const mount = (i: Bar) => [i.mountedResourceCd, i.mountedPalletNo];
        if (patch.mountedResourceCd !== undefined && !keep(boardTarget('mountedResourceCd', id), mount(a), mount(b), [patch.mountedResourceCd, patch.mountedPalletNo])) {
          delete patch.mountedResourceCd;
          delete patch.mountedPalletNo;
        }
        return [patch.due, patch.specialDue, patch.entered, patch.mountedResourceCd, patch.resourceCd, patch.alternateRank].some(v => v !== undefined);
      });
      for (const [id, alternateRank] of ranks) {
        const item = now.get(id)!;
        p.items.push({ ...ref(item), expectedMountedResourceCd: item.mountedResourceCd ?? null, alternateRank });
      }
      // The server refuses more than this at once, so the move is given up as the screen itself would.
      if (p.items.length > GRINDING_PLANNING_BOARD_OVERRIDE_ITEM_LIMIT) { result.reason = 'too many rank changes'; return false; }
      if (ranks.size) op.targetIds = [...new Set([...op.targetIds, ...ranks.keys()])];
      if (p.movedIds) {
        const rankedIds = new Set(p.items.flatMap(i => i.alternateRank != null ? [i.itemId] : []));
        p.movedIds = retained.filter(id => rankedIds.has(id));
      }
      return !!p.items.length;
    }
    const id = p.itemId, a = old.get(id), b = now.get(id);
    if (!a || !b || (b.isCompleted && !('expectedCompleted' in p))) return false;
    if ('itemRevision' in p) Object.assign(p, ref(b));
    if ('targetItemId' in p) {
      const before = lane(base, resource(a)), current = lane(board, resource(b));
      if (resource(a) !== resource(b) || !canMove(id, before, current)) return false;
      const wanted = before.filter(i => i !== id), after = p.placement === 'after';
      wanted.splice(wanted.indexOf(p.targetItemId) + Number(after), 0, id);
      const near = neighbour(current.filter(i => i !== id && planningBoardRankBand(now.get(i)!, true) === planningBoardRankBand(b, true)), wanted, id, after);
      if (!near || !current.includes(id) || current.indexOf(id) === current.indexOf(near.target) + (near.after ? 1 : -1)) return false;
      const target = now.get(near.target)!;
      p.targetItemId = near.target;
      p.placement = near.after ? 'after' : 'before';
      p.targetItemRevision = target.itemRevision;
      p.targetOverrideVersion = target.version;
      return true;
    }
    if ('alternateRank' in p) {
      const key = boardTarget('order', id);
      return keep(key, a.alternateRank, b.alternateRank, p.alternateRank);
    }
    if ('countingStartedAt' in p) {
      if (!b.countingStartedAt || !keep(boardTarget('mount-timing', id), p.expectedCountingStartedAt, b.countingStartedAt, p.countingStartedAt)) return false;
      p.expectedCountingStartedAt = b.countingStartedAt;
      return true;
    }
    if (a.kind === 'test' || b.kind === 'test') return false;
    if ('expectedCompleted' in p) {
      p.rowId = b.sourceRowId;
      const before = p.expectedCompleted;
      p.expectedCompleted = b.isCompleted;
      return keep(boardTarget('completion', id), before, b.isCompleted, p.intent === 'complete');
    }
    if ('recorded' in p) {
      const before = p.expectedManualArrivalDate;
      p.expectedManualArrivalDate = b.manualArrivalDate ?? null;
      return keep(boardTarget('arrival', id), !!before, !!p.expectedManualArrivalDate, p.recorded);
    }
    const before = p.expectedFirstProcessState;
    p.expectedFirstProcessState = b.firstProcessState ?? null;
    return keep(boardTarget('first-process-arrival', id), before, p.expectedFirstProcessState, p.state);
  };
  // The board already shows what the operator wanted. A missing row is no proof of a completion: a split or merge removes it too.
  const reached = op.operationType === 'test-bar/delete' ? !now.has('test:' + op.payload.id)
    : op.operationType === 'test-bar/restore' && now.has('test:' + op.payload.id);
  result.retry = decide();
  result.partial = result.retry && !isSettings(op) && ((lostAddition ?? lost) || editedLeft);
  const silent = (already && !dropped) || expired || isSettings(op) || ownAnchorLost;
  result.conflicted = !reached && (lost || !silent);
  if (!result.retry) for (const c of comparisons) c.accepted = false;
  if (result.retry) result.reason = comparisons.some(c => !c.accepted) ? 'partial reapply' : 'reapply';
  else if (comparisons.length && result.reason === 'unchanged or unavailable') result.reason = 'no applicable changes';
  return result;
}
