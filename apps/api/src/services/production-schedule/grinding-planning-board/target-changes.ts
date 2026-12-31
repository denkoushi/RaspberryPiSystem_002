import { AsyncLocalStorage } from 'node:async_hooks';
import { BOARD_OPERATED_AT, boardTarget, movedBoardIds } from '@raspi-system/shared-types';
import type { BoardTargetTimes, GrindingPlanningBoardBar } from '@raspi-system/shared-types';
import type { Prisma } from '@prisma/client';
import { prisma } from '../../../lib/prisma.js';

const actor = new AsyncLocalStorage<{ device?: string; operationType: string; operatedAt: Date }>();

export function withBoardActor<T>(request: { headers: Record<string, unknown> }, device: string | undefined, operationType: string, run: () => T) {
  const time = Number(request.headers[BOARD_OPERATED_AT]);
  return runAsBoardActor(device, operationType, time > 0 && Number.isSafeInteger(time) ? time : Date.now(), run);
}

/** A device clock that runs ahead never dates an edit later than now. */
export function runAsBoardActor<T>(device: string | undefined, operationType: string, time: number, run: () => T) {
  return actor.run({ device, operationType, operatedAt: new Date(Math.min(time, Date.now())) }, run);
}

export function boardOperatedAt() {
  return actor.getStore()?.operatedAt ?? new Date();
}

export async function recordChanges(tx: Prisma.TransactionClient, site: string, kind: string, keys: string[]) {
  if (!keys.length) return;
  const { device, operationType = kind } = actor.getStore() ?? {};
  const operatedAt = boardOperatedAt();
  await tx.$executeRaw`
    INSERT INTO "PlanningBoardTargetChange" ("siteKey","targetKey","operatedAt","clientDeviceId","operationType")
    SELECT ${site}, k, ${operatedAt}, ${device ?? null}, ${operationType}
    FROM unnest(${[...new Set(keys)].sort()}::text[]) AS k
    ON CONFLICT ("siteKey","targetKey") DO UPDATE SET
      "operatedAt" = EXCLUDED."operatedAt", "clientDeviceId" = EXCLUDED."clientDeviceId", "operationType" = EXCLUDED."operationType"
    WHERE "PlanningBoardTargetChange"."operatedAt" < EXCLUDED."operatedAt"`;
}

/** Which of these targets another device changed after the edit being saved. A device sends its own edits in order. */
export async function laterChanges(tx: Prisma.TransactionClient, site: string, keys: string[]) {
  const { operatedAt, device } = actor.getStore() ?? {};
  if (!operatedAt || !keys.length) return [];
  const rows = await tx.$queryRaw<{ targetKey: string }[]>`
    SELECT "targetKey" FROM "PlanningBoardTargetChange"
    WHERE "siteKey" = ${site} AND "targetKey" = ANY(${keys}::text[]) AND "operatedAt" > ${operatedAt}
      AND ("clientDeviceId" IS NULL OR "clientDeviceId" IS DISTINCT FROM ${device ?? null})`;
  return rows.map(row => row.targetKey);
}

export function orderChanges(before: GrindingPlanningBoardBar[], after: string[], hint?: string[], pins?: Map<string, boolean | undefined>) {
  const ids = before.map(i => i.itemId);
  const moved = movedBoardIds(ids, after, hint);
  const keys = moved.map(id => boardTarget('order', id));
  for (const row of before) {
    const pin = pins?.get(row.itemId);
    if (row.kind !== 'test' && pin != null && pin !== !!row.orderPinned) keys.push(boardTarget('pin', row.itemId));
  }
  return keys;
}

export async function readBoardTimes(siteKey: string, keys: string[], device?: string): Promise<BoardTargetTimes> {
  const rows = keys.length ? await prisma.$queryRaw<{targetKey: string; operatedAt: Date; clientDeviceId: string | null}[]>`
    SELECT "targetKey","operatedAt","clientDeviceId" FROM "PlanningBoardTargetChange"
    WHERE "siteKey" = ${siteKey} AND "targetKey" = ANY(${keys}::text[])` : [];
  return { siteKey, serverTime: Date.now(), times: Object.fromEntries(rows.map(row => [row.targetKey, row.operatedAt.getTime()])),
    own: rows.filter(row => device && row.clientDeviceId === device).map(row => row.targetKey) };
}
