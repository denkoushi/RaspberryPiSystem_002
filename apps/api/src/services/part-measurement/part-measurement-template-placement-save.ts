import { createHash } from 'node:crypto';

import type { PartMeasurementProcessGroup, Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import type { recordPlacementSave } from './part-measurement-drawing-placement-feedback.js';
import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';

const SOURCE_REPLACED_MESSAGE = '有効版を選び直してください。';

export type TemplateItemInput = {
  placementOrigin?: { pointKey: string; proposalId?: string };
  sortOrder: number;
  datumSurface: string;
  measurementPoint: string;
  measurementLabel: string;
  /** 図面上の番号など表示用（任意） */
  displayMarker?: string | null;
  unit?: string | null;
  allowNegative?: boolean;
  decimalPlaces?: number;
  markerXRatio?: number | null;
  markerYRatio?: number | null;
  calloutTipXRatio?: number | null;
  calloutTipYRatio?: number | null;
  calloutDims?: { dir: 'x' | 'y'; baseXRatio: number; baseYRatio: number; offsetRatio: number }[] | null;
  nominalValue?: number | null;
  lowerLimit?: number | null;
  upperLimit?: number | null;
  depthMode?: 'measured' | 'through';
  valueKind?: 'numeric' | 'judgement';
};

export type PlacementFeedback = Parameters<typeof recordPlacementSave>[1]['placementFeedback'];
export type PlacementSave = { placementFeedback: PlacementFeedback; requestHash: string };

export const drawingTemplateInclude = {
  ...partMeasurementTemplateFullInclude,
  placementFeedback: {
    where: { action: { in: ['VERSION_SAVED', 'SAVED'] } },
    select: { action: true, runId: true, processGroup: true, itemId: true, pointKey: true, proposalId: true }
  }
} satisfies Prisma.PartMeasurementTemplateInclude;

// Serialize retries even when a reused saveId targets a different lineage.
// The route schemas give the request fields a stable order before hashing.
export async function preparePlacementSave(
  tx: Prisma.TransactionClient,
  operation: string,
  body: { saveId?: string; placementFeedback?: PlacementFeedback; items: TemplateItemInput[] },
  siblings?: { groupId: string } | { resourceCds: string[] }
) {
  const { placementFeedback } = body;
  if (!placementFeedback && body.items.some((item) => item.placementOrigin)) {
    throw new ApiError(400, '点の出所には保存情報が必要です');
  }
  const saveId = placementFeedback?.saveId ?? body.saveId;
  if (!saveId) return {};
  const requestHash = createHash('sha256').update(JSON.stringify([operation, body])).digest('hex');
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${saveId}::text, 0))`;
  const findVersions = (ids: string[]) => tx.partMeasurementTemplate.findMany({
    where: { id: { in: ids } },
    orderBy: { resourceCd: 'asc' },
    include: drawingTemplateInclude
  });
  if (!placementFeedback) {
    // 配置の runId がない保存は保存ID・元版・内容から版の UUIDv8 を決め、版自体を再送記録にする。
    const revisionId = (resourceCd = '') => {
      const hex = createHash('sha256').update(requestHash).update(resourceCd).digest('hex');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    };
    // 後から個別改版された資源も含め、今回の保存で作った版だけを引く。
    const resourceCds = siblings && ('resourceCds' in siblings
      ? siblings.resourceCds
      : (await tx.partMeasurementTemplate.findMany({
        where: { siblingGroupId: siblings.groupId }, distinct: ['resourceCd'], select: { resourceCd: true }
      })).map(({ resourceCd }) => resourceCd));
    const replay = await findVersions(resourceCds?.map(revisionId) ?? [revisionId()]);
    return replay.length ? { replay } : { revisionId };
  }
  const versions = await tx.partMeasurementDrawingPlacementFeedback.findMany({
    where: { saveId, action: 'VERSION_SAVED' },
    select: { eventKey: true, templateId: true }
  });
  if (!versions.length) return { save: { placementFeedback, requestHash } };
  if (versions.some(({ eventKey }) => !eventKey.endsWith(':' + requestHash))) {
    throw new ApiError(409, '保存IDが別の保存に使用されています');
  }
  const replay = await findVersions(versions.map(({ templateId }) => templateId!));
  return { replay };
}

/**
 * A retried or concurrent save must not overwrite someone else's newer revision.
 * The row locks also cover scopes that take no lineage lock: a waiting save re-reads isActive after the other one commits.
 */
export async function assertActiveSource(tx: Prisma.TransactionClient, ids: string[], siblingGroupId?: string) {
  const active = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "PartMeasurementTemplate"
    WHERE "id" = ANY(${ids}) AND "isActive" AND (${siblingGroupId ?? null}::text IS NULL OR "siblingGroupId" = ${siblingGroupId ?? null})
    ORDER BY "id" FOR UPDATE`;
  if (active.length !== ids.length) throw new ApiError(409, SOURCE_REPLACED_MESSAGE);
}

/** The version being revised, when it still uses the same drawing; its missing points are recorded as removed. */
export async function resolvePreviousTemplateId(
  tx: Prisma.TransactionClient,
  source: { id: string; processGroup: PartMeasurementProcessGroup; resourceCd: string },
  visualTemplateId: string | null
) {
  const previous = await tx.partMeasurementTemplate.findFirst({
    where: { ...source, isActive: true },
    select: { id: true, visualTemplateId: true }
  });
  if (!previous) throw new ApiError(409, SOURCE_REPLACED_MESSAGE);
  return previous.visualTemplateId === visualTemplateId ? previous.id : undefined;
}
