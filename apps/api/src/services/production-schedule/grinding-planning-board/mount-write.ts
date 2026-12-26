import { itemDecorator } from './projection-cache.js';
import { boardTarget } from '@raspi-system/shared-types';
import { recordChanges } from './target-changes.js';
import { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { prisma } from '../../../lib/prisma.js';
import { ApiError } from '../../../lib/errors.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { type planningPlantScope, STRING_TRIM_CHARACTERS, type CurrentProjection, type OverrideRequest } from './shared.js';

const withBlink = itemDecorator();

export async function attachPlanningBoardCompletionBlinks(client: Prisma.TransactionClient, items: GrindingPlanningBoardItem[],
  backing = items, withoutBlink?: WeakMap<GrindingPlanningBoardItem, GrindingPlanningBoardItem>) {
  const replacements = new Map<GrindingPlanningBoardItem, GrindingPlanningBoardItem>();
  const completed = items.filter((item) => item.isCompleted);
  if (!completed.length) return;
  const keys = completed.map(({ sourceRowId, itemId }) => ({ sourceRowId, itemKey: itemId }));
  const blinks = await client.$queryRaw<Array<{ sourceRowId: string; itemKey: string; createdAt: Date }>>`
    SELECT b."sourceRowId", b."itemKey", b."createdAt"
    FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink" b
    WHERE b."dismissedAt" IS NULL AND (b."sourceRowId", b."itemKey") IN (
      SELECT "sourceRowId", "itemKey"
      FROM jsonb_to_recordset(${JSON.stringify(keys)}::jsonb) AS keys("sourceRowId" text, "itemKey" text)
    )
  `;
  const blinkingItems = new Map(blinks.map(({ sourceRowId, itemKey, createdAt }) => [`${sourceRowId}:${itemKey}`, createdAt]));
  for (const item of completed) {
    const createdAt = blinkingItems.get(`${item.sourceRowId}:${item.itemId}`);
    if (createdAt) {
      replacements.set(item, withBlink(item, { completionBlinking: true, completionBlinkCreatedAt: createdAt.toISOString() }));
    }
  }
  if (!replacements.size) return;
  for (const [plain, blinking] of replacements) if (!plain.quantityWarning) withoutBlink?.set(blinking, plain);
  for (const list of new Set([items, backing])) {
    for (const [index, item] of list.entries()) list[index] = replacements.get(item) ?? item;
  }
}

/** Seibans whose completion blink is still active. */
export async function readUndismissedMountSeibans(scope: ReturnType<typeof planningPlantScope>, client: Prisma.TransactionClient = prisma): Promise<Array<{ fseiban: string }>> {
  return client.$queryRaw<Array<{ fseiban: string }>>`
    SELECT DISTINCT BTRIM(r."rowData"->>'FSEIBAN', ${STRING_TRIM_CHARACTERS}) AS "fseiban"
    FROM "ProductionScheduleGrindingPlanningBoardCompletionBlink" b
    JOIN "CsvDashboardRow" r ON r."id" = b."sourceRowId"
    WHERE r."csvDashboardId" = ${PRODUCTION_SCHEDULE_DASHBOARD_ID} AND b."dismissedAt" IS NULL
      ${scope.where(Prisma.sql`r."rowData"->>'FSIGENCD'`)}
  `;
}

export async function dismissPlanningBoardMountBlinks(items: readonly (Pick<GrindingPlanningBoardItem, 'itemId' | 'sourceRowId'> & { expectedCreatedAt?: string })[]) {
  return prisma.productionScheduleGrindingPlanningBoardCompletionBlink.updateMany({
    where: {
      sourceRow: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID },
      dismissedAt: null,
      OR: items.map(({ itemId, sourceRowId, expectedCreatedAt }) => ({
        itemKey: itemId, sourceRowId,
        ...(expectedCreatedAt !== undefined ? { createdAt: new Date(expectedCreatedAt) } : {})
      }))
    },
    data: { dismissedAt: new Date() }
  });
}

/** Clears mounts on the machine this site moved away from (other sites may mount the same item elsewhere), then saves the requested mounts (one row per board item). */
export async function writePlanningBoardMounts(client: Prisma.TransactionClient, current: CurrentProjection,
  siteKey: string, requests: readonly OverrideRequest[], cleared: ReadonlyArray<{ sourceRowId: string; itemKey: string; resourceCd: string }>, placements?: true): Promise<void> {
  // Placements only clear mounts. Match complete triples without a disjunction per moved item.
  if (placements && cleared.length) {
    const removed = await client.$queryRaw<{ itemKey: string }[]>`
      DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" m
      USING unnest(${cleared.map(c => c.sourceRowId)}::text[], ${cleared.map(c => c.itemKey)}::text[],
                   ${cleared.map(c => c.resourceCd)}::text[]) AS c(row_id, item_key, resource)
      WHERE (m."sourceRowId", m."itemKey", m."resourceCd") = (c.row_id, c.item_key, c.resource)
      RETURNING m."itemKey"`;
    return recordChanges(client, siteKey, 'mount', removed.map(m => boardTarget('mountedResourceCd', m.itemKey)));
  }
  const mounted = requests.filter(r => r.mountedResourceCd != null);
  const previous = mounted.length || cleared.length ? await client.productionScheduleGrindingPlanningBoardMount.findMany({
    where: { OR: [...cleared, ...mounted.map(r => ({ itemKey: r.itemId, sourceRowId: current.byItemId.get(r.itemId)!.sourceRowId }))] }
  }) : [];
  const changes = previous.filter(m => cleared.some(c => c.itemKey === m.itemKey)).map(m => boardTarget('mountedResourceCd', m.itemKey));
  if (cleared.length) await client.productionScheduleGrindingPlanningBoardMount.deleteMany({ where: { OR: [...cleared] } });
  for (const request of requests) {
    const resourceCd = request.mountedResourceCd;
    if (resourceCd == null) continue;
    const item = current.byItemId.get(request.itemId)!;
    const key = { sourceRowId: item.sourceRowId, itemKey: item.itemId };
    const values = { pieceId: item.pieceId ?? null, resourceCd, palletNo: request.mountedPalletNo ?? null, opNos: item.opRange ? (item.ops ?? []).map((op) => op.opNo) : [] };
    const old = previous.find(m => m.itemKey === item.itemId);
    if (old?.resourceCd !== resourceCd || old.palletNo !== values.palletNo) changes.push(boardTarget('mountedResourceCd', item.itemId));
    // A repeated mount on the same machine keeps its timing; only a new mount restarts it.
    const saved = await client.productionScheduleGrindingPlanningBoardMount.updateMany({ where: { ...key, resourceCd },
      data: request.mountedPalletNo !== undefined ? values : { ...values, palletNo: null } });
    if (saved.count) continue;
    const timing = { siteKey, mountedAt: new Date(), countingStartedAt: null };
    await client.productionScheduleGrindingPlanningBoardMount.upsert({
      where: { sourceRowId_itemKey: key }, create: { ...key, ...values, ...timing }, update: { ...values, ...timing }
    });
  }
  await recordChanges(client, siteKey, 'mount', changes);
}

export function visibleMountResource(item: Pick<GrindingPlanningBoardItem, 'effectiveResourceCd'>, cd?: string) {
  return cd && cd === item.effectiveResourceCd ? cd : null;
}

export async function assertExpectedMount(client: Prisma.TransactionClient, item: Pick<GrindingPlanningBoardItem, 'sourceRowId' | 'itemId' | 'effectiveResourceCd'>, expected: string | null | undefined): Promise<void> {
  if (expected === undefined) return;
  // Same visibility rule as the board read: a mount on another machine is not shown.
  const mount = await client.productionScheduleGrindingPlanningBoardMount.findUnique({ where: { sourceRowId_itemKey: { sourceRowId: item.sourceRowId, itemKey: item.itemId } }, select: { resourceCd: true } });
  const shown = visibleMountResource(item, mount?.resourceCd);
  if (shown !== expected) throw new ApiError(409, '取り付け状態が更新されています。再読み込みしてください', undefined, 'STALE_PLANNING_BOARD_ITEM');
}
