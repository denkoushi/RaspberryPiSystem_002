import { boardHeaders } from '@raspi-system/shared-types';

import { api } from '../../../../api/http';
import { withPieceOpResult } from '../planningBoardPieceOps';
import { editRows } from '../planningBoardSeibanGroups';

import type { Result } from './planningBoardOutbox';
import type { GrindingPlanningBoardResponse as Board, GrindingPlanningBoardResourceMinutesResponse as Minutes,
  PlanningBoardOperation as Operation, PlanningBoardPieceRequest as Request, SessakuPiecesMutationResponse } from '@raspi-system/shared-types';

type Value = Extract<Request, { operationType: 'resource-minutes/value' }>['payload'];
export type PieceData = {
  selfMinutesVersionSteps?: Record<string, Record<string, number>>;
  staleBoardParts?: Record<string, Record<string, number>>;
  freshBoardSnapshots?: Record<string, Record<string, number>>;
  resourceMinutes?: Record<string, Minutes>;
};
export type PieceResult = { previousItemRevisions?: Record<string, string>; pieceResult?: SessakuPiecesMutationResponse; minutesResult?: Minutes };

export function pieceVersions(p: Request['payload']) {
  const minutes = 'expectedOpIds' in p ? { expectedSettingsVersion: p.expectedSettingsVersion, expectedOpIds: p.expectedOpIds, expectedMinutes: p.expectedMinutes } : {};
  if (!('parentItemId' in p)) return { items: [], ...minutes };
  const id = 'itemId' in p && p.itemId || ('targetPieceId' in p && p.targetPieceId ? 'piece:' + p.targetPieceId : p.parentItemId);
  return { items: [], ...minutes, expectedPieceSetVersion: p.expectedPieceSetVersion,
    expectedItemRevisions: 'itemRevisions' in p ? p.itemRevisions : { [id]: p.itemRevision } };
}

export function structural(op: Operation) {
  if (op.operationType === 'same-model-resource-groups') return true;
  if (op.operationType !== 'resource-minutes/value') return op.operationType.startsWith('piece/') && !op.operationType.endsWith('completion');
  return structuralMinutes(op.payload);
}

export function structuralMinutes(p: Value) {
  const old = p.expectedMinutes?.ops ?? [];
  const next = p.perUnitMinutes === null ? [] : p.ops ?? old;
  return old.length !== next.length || old.some(o => !next.some(n => n.opNo === o.opNo));
}

export function pieceOverlap(a: Operation, b: Operation) {
  const x = a.payload, y = b.payload;
  if (!('fhincd' in x && 'fhincd' in y)) return false;
  if ('parentItemId' in x && 'parentItemId' in y && x.parentItemId === y.parentItemId) return true;
  return x.fhincd.trim() === y.fhincd.trim() && (a.operationType === 'resource-minutes/value' || b.operationType === 'resource-minutes/value' || structural(a) || structural(b) ||
    ('resourceCd' in x && 'resourceCd' in y && x.resourceCd === y.resourceCd));
}

export function minutesResources(data: Minutes | undefined, cd: string) {
  return data?.sameModelResourceGroups?.find(group => group.resourceCds.includes(cd))?.resourceCds ?? [cd];
}

export function intended(p: Value) {
  if (p.perUnitMinutes === null) return null;
  const ops = (p.ops ?? p.expectedMinutes?.ops ?? []).map(o => ({ opNo: o.opNo, minutes: o.minutes,
    setupMinutes: o.setupMinutes === undefined ? p.expectedMinutes?.ops.find(v => v.opNo === o.opNo)?.setupMinutes ?? null : o.setupMinutes }));
  return { perUnitMinutes: ops.length ? ops.reduce((sum,o) => sum + o.minutes, 0) : p.perUnitMinutes,
    setupMinutes: ops.length ? ops.reduce((sum,o) => sum + (o.setupMinutes ?? 0), 0) : p.setupMinutes, ops };
}

export function projectMinutes(base: Minutes, operations: readonly Operation[]) {
  let data = base;
  for (const op of operations) {
    if (op.siteKey !== base.siteKey) continue;
    if (op.operationType === 'same-model-resource-groups') {
      data = { ...data, sameModelResourceGroups: op.payload.groups };
      continue;
    }
    if (op.operationType === 'resource-minutes/source') {
      const cds = minutesResources(data, op.payload.resourceCd);
      data = { ...data, ownSourceResourceCds: op.payload.source === 'own'
        ? [...new Set([...data.ownSourceResourceCds, ...cds])] : data.ownSourceResourceCds.filter(cd => !cds.includes(cd)) };
      continue;
    }
    if (op.operationType !== 'resource-minutes/value') continue;
    const p = op.payload;
    const cds = minutesResources(data, p.resourceCd);
    const value = intended(p);
    const values = data.values.filter(v => v.fhincd !== p.fhincd || !cds.includes(v.resourceCd));
    if (value) for (const resourceCd of cds) {
      const old = data.values.find(v => v.fhincd === p.fhincd && v.resourceCd === resourceCd);
      values.push({ resourceCd, fhincd: p.fhincd, ...value,
        ops: value.ops.map(o => ({ ...o, id: old?.ops?.find(v => v.opNo === o.opNo)?.id })) });
    }
    data = { ...data, values, ownSourceResourceCds: value ? [...new Set([...data.ownSourceResourceCds, ...cds])] : data.ownSourceResourceCds };
  }
  return data;
}

export function projectPiece(board: Board, op: Operation): Board {
  if (op.operationType === 'resource-minutes/source') {
    return { ...board, items: board.items.map(item => {
      if (!op.targetIds.includes(item.effectiveResourceCd ?? item.originalResourceCd ?? '')) return item;
      const own = op.payload.source === 'own' && item.ownRequiredMinutes != null;
      const requiredMinutes = own ? item.ownRequiredMinutes : item.originalRequiredMinutes;
      return { ...item, requiredMinutes, requiredMinutesKnown: requiredMinutes != null, requiredMinutesSource: own ? 'own' : 'original' };
    }) };
  }
  if (op.operationType === 'resource-minutes/value') {
    const p = op.payload;
    const value = intended(p);
    return { ...board, items: board.items.map(i => {
      if (i.fhincd?.trim() !== p.fhincd || !op.targetIds.includes(i.itemId)) return i;
      const ops = value?.ops.filter(o => !i.opRange || (o.opNo >= i.opRange.fromOpNo && o.opNo <= i.opRange.toOpNo)) ?? [];
      const unit = i.opRange ? (ops.length ? ops.reduce((n,o) => n + o.minutes, 0) : null) : value?.perUnitMinutes;
      const quantity = i.quantity ?? i.plannedQuantity;
      const own = unit != null && quantity != null && quantity > 0;
      const processing = own ? unit * quantity : i.originalRequiredMinutes;
      const first = i.piecePosition == null || !board.items.some(other => other.parentItemId === i.parentItemId &&
        other.piecePosition != null && other.piecePosition < i.piecePosition!);
      const setupMinutes = !own || !first ? 0 : i.opRange ? ops.reduce((n,o) => n + (o.setupMinutes ?? 0), 0) : value?.setupMinutes ?? 0;
      const requiredMinutes = processing == null ? null : processing + setupMinutes;
      return { ...i, requiredMinutes, requiredMinutesKnown: processing != null, ownRequiredMinutes: own ? requiredMinutes : null,
        requiredMinutesSource: own ? 'own' : 'original',
        ...(i.unitRequiredMinutes !== undefined ? { unitRequiredMinutes: processing, setupMinutes, ops } : {}) };
    }) };
  }
  if (op.operationType !== 'piece/completion' && op.operationType !== 'piece/op-completion') return board;
  const p = op.payload;
  const itemId = p.itemId ?? 'piece:' + p.pieceId;
  const edit = (i: Board['items'][number]): Board['items'][number] => {
    const complete = p.intent === 'complete';
    const completedOpNos = (i.ops ?? []).map(o => o.opNo).filter(n => p.opNo == null || n === p.opNo ? complete : i.completedOpNos?.includes(n));
    const isCompleted = p.opNo == null ? complete : completedOpNos.length > 0 && completedOpNos.length === i.ops?.length;
    return { ...i, completedOpNos, isCompleted, manualIsCompleted: isCompleted, completionSource: isCompleted ? 'manual' : null,
      ...(isCompleted ? { mountedResourceCd: null, mountedPalletNo: null, countingStartedAt: null } : {}) };
  };
  // Split ranges share the pieceId under other item ids.
  const ids = op.operationType === 'piece/completion' && p.pieceId
    ? new Set([itemId, ...board.items.filter(i => i.pieceId === p.pieceId).map(i => i.itemId)]) : new Set([itemId]);
  return { ...board, items: editRows(board.items, ids, edit) };
}

export function acceptPiece(board: Board, op: Operation, result: Result) {
  const saved = result.pieceResult;
  if (saved && board.items.some(i => (i.parentItemId ?? i.itemId) === saved.parentItemId)) {
    return { ...board, items: withPieceOpResult(board.items, saved) };
  }
  return result.minutesResult ? projectPiece(board, op) : board;
}

export function advancePiece(next: Operation, prior: Operation, result: Result) {
  const p = next.payload;
  const saved = result.pieceResult;
  if ('parentItemId' in p && (!saved || (p.parentItemId === saved.parentItemId &&
      p.expectedPieceSetVersion === prior.expected.expectedPieceSetVersion))) {
    if (saved) p.expectedPieceSetVersion = saved.pieceSetVersion;
    for (const row of saved?.pieces ?? result.items) {
      const before = saved ? saved.previousItemRevisions?.[row.itemId]
        : prior.expected.items.find(e => e.itemId === row.itemId)?.itemRevision;
      if (before === undefined || next.expected.expectedItemRevisions?.[row.itemId] !== before) continue;
      if ('itemRevisions' in p && p.itemRevisions[row.itemId] === before) p.itemRevisions[row.itemId] = row.itemRevision;
      else if ('itemRevision' in p && p.itemRevision === before) p.itemRevision = row.itemRevision;
    }
    next.expected = pieceVersions(p);
  }
  const data = result.minutesResult;
  if (prior.operationType === 'resource-minutes/value' && 'expectedOpIds' in p && data?.savedOpIds && data.savedMinutes !== undefined &&
      p.fhincd === prior.payload.fhincd && minutesResources(data, prior.payload.resourceCd).includes(p.resourceCd) && !structural(prior)) {
    const before = prior.payload;
    const ids = (values: string[]) => JSON.stringify([...values].sort());
    if (ids(p.expectedOpIds) !== ids(before.expectedOpIds)) return;
    const revision = (value: Value['expectedMinutes']) => JSON.stringify(value && [value.perUnitMinutes, value.setupMinutes,
      [...value.ops].sort((a,b) => a.opNo - b.opNo).map(o => [o.opNo, o.minutes, o.setupMinutes])]);
    if (revision(p.expectedMinutes) !== revision(before.expectedMinutes) && revision(p.expectedMinutes) !== revision(intended(before))) return;
    p.expectedOpIds = data.savedOpIds;
    p.expectedMinutes = data.savedMinutes;
    next.expected = pieceVersions(p);
  }
}

export async function sendPiece(op: Request & { operationId: string; category?: Operation['category'] }, sourceRevision: string, invalid: Error): Promise<Result> {
  const path = '/kiosk/production-schedule/grinding-planning-board/';
  const config = boardHeaders(op);
  if (op.operationType === 'resource-minutes/value') {
    const { data } = await api.put<Minutes>(path + op.operationType, op.payload, config);
    if (!Array.isArray(data?.values) || !Array.isArray(data.savedOpIds) || data.savedMinutes === undefined) throw invalid;
    return { sourceRevision, items: [], minutesResult: data };
  }
  const { parentItemId, fhincd: _part, pieceId, opNo, ...body } = op.payload;
  body.laneCategory = op.category;
  if (!_part || (op.operationType.endsWith('completion') && !pieceId) || (op.operationType === 'piece/op-completion' && opNo == null)) throw invalid;
  const url = path + 'pieces/';
  const action = op.operationType.slice(6);
  const { data } = action.endsWith('completion')
    ? await api.put<SessakuPiecesMutationResponse>(url + encodeURIComponent(pieceId!) + (opNo == null ? '' : '/ops/' + opNo) + '/completion', body, config)
    : await api.post<SessakuPiecesMutationResponse>(url + action.replace('ops-', 'ops/'), action.startsWith('ops-') ? body : { ...body, parentItemId }, config);
  if (data?.parentItemId !== parentItemId || !Array.isArray(data.pieces) || !Number.isInteger(data.pieceSetVersion)) throw invalid;
  return { sourceRevision, items: data.pieces, laneRevisions: data.laneRevisions, previousLaneRevisions: data.previousLaneRevisions,
    minutesResult: data.resourceMinutes, previousItemRevisions: data.previousItemRevisions, pieceResult: data };
}
