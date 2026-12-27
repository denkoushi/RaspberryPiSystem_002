import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { prisma } from '../../lib/prisma.js';
import { PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION } from './part-measurement-drawing-dimension-map-payload.js';
import { getPartMeasurementDrawingOcrService } from './part-measurement-drawing-ocr.service.js';
import { MEASUREMENT_DECIMAL_PLACES } from '@raspi-system/shared-types';

export const BASELINE_PLACEMENT_VERSION = 'baseline-v2';
const baselineVersionPattern = /^baseline-v([1-9]\d*)$/;
/** The number of a `baseline-vN` version; 0 for any other name. */
export const baselineVersionNumber = (version: string) => Number(baselineVersionPattern.exec(version)?.[1] ?? 0);
export const BASELINE_PLACEMENT_RANKING_METHOD = 'baseline';

export const touchedFeedback = {
  where: { action: { in: ['SAVED', 'VERSION_SAVED', 'REJECTED', 'DISCARDED_BEFORE_SAVE', 'REMOVED'] } },
  select: { processGroup: true }, distinct: ['processGroup']
} satisfies Prisma.PartMeasurementDrawingPlacementRun$placementFeedbackArgs;

const ratio = z.number().min(0).max(1);
// Strict so that a field this version does not know fails the import instead of being dropped.
const baselineProposalSchema = z.strictObject({
  sortOrder: z.number().int(),
  kind: z.string(),
  measurementLabel: z.string().min(1),
  reason: z.string(),
  nominalValue: z.number().finite(),
  lowerLimit: z.number().finite().nullable(),
  upperLimit: z.number().finite().nullable(),
  markerXRatio: ratio,
  markerYRatio: ratio,
  anchorXRatio: ratio,
  anchorYRatio: ratio,
  leader: z.tuple([z.number(), z.number()]).nullable(),
  calloutTip: z.tuple([ratio, ratio]).optional(),
  processGroups: z.array(z.enum(['CUTTING', 'GRINDING'])).min(1)
    .refine((groups) => new Set(groups).size === groups.length, 'duplicate processGroups').optional(),
  depthMode: z.enum(['measured', 'through']).optional()
}).superRefine(({ depthMode, nominalValue, lowerLimit, upperLimit }, ctx) => {
  if (depthMode === 'through' && [nominalValue, lowerLimit, upperLimit].some((value) => value !== 0)) {
    ctx.addIssue({ code: 'custom', path: ['depthMode'], message: 'through requires zero nominalValue and limits' });
  }
});
const proposalList = z.array(baselineProposalSchema);
const uniqueOrders = (rows: z.infer<typeof proposalList>, ctx: z.RefinementCtx) => {
  const seen = new Set<number>();
  rows.forEach(({ sortOrder }, index) => {
    if (seen.has(sortOrder)) ctx.addIssue({ code: 'custom', path: [index, 'sortOrder'], message: `duplicate sortOrder ${sortOrder}` });
    seen.add(sortOrder);
  });
};
export const baselineProposalListSchema = proposalList.max(300).superRefine(uniqueOrders);
export const baselinePlacementImportSchema = z.object({
  version: z.string().regex(baselineVersionPattern),
  drawings: z.array(z.object({
    visualTemplateId: z.string().min(1),
    imageSha256: z.string().min(1),
    proposals: proposalList.superRefine(uniqueOrders)
  }))
}).superRefine((value, ctx) => {
  const seen = new Set<string>();
  value.drawings.forEach((drawing, index) => {
    if (seen.has(drawing.visualTemplateId)) {
      ctx.addIssue({
        code: 'custom', path: ['drawings', index, 'visualTemplateId'],
        message: `duplicate visualTemplateId ${drawing.visualTemplateId} across drawings`
      });
    }
    seen.add(drawing.visualTemplateId);
  });
});
export type BaselinePlacementImport = z.infer<typeof baselinePlacementImportSchema>;
type BaselineProposal = z.infer<typeof baselineProposalSchema>;

export type BaselineImportDrawingOutcome = {
  visualTemplateId: string;
  proposals: number;
  result: 'create' | 'skipped' | 'failed';
  reason?: 'template-missing-or-inactive' | 'fingerprint-unreadable' | 'fingerprint-mismatch' | 'has-decided-proposals' | 'already-exists' | 'apply-error';
};

export type BaselineImportSummary = {
  apply: boolean;
  drawings: BaselineImportDrawingOutcome[];
  created: number;
  replaced: number;
  skipped: number;
  failed: number;
};

export const baselineSourceItemId = (sortOrder: number, version: BaselinePlacementImport['version'] = BASELINE_PLACEMENT_VERSION) => `${version}:${sortOrder}`;

const proposalData = (visualTemplateId: string, runId: string, proposal: BaselineProposal, version: BaselinePlacementImport['version']) => ({
  runId,
  visualTemplateId,
  // sourceItemId is plain text in the schema (no foreign key), so a synthetic id is fine.
  sourceItemId: baselineSourceItemId(proposal.sortOrder, version),
  status: 'PROPOSED' as const,
  sortOrder: proposal.sortOrder,
  measurementLabel: proposal.measurementLabel,
  measurementPoint: null,
  decimalPlaces: MEASUREMENT_DECIMAL_PLACES,
  nominalValue: proposal.nominalValue,
  lowerLimit: proposal.lowerLimit,
  upperLimit: proposal.upperLimit,
  depthMode: proposal.depthMode === 'through' ? 'THROUGH' as const : 'MEASURED' as const,
  valueKind: 'NUMERIC' as const,
  markerXRatio: proposal.markerXRatio,
  markerYRatio: proposal.markerYRatio,
  dimension: {
    // The reason is explanatory text for operators of the import; it is stored under `reason`, not `text`, so the kiosk never shows it.
    reason: proposal.reason, xRatio: proposal.anchorXRatio, yRatio: proposal.anchorYRatio,
    kind: proposal.kind, leader: proposal.leader,
    ...(proposal.processGroups && { processGroups: proposal.processGroups }),
    ...(proposal.calloutTip && { calloutTip: proposal.calloutTip })
  } satisfies Prisma.InputJsonObject,
  candidates: []
});

export const baselineRunKey = (visualTemplateId: string, drawingImageFingerprint: string,
  placementVersion: BaselinePlacementImport['version'] = BASELINE_PLACEMENT_VERSION) => ({
  visualTemplateId, drawingImageFingerprint, analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION, placementVersion
});

async function lockDrawing(tx: Prisma.TransactionClient, id: string) {
  const [row] = await tx.$queryRaw<Array<{ drawingImageRelativePath: string }>>`
    SELECT "drawingImageRelativePath" FROM "PartMeasurementVisualTemplate"
    WHERE "id" = ${id} AND "isActive" = TRUE FOR UPDATE`;
  return row;
}

async function insertRun(tx: Prisma.TransactionClient, key: ReturnType<typeof baselineRunKey>,
  proposals: BaselineProposal[], outlineEvidence?: Prisma.InputJsonObject) {
  const run = await tx.partMeasurementDrawingPlacementRun.create({
    data: {
      ...key, sourceVisualTemplateId: null, sourceTemplateId: null, outlineEvidence,
      rankingMethod: BASELINE_PLACEMENT_RANKING_METHOD, proposalCount: proposals.length, unplacedCount: 0
    },
    select: { id: true }
  });
  if (proposals.length) {
    await tx.partMeasurementDrawingPlacementProposal.createMany({
      data: proposals.map((proposal) => proposalData(key.visualTemplateId, run.id, proposal, key.placementVersion))
    });
  }
  await tx.partMeasurementDrawingBaselineFailure.updateMany({
    where: { ...key, resolvedAt: null }, data: { resolvedAt: new Date(), nextAttemptAt: null }
  });
}

export async function createBaselinePlacementRunIfMissing(
  target: { visualTemplateId: string; drawingImageFingerprint: string; drawingImageRelativePath: string; mapId: string },
  proposals: BaselineProposal[], outlineEvidence: Prisma.InputJsonObject, signal?: AbortSignal
) {
  const { visualTemplateId, drawingImageFingerprint } = target;
  return prisma.$transaction(async (tx) => {
    const visual = await lockDrawing(tx, visualTemplateId);
    if (!visual || visual.drawingImageRelativePath !== target.drawingImageRelativePath) return 'stale' as const;
    const existing = await tx.partMeasurementDrawingPlacementRun.findFirst({
      where: { visualTemplateId, drawingImageFingerprint, rankingMethod: BASELINE_PLACEMENT_RANKING_METHOD },
      select: { id: true }
    });
    if (existing) return 'exists' as const;
    const key = baselineRunKey(visualTemplateId, drawingImageFingerprint);
    const map = await tx.partMeasurementDrawingDimensionMap.findFirst({
      where: { visualTemplateId, drawingImageFingerprint, analysisVersion: key.analysisVersion, id: target.mapId, status: 'COMPLETED' },
      select: { id: true }
    });
    if (!map) return 'stale' as const;
    signal?.throwIfAborted();
    await insertRun(tx, key, proposals, outlineEvidence);
    return 'created' as const;
  });
}

export async function importBaselinePlacementProposals(
  input: BaselinePlacementImport,
  options: { apply: boolean; getFingerprint?: (visualTemplateId: string) => Promise<string> }
): Promise<BaselineImportSummary> {
  const getFingerprint = options.getFingerprint
    ?? ((id: string) => getPartMeasurementDrawingOcrService().getCurrentFingerprint(id));
  const drawings: BaselineImportDrawingOutcome[] = [];
  for (const drawing of input.drawings) {
    const base = { visualTemplateId: drawing.visualTemplateId, proposals: drawing.proposals.length };
    const skip = (reason: NonNullable<BaselineImportDrawingOutcome['reason']>): BaselineImportDrawingOutcome =>
      ({ ...base, result: 'skipped', reason });
    // eslint-disable-next-line no-await-in-loop
    const visual = await prisma.partMeasurementVisualTemplate.findFirst({
      where: { id: drawing.visualTemplateId, isActive: true }, select: { id: true, drawingImageRelativePath: true }
    });
    if (!visual) { drawings.push(skip('template-missing-or-inactive')); continue; }
    let fingerprint: string;
    try {
      // eslint-disable-next-line no-await-in-loop
      fingerprint = await getFingerprint(drawing.visualTemplateId);
    } catch {
      drawings.push(skip('fingerprint-unreadable'));
      continue;
    }
    if (fingerprint !== drawing.imageSha256) { drawings.push(skip('fingerprint-mismatch')); continue; }
    const key = baselineRunKey(drawing.visualTemplateId, fingerprint, input.version);
    const processDrawing = async (tx: Prisma.TransactionClient): Promise<BaselineImportDrawingOutcome> => {
      if (options.apply) {
        const locked = await lockDrawing(tx, drawing.visualTemplateId);
        if (!locked) return skip('template-missing-or-inactive');
        if (locked.drawingImageRelativePath !== visual.drawingImageRelativePath) return skip('fingerprint-mismatch');
      }
      const existing = await tx.partMeasurementDrawingPlacementRun.findMany({
        where: { visualTemplateId: drawing.visualTemplateId, drawingImageFingerprint: fingerprint,
          rankingMethod: BASELINE_PLACEMENT_RANKING_METHOD },
        select: { placementVersion: true, placementFeedback: touchedFeedback, proposals: { where: { decidedAt: { not: null } }, select: { id: true }, take: 1 } }
      });
      if (existing.some((run) => run.placementFeedback?.length || run.proposals.length)) return skip('has-decided-proposals');
      if (existing.some((run) => run.placementVersion === input.version)) return skip('already-exists');
      if (options.apply) await insertRun(tx, key, drawing.proposals);
      return { ...base, result: 'create' };
    };
    let outcome: BaselineImportDrawingOutcome;
    try {
      // eslint-disable-next-line no-await-in-loop
      outcome = await (options.apply ? prisma.$transaction(processDrawing) : processDrawing(prisma));
    } catch {
      outcome = { ...base, result: 'failed', reason: 'apply-error' };
    }
    drawings.push(outcome);
  }
  return {
    apply: options.apply,
    drawings,
    created: drawings.filter((entry) => entry.result === 'create').length,
    replaced: 0,
    skipped: drawings.filter((entry) => entry.result === 'skipped').length,
    failed: drawings.filter((entry) => entry.result === 'failed').length
  };
}
