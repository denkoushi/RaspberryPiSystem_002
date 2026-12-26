import { Prisma, type PartMeasurementProcessGroup } from '@prisma/client';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { baselinePlacementAllowed, baselinePlacementNeedsClientIdentity } from '../../config/env/inspection-drawing-baseline-clients.js';
import { assert } from '../../lib/errors.js';
import { PartMeasurementDrawingStorage } from '../../lib/part-measurement-drawing-storage.js';
import { prisma } from '../../lib/prisma.js';
import { findClientDeviceByApiKey, parseKioskApiClientKeyHeader } from '../clients/client-device-auth.service.js';
import { BASELINE_PLACEMENT_RANKING_METHOD } from './part-measurement-drawing-baseline-placement-import.js';
import { fingerprintDrawing } from './part-measurement-drawing-ocr.service.js';
import { apiProcessGroupSchema, apiProcessGroupToPrisma, type ApiProcessGroup } from './part-measurement-process-group.adapter.js';

export const BASELINE_KINDS_BY_PROCESS_GROUP: Partial<Record<PartMeasurementProcessGroup, readonly string[]>> = {
  GRINDING: ['外寸', '幾何公差'],
  CUTTING: ['外寸', 'ピッチ', '深さ', 'はめあい']
};

export function isBaselineProposalForProcess(dimension: Prisma.JsonValue, processGroup: PartMeasurementProcessGroup): boolean {
  if (dimension === null || typeof dimension !== 'object' || Array.isArray(dimension)) return false;
  if (Array.isArray(dimension.processGroups)) return dimension.processGroups.includes(processGroup);
  return typeof dimension.kind === 'string' && (BASELINE_KINDS_BY_PROCESS_GROUP[processGroup]?.includes(dimension.kind) ?? false);
}

// Non-secret identifiers of the calling kiosk (never the raw key). Skipped while the allowlist is empty or `*` (every caller).
export async function resolveBaselineClientIdentifiers(rawClientKey: unknown): Promise<string[]> {
  if (!baselinePlacementNeedsClientIdentity(env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS)) return [];
  const key = parseKioskApiClientKeyHeader(rawClientKey);
  const device = key ? await findClientDeviceByApiKey(key) : null;
  return device ? [device.name, device.statusClientId].filter((id): id is string => typeof id === 'string' && id !== '') : [];
}

export async function isFeedbackClient(rawClientKey: unknown) {
  return baselinePlacementAllowed(env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS,
    await resolveBaselineClientIdentifiers(rawClientKey));
}

export async function assertFeedbackClient(rawClientKey: unknown) {
  assert(await isFeedbackClient(rawClientKey), 403, '対象外の端末です');
}

const id = z.string().guid();
const ratio = z.number().min(0).max(1);
export const feedbackEventsSchema = z.strictObject({
  runId: id,
  processGroup: apiProcessGroupSchema,
  events: z.array(z.discriminatedUnion('action', [
    z.strictObject({ eventKey: id, action: z.literal('OPENED') }),
    z.strictObject({ eventKey: id, action: z.enum(['SHOWN', 'REJECTED']), proposalId: id }),
    z.strictObject({
      eventKey: id, action: z.literal('DISCARDED_BEFORE_SAVE'), proposalId: id,
      pointKey: id, xRatio: ratio, yRatio: ratio
    })
  ])).min(1).max(301)
});

type Tx = Prisma.TransactionClient;
type Scope = { runId: string; processGroup: PartMeasurementProcessGroup };
const invalid = '図面・工程と配置案の対応が不正です';

async function lockPlacement(tx: Tx, visualId: string | null, scope: Scope, proposalIds: string[]) {
  const { runId, processGroup } = scope;
  const [visual] = await tx.$queryRaw<{ drawingImageRelativePath: string; drawingImageFingerprint: string }[]>`
    SELECT v."drawingImageRelativePath", r."drawingImageFingerprint"
    FROM "PartMeasurementVisualTemplate" v JOIN "PartMeasurementDrawingPlacementRun" r ON r."visualTemplateId" = v.id
    WHERE v.id = ${visualId} AND v."isActive" AND r.id = ${runId}
      AND r."rankingMethod" = ${BASELINE_PLACEMENT_RANKING_METHOD}
    FOR SHARE OF v, r`;
  assert(visual, 400, invalid);
  const drawing = await PartMeasurementDrawingStorage.readDrawing(visual.drawingImageRelativePath);
  assert(fingerprintDrawing(drawing.buffer) === visual.drawingImageFingerprint, 400, invalid);
  const ids = [...new Set(proposalIds)];
  if (!ids.length) return [];
  const rows = await tx.$queryRaw<{ id: string; dimension: Prisma.JsonObject }[]>`
    SELECT id, dimension FROM "PartMeasurementDrawingPlacementProposal"
    WHERE "runId" = ${runId} AND "visualTemplateId" = ${visualId}
      AND id IN (${Prisma.join(ids)}) AND status <> 'UNPLACED'
    ORDER BY id FOR UPDATE`;
  assert(rows.length === ids.length && rows.every(({ dimension }) =>
    isBaselineProposalForProcess(dimension, processGroup)), 400, invalid);
  return rows;
}

async function markDecided(tx: Tx, ids: string[]) {
  if (ids.length) await tx.partMeasurementDrawingPlacementProposal.updateMany({
    where: { id: { in: ids } }, data: { decidedAt: new Date() }
  });
}

// Both protocols hold the proposal lock while merging this compatibility field.
export function rejectForProcess(tx: Tx, row: { id: string; dimension: Prisma.JsonValue },
  processGroup: PartMeasurementProcessGroup, decidedAt: Date) {
  const dimension = row.dimension !== null && typeof row.dimension === 'object' && !Array.isArray(row.dimension)
    ? row.dimension : {};
  const groups = Array.isArray(dimension.rejectedProcessGroups)
    ? dimension.rejectedProcessGroups.filter(group => typeof group === 'string') : [];
  return tx.partMeasurementDrawingPlacementProposal.update({
    where: { id: row.id },
    data: { dimension: { ...dimension, rejectedProcessGroups: [...new Set([...groups, processGroup])] }, decidedAt }
  });
}

export function recordPlacementEvents(visualId: string, input: z.infer<typeof feedbackEventsSchema>) {
  const scope = { runId: input.runId, processGroup: apiProcessGroupToPrisma(input.processGroup) };
  const events = input.events.map(event => ({
    ...scope, ...event,
    proposalId: 'proposalId' in event ? event.proposalId : null,
    pointKey: 'pointKey' in event ? event.pointKey : null,
    xRatio: 'xRatio' in event ? new Prisma.Decimal(event.xRatio).toDecimalPlaces(8) : null,
    yRatio: 'yRatio' in event ? new Prisma.Decimal(event.yRatio).toDecimalPlaces(8) : null
  }));
  return prisma.$transaction(async tx => {
    const proposals = await lockPlacement(tx, visualId, scope, events.flatMap(e => e.proposalId ?? []));
    const inserted = await tx.partMeasurementDrawingPlacementFeedback.createManyAndReturn({
      data: events, skipDuplicates: true, select: { action: true, proposalId: true }
    });
    if (inserted.length !== events.length) {
      const stored = await tx.partMeasurementDrawingPlacementFeedback.findMany({
        where: { eventKey: { in: events.map(e => e.eventKey) } }
      });
      for (const e of events) {
        const row = stored.find(r => r.eventKey === e.eventKey);
        assert(row && row.runId === e.runId && row.processGroup === e.processGroup && row.action === e.action &&
          row.proposalId === e.proposalId && row.pointKey === e.pointKey &&
          row.xRatio?.toString() === e.xRatio?.toString() && row.yRatio?.toString() === e.yRatio?.toString(),
        409, '操作IDが別の記録に使用されています');
      }
    }
    await markDecided(tx, inserted.flatMap(e => e.action === 'DISCARDED_BEFORE_SAVE' && e.proposalId ? [e.proposalId] : []));
    for (const { id, dimension } of proposals) {
      if (!inserted.some(e => e.action === 'REJECTED' && e.proposalId === id)) continue;
      // eslint-disable-next-line no-await-in-loop
      await rejectForProcess(tx, { id, dimension }, scope.processGroup, new Date());
    }
    return { updated: inserted.length };
  });
}

export async function recordPlacementSave(tx: Tx, params: {
  placementFeedback: { runId: string; processGroup: ApiProcessGroup; saveId: string };
  templateId: string;
  visualTemplateId: string | null;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  previousTemplateId?: string;
  /** Versions revised together by this save; a member added without records may take over a sibling's points. */
  sourceTemplateIds?: string[];
  points: Array<{ itemId: string; pointKey: string; proposalId?: string }>;
  requestHash: string;
}) {
  const { placementFeedback, templateId, processGroup, previousTemplateId, points, resourceCd } = params;
  const { runId, saveId } = placementFeedback;
  assert(apiProcessGroupToPrisma(placementFeedback.processGroup) === processGroup, 400, invalid);
  const base = { runId, processGroup, templateId, saveId };
  const keys = points.map(p => p.pointKey);
  const ids = points.flatMap(p => p.proposalId ?? []);
  assert(new Set(keys).size === keys.length && new Set(ids).size === ids.length, 400, invalid);
  const previous = previousTemplateId ? await tx.partMeasurementDrawingPlacementFeedback.findMany({
    where: { templateId: previousTemplateId, action: { in: ['SAVED', 'VERSION_SAVED'] } }
  }) : [];
  assert(previous.every(p => p.runId === runId && p.processGroup === processGroup), 400, invalid);
  const removed = previous.filter(p => p.pointKey && !keys.includes(p.pointKey));
  const decided = [...ids, ...removed.flatMap(p => p.proposalId ?? [])];
  await lockPlacement(tx, params.visualTemplateId, base, decided);
  const origins = await tx.partMeasurementDrawingPlacementFeedback.findMany({
    where: { pointKey: { in: keys } },
    select: { runId: true, processGroup: true, proposalId: true, pointKey: true, action: true, saveId: true, templateId: true }
  });
  for (const point of points) {
    const history = origins.filter(o => o.pointKey === point.pointKey);
    assert(history.every(o => o.runId === runId && o.processGroup === processGroup &&
      o.proposalId === (point.proposalId ?? null) && o.action !== 'DISCARDED_BEFORE_SAVE'), 400, invalid);
    if (history.length) {
      assert(history.some(o => o.saveId === saveId ||
        (o.action === 'SAVED' && o.templateId && params.sourceTemplateIds?.includes(o.templateId))) ||
        previous.some(o => o.pointKey === point.pointKey), 400, invalid);
    }
  }
  await markDecided(tx, decided);
  const prefix = saveId + ':' + resourceCd + ':';
  await tx.partMeasurementDrawingPlacementFeedback.createMany({
    data: [
      { ...base, action: 'VERSION_SAVED', eventKey: prefix + 'VERSION_SAVED:' + params.requestHash },
      ...points.map(p => ({ ...base, ...p, action: 'SAVED', eventKey: prefix + 'SAVED:' + p.pointKey })),
      ...removed.map(({ pointKey, proposalId }) => ({
        ...base, pointKey, proposalId, action: 'REMOVED', eventKey: prefix + 'REMOVED:' + pointKey
      }))
    ]
  });
}
