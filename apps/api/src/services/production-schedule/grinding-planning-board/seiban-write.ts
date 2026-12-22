import { laterChanges, recordChanges } from './target-changes.js';
import { readSeibanRegistrationDates } from '../grinding-planning-board-seiban-candidates.service.js';
import { insertSeibansByDate } from './seiban-order.js';
import { assertSeibanWriteRevision } from './seiban-write-revision.js';
import { boardTarget, movedBoardIds, GRINDING_PLANNING_BOARD_PROCESSES, alternateOrderUnchanged, reorderAlternatePartKeys } from '@raspi-system/shared-types';
import { boardTransaction, type BoardOperation } from './board-transaction.js';
import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardProcess, GrindingPlanningBoardSeibanOrderRequest, GrindingPlanningBoardSeibanChecksRequest, GrindingPlanningBoardSeibanChecksResponse } from '@raspi-system/shared-types';
import { ApiError } from '../../../lib/errors.js';
import { rethrowWriteConflict } from '../../../lib/serialization-failure.js';
import { prisma } from '../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { asRowData, normalizeUniqueFseibans, type AlternateChange, type PlanningProcessState, type PlanningState, valueAsString } from './shared.js';
import { readWinnerRowsByFseibans } from './source.js';
import { boardRevision, ensurePlanningBoardState, getOrCreateState, lockState, planningState, upsertProcessState, stateAlternatePartKeys, stateOrder } from './state.js';

export async function advanceVersion(client: Prisma.TransactionClient, state: PlanningState): Promise<PlanningState> {
  const saved = await client.productionScheduleGrindingPlanningBoardState.update({
    where: { id: state.id }, data: { version: { increment: 1 } }, select: { version: true, updatedAt: true }
  });
  return { ...state, version: saved.version, updatedAt: saved.updatedAt };
}

async function saveProcesses(client: Prisma.TransactionClient, current: PlanningState,
  changes: Partial<Record<GrindingPlanningBoardProcess, Partial<PlanningProcessState>>>, movedIds?: string[], op?: BoardOperation): Promise<PlanningState> {
  if (!Object.keys(changes).length) return current;
  const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: current.siteKey };
  const states = { ...current.processStates };
  for (const process of GRINDING_PLANNING_BOARD_PROCESSES) {
    const patch = changes[process];
    if (!patch) continue;
    const old = states[process], keys: string[] = [], edited: string[] = [];
    for (const [field, before, after] of [
      ['order', old.seibanOrder, patch.seibanOrder],
      ['checks', old.legacyUnchecked ? old.seibanOrder : old.uncheckedFseibans, patch.uncheckedFseibans],
      ['alternate', old.alternatePartKeys, patch.alternatePartKeys]
    ] as const) {
      if (!after) continue;
      const saved = new Set(after), previous = new Set(before);
      const moved = field === 'checks' ? after.filter(id => !previous.has(id)) : movedBoardIds(before, after, movedIds);
      const changed = [...moved, ...before.filter(id => !saved.has(id))].map(id => boardTarget(field, id, process));
      keys.push(...changed);
      // Removing a seiban also drops its checks, which the operator did not edit.
      if (field === 'order' || !patch.seibanOrder) edited.push(...changed);
    }
    // Another terminal can change a value and put it back, so the expected values alone do not show its later edit.
    if (op && (await laterChanges(client, current.siteKey, edited)).length) {
      throw new ApiError(409, '別の端末が後から変更しています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ORDER');
    }
    await recordChanges(client, current.siteKey, 'seiban', keys);
    await upsertProcessState(client, key, process, patch);
    states[process] = { ...states[process], ...patch, ...(patch.uncheckedFseibans ? { legacyUnchecked: false } : {}) };
  }
  return advanceVersion(client, planningState(current, states));
}

export async function saveSeibanOrderInTransaction(
  client: Prisma.TransactionClient, current: PlanningState, orders: Partial<Record<GrindingPlanningBoardProcess, string[]>>,
  newUncheckedFseibans: readonly string[] = [], recheckedFseibans?: ReadonlySet<string>, movedIds?: string[], op?: BoardOperation
): Promise<PlanningState> {
  const changes: Partial<PlanningState['processStates']> = {};
  for (const process of GRINDING_PLANNING_BOARD_PROCESSES) {
    const nextOrder = orders[process];
    if (!nextOrder) continue;
    const previous = current.processStates[process];
    if (JSON.stringify(previous.seibanOrder) === JSON.stringify(nextOrder) &&
        !(previous.legacyUnchecked ? previous.seibanOrder : previous.uncheckedFseibans).some(value => recheckedFseibans?.has(value))) continue;
    const registered = new Set(previous.seibanOrder);
    const unchecked = new Set([
      ...previous.uncheckedFseibans.filter(value => !recheckedFseibans?.has(value)),
      ...newUncheckedFseibans.filter(value => !registered.has(value))
    ]);
    changes[process] = {
      seibanOrder: nextOrder,
      uncheckedFseibans: nextOrder.filter(value => unchecked.has(value)),
      alternatePartKeys: stateAlternatePartKeys(previous, new Set(nextOrder))
    };
  }
  return saveProcesses(client, current, changes, movedIds, op);
}

export async function updateGrindingPlanningBoardSeibanChecks(params: GrindingPlanningBoardSeibanChecksRequest & { siteKey: string; alternateChange?: AlternateChange }, op?: BoardOperation): Promise<GrindingPlanningBoardSeibanChecksResponse> {
  await ensurePlanningBoardState(params.siteKey);
  try {
    return await boardTransaction(op, async (client) => {
      const apply = async () => {
        const locked = await lockState(client, params.siteKey);
        const current = planningState(locked, locked.processStates, params.process);
        await assertSeibanWriteRevision(client, current, params);
        const save = (patch: Partial<PlanningProcessState>) => saveProcesses(client, current, {
          [params.process]: patch
        }, params.alternateOrder?.movedIds, op);
        if (params.alternateOrder) {
          const previous = stateAlternatePartKeys(current);
          if (params.alternateOrder.expectedKeys && !alternateOrderUnchanged(previous, params.alternateOrder.expectedKeys)) {
            throw new ApiError(409, '交互の並びが更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ORDER');
          }
          const alternatePartKeys = reorderAlternatePartKeys(previous, params.alternateOrder.keys, stateOrder(current));
          if (alternatePartKeys.every((key, index) => key === previous[index])) return current;
          return save({ alternatePartKeys });
        }
        if (params.alternateChange) {
          const registered = new Set(stateOrder(current));
          const previous = stateAlternatePartKeys(current);
          const keys = new Set(previous);
          for (const key of params.alternateChange.keys) {
            if (!registered.has(JSON.parse(key)[0])) continue;
            if (params.alternateChange.checked) keys.add(key);
            else keys.delete(key);
          }
          if (keys.size === previous.length) return current;
          return save({ alternatePartKeys: [...keys] });
        }
        const requested = new Set(normalizeUniqueFseibans(params.uncheckedFseibans));
        const uncheckedFseibans = stateOrder(current).filter((fseiban) => requested.has(fseiban));
        if (!current.legacyUnchecked && JSON.stringify(current.uncheckedFseibans) === JSON.stringify(uncheckedFseibans)) return current;
        return save({ uncheckedFseibans });
      };
      const state = await apply();
      const { seibanOrder, uncheckedFseibans, alternatePartKeys } = state.processStates[params.process];
      return { sourceRevision: boardRevision(state), ...(op ? { seibanOrder } : {}), uncheckedFseibans, alternatePartKeys };
    });
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD_ORDER', undefined, { uniqueViolation: true });
  }
}

export async function updateGrindingPlanningBoardSeibanOrder(params: GrindingPlanningBoardSeibanOrderRequest & {
  siteKey: string;
  newUncheckedFseibans?: readonly string[]; recheckedFseibans?: ReadonlySet<string>; addByDueDate?: boolean;
}, saveImportProgress?: (client: Prisma.TransactionClient) => Promise<void>, op?: BoardOperation): Promise<GrindingPlanningBoardSeibanChecksResponse & { seibanOrder: string[] }> {
  const requested = normalizeUniqueFseibans(params.fseibans);
  const rows = await readWinnerRowsByFseibans(prisma, requested);
  const known = new Set(rows.map((row) => valueAsString(asRowData(row.rowData), 'FSEIBAN')).filter(Boolean));
  const existingState = await getOrCreateState(params.siteKey, prisma, params.process);
  const existingOrder = new Set(stateOrder(existingState));
  if (requested.some((value) => !known.has(value) && !existingOrder.has(value))) throw new ApiError(400, '存在しない製番は登録できません', undefined, 'UNKNOWN_SEIBAN');
  // Read the dates before taking the board lock; entries added meanwhile simply have no date and are skipped.
  const additionDates = params.addByDueDate && requested.some((fseiban) => !existingOrder.has(fseiban))
    ? await readSeibanRegistrationDates(prisma, [...new Set([...existingOrder, ...requested])])
    : null;
  try {
    return await boardTransaction(op, async (client) => {
      const locked = await lockState(client, params.siteKey);
      const current = planningState(locked, locked.processStates, params.process);
      await assertSeibanWriteRevision(client, current, params);
      let nextOrder = requested;
      if (params.addByDueDate) {
        nextOrder = stateOrder(current);
        const present = new Set(nextOrder);
        const dates = additionDates ?? new Map<string, string | null>();
        const additions = requested.filter((fseiban) => !present.has(fseiban));
        if (additions.length > 0) insertSeibansByDate(nextOrder, additions, dates);
      }
      const state = await saveSeibanOrderInTransaction(client, current, { [params.process]: nextOrder }, params.newUncheckedFseibans, params.recheckedFseibans, params.movedIds, op);
      // Commit the recheck and its retry checkpoint together.
      await saveImportProgress?.(client);
      const { seibanOrder, uncheckedFseibans, alternatePartKeys } = state.processStates[params.process];
      return { sourceRevision: boardRevision(state), seibanOrder, uncheckedFseibans, alternatePartKeys };
    });
  } catch (error) {
    rethrowWriteConflict(error, 'STALE_PLANNING_BOARD_ORDER', undefined, { uniqueViolation: true });
  }
}
