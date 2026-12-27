import { Prisma, PartMeasurementProcessGroup, type PartMeasurementTemplateItem } from '@prisma/client';

import { env } from '../../config/env.js';
import { baselinePlacementAllowed } from '../../config/env/inspection-drawing-baseline-clients.js';
import { InferenceUnavailableError } from '../inference/ports/multi-image-vision-completion.port.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';

import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION } from './part-measurement-drawing-dimension-map-payload.js';
import { getPartMeasurementDrawingDimensionMapService } from './part-measurement-drawing-dimension-map.service.js';
import { BASELINE_PLACEMENT_RANKING_METHOD, baselineVersionNumber, touchedFeedback } from './part-measurement-drawing-baseline-placement-import.js';
import { getPartMeasurementDrawingOcrService } from './part-measurement-drawing-ocr.service.js';
import {
  chooseSourceSibling,
  placementItemAlreadyExists,
  transferItems,
  type DimensionMap,
  type PlacementExistingItem,
  type PlacementReorder,
  type PlacementSourceItem,
  type PlacementTransferResult
} from './part-measurement-drawing-placement-transfer.js';

import { transferItemsByLayout } from './part-measurement-drawing-placement-layout.js';

import { transferItemsSemantically, unplacedSemanticItems } from './part-measurement-drawing-placement-semantic.js';

import { FINAL_NO_MATCH_METHOD, siblingMatchesSchema, SIBLING_MATCH_VERSION } from './part-measurement-drawing-sibling-match.js';
import { PartMeasurementDrawingSiblingMatchService } from './part-measurement-drawing-sibling-match.service.js';

import { BASELINE_KINDS_BY_PROCESS_GROUP, isBaselineProposalForProcess, rejectForProcess } from './part-measurement-drawing-placement-feedback.js';

export const currentPlacementVersion = (processGroup: PartMeasurementProcessGroup) =>
  processGroup === 'CUTTING' && env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED ? 'layout-v2' :
    env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED ? 'semantic-v1' : 'transfer-v3';
// The process is part of the version so the existing unique run key stays unchanged (expand-only migration).
export const placementVersionFor = (processGroup: PartMeasurementProcessGroup) =>
  `${currentPlacementVersion(processGroup)}:${processGroup}`;
export type PlacementReorderProvider = (
  visualTemplateId: string, source: { sourceVisualTemplateId: string; sourceMap: DimensionMap | null }
) =>
  PlacementReorder | null | Promise<PlacementReorder | null>;

// Like the existing OCR response, this API contract lives in the API package.
export type PartMeasurementDrawingPlacementEditorResult = {
  runId?: string;
  status: 'ready' | 'map-pending' | 'no-sibling';
  sourceDrawingName: string | null;
  proposals: {
    id: string;
    sortOrder: number;
    measurementLabel: string;
    measurementPoint: string | null;
    decimalPlaces: number;
    nominalValue: number;
    lowerLimit: number | null;
    upperLimit: number | null;
    depthMode: 'measured' | 'through';
    valueKind: 'numeric' | 'judgement';
    markerXRatio: number | null;
    markerYRatio: number | null;
    anchorXRatio: number | null;
    anchorYRatio: number | null;
    dimensionText: string | null;
    /** Present only on baseline rows: the marker is drawn at markerX/YRatio and the anchor is the callout tip. */
    markerAtRatio?: true;
    /** Set only when a proposal points at a shape such as a screw; the tip is kept after approval. */
    calloutTipXRatio?: number;
    calloutTipYRatio?: number;
  }[];
  unplaced: {
    id: string;
    measurementLabel: string;
    measurementPoint: string | null;
    decimalPlaces: number;
    nominalValue: number;
    lowerLimit: number | null;
    upperLimit: number | null;
    depthMode: 'measured' | 'through';
    valueKind: 'numeric' | 'judgement';
    reason: 'no-candidate';
  }[];
};

const runInclude = {
  sourceVisualTemplate: { select: { name: true } },
  proposals: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }
} satisfies Prisma.PartMeasurementDrawingPlacementRunInclude;
type PlacementRun = Prisma.PartMeasurementDrawingPlacementRunGetPayload<{ include: typeof runInclude }>;

async function selectBaselineRun(visualTemplateId: string, drawingImageFingerprint: string) {
  const runs = await prisma.partMeasurementDrawingPlacementRun.findMany({
    where: { visualTemplateId, drawingImageFingerprint, rankingMethod: BASELINE_PLACEMENT_RANKING_METHOD },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    include: { ...runInclude, placementFeedback: touchedFeedback }
  });
  const decided = runs.filter((run) => run.placementFeedback?.length || run.proposals.some((p) => p.decidedAt != null));
  const candidates = decided.length ? decided : runs;
  // The sort is stable, so equal versions keep the newest-first order.
  return [...candidates].sort((a, b) => baselineVersionNumber(b.placementVersion) - baselineVersionNumber(a.placementVersion))[0];
}

type EnsureRunResult = { status: 'map-pending'; run: null } | { status: 'ready' | 'no-sibling'; run: PlacementRun };
const runResult = (run: PlacementRun): EnsureRunResult => ({
  status: run.sourceTemplateId === null ? 'no-sibling' : 'ready',
  run
});
const numeric = (value: Prisma.Decimal | null): number | null => value === null ? null : value.toNumber();
const log = logger.child({ component: 'partMeasurementDrawingPlacement' });
type EditorProposal = PartMeasurementDrawingPlacementEditorResult['proposals'][number];

function sourceItems(items: PartMeasurementTemplateItem[]): PlacementSourceItem[] {
  return items.flatMap((item) => {
    if (item.markerXRatio === null || item.markerYRatio === null) return [];
    if (item.nominalValue === null && item.valueKind !== 'JUDGEMENT' && item.depthMode !== 'THROUGH') return [];
    return [{
      id: item.id,
      sortOrder: item.sortOrder,
      measurementLabel: item.measurementLabel,
      measurementPoint: item.measurementPoint,
      nominalValue: numeric(item.nominalValue),
      lowerLimit: numeric(item.lowerLimit),
      upperLimit: numeric(item.upperLimit),
      depthMode: item.depthMode,
      valueKind: item.valueKind,
      markerXRatio: item.markerXRatio.toNumber(),
      markerYRatio: item.markerYRatio.toNumber(),
      calloutTipXRatio: numeric(item.calloutTipXRatio),
      calloutTipYRatio: numeric(item.calloutTipYRatio)
    }];
  });
}

type PlacementProposalRow = PlacementRun['proposals'][number];
function toEditorProposal(row: PlacementProposalRow): EditorProposal {
  return {
    id: row.id, sortOrder: row.sortOrder, measurementLabel: row.measurementLabel,
    measurementPoint: row.measurementPoint, decimalPlaces: row.decimalPlaces,
    nominalValue: row.nominalValue.toNumber(), lowerLimit: numeric(row.lowerLimit), upperLimit: numeric(row.upperLimit),
    depthMode: row.depthMode === 'THROUGH' ? 'through' : 'measured',
    valueKind: row.valueKind === 'JUDGEMENT' ? 'judgement' : 'numeric',
    markerXRatio: numeric(row.markerXRatio), markerYRatio: numeric(row.markerYRatio),
    anchorXRatio: row.dimension && typeof row.dimension === 'object' && 'xRatio' in row.dimension &&
      typeof row.dimension.xRatio === 'number' ? row.dimension.xRatio : null,
    anchorYRatio: row.dimension && typeof row.dimension === 'object' && 'yRatio' in row.dimension &&
      typeof row.dimension.yRatio === 'number' ? row.dimension.yRatio : null,
    dimensionText: row.dimension && typeof row.dimension === 'object' && 'text' in row.dimension &&
      typeof row.dimension.text === 'string' ? row.dimension.text : null
  };
}

const baselineCalloutTip = ({ dimension }: PlacementProposalRow): { calloutTipXRatio?: number; calloutTipYRatio?: number } => {
  const tip = dimension !== null && typeof dimension === 'object' && 'calloutTip' in dimension ? dimension.calloutTip : null;
  if (!Array.isArray(tip) || tip.length !== 2) return {};
  const [x, y] = tip;
  return typeof x === 'number' && typeof y === 'number' ? { calloutTipXRatio: x, calloutTipYRatio: y } : {};
};

/** The editor saves a geometric tolerance as its nominal value; baseline-v1 stored 0 there, which would be saved as a 0-0 range. */
const baselineNominal = ({ dimension, nominalValue, upperLimit }: PlacementProposalRow): number =>
  (dimension !== null && typeof dimension === 'object' && 'kind' in dimension && dimension.kind === '幾何公差' && upperLimit
    ? upperLimit : nominalValue).toNumber();

/** Twin baseline proposals (same label and nominal in different views) stay separate when their markers are farther apart than this (ratio units). */
export const BASELINE_TWIN_NEAR_DISTANCE = 0.06;

export type BaselineExistingItem = PlacementExistingItem & { origin?: { proposalId: string | null }; markerXRatio: number | null; markerYRatio: number | null };

/** True when an existing item with the same label and nominal sits near the proposal's marker or anchor; items without a marker count as near. */
export function baselineItemAlreadyExists(
  proposal: { id?: string; depthMode?: 'measured' | 'through'; measurementLabel: string; nominalValue: number; markerXRatio: number | null; markerYRatio: number | null; anchorXRatio: number | null; anchorYRatio: number | null },
  existing: readonly BaselineExistingItem[]
): boolean {
  return existing.some((item) => {
    if (item.origin) return item.origin.proposalId === proposal.id;
    if (item.measurementLabel !== proposal.measurementLabel) return false;
    // A saved through point may have no nominal, while the proposal column stores zero.
    const bothThrough = proposal.depthMode === 'through' && item.depthMode === 'THROUGH';
    if (!bothThrough && item.nominalValue !== proposal.nominalValue) return false;
    if (item.markerXRatio === null || item.markerYRatio === null) return true;
    const near = (x: number | null, y: number | null) =>
      x !== null && y !== null && Math.hypot(item.markerXRatio! - x, item.markerYRatio! - y) <= BASELINE_TWIN_NEAR_DISTANCE;
    return near(proposal.markerXRatio, proposal.markerYRatio) || near(proposal.anchorXRatio, proposal.anchorYRatio);
  });
}

export class PartMeasurementDrawingPlacementService {
  constructor(
    private readonly drawingOcrService = getPartMeasurementDrawingOcrService(),
    private readonly dimensionMapService = getPartMeasurementDrawingDimensionMapService(),
    private readonly siblingMatchService = new PartMeasurementDrawingSiblingMatchService()
  ) {}

  async ensureRun(visualTemplateId: string, options: {
    processGroup: PartMeasurementProcessGroup; reorder?: PlacementReorder; reorderProvider?: PlacementReorderProvider | null;
    allowInference?: boolean;
  }): Promise<EnsureRunResult> {
    const layout = currentPlacementVersion(options.processGroup) === 'layout-v2';
    const semantic = !layout && env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED;
    const { drawingImageFingerprint } = await this.drawingOcrService.getCurrentStatus(visualTemplateId);
    const targetMap = await this.dimensionMapService.getCompletedPayload(visualTemplateId, drawingImageFingerprint);
    if (!targetMap) return { status: 'map-pending', run: null };
    const match = await prisma.partMeasurementDrawingSiblingMatch.findUnique({ where: {
      visualTemplateId_drawingImageFingerprint_matchVersion: {
        visualTemplateId, drawingImageFingerprint, matchVersion: SIBLING_MATCH_VERSION
      }
    } });
    if (!match || match.status === 'PENDING') return { status: 'map-pending', run: null };
    const key = {
      visualTemplateId,
      drawingImageFingerprint,
      analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION,
      placementVersion: placementVersionFor(options.processGroup)
    };
    const where = { visualTemplateId_drawingImageFingerprint_analysisVersion_placementVersion: key };
    const existingRun = await prisma.partMeasurementDrawingPlacementRun.findUnique({ where, include: runInclude });
    const retryLegacyFailure = semantic && options.allowInference !== false && existingRun && ['semantic-failed', 'semantic-failed-chunked'].includes(existingRun.rankingMethod)
      && existingRun.proposals.every((proposal) => proposal.decidedAt === null);
    if (existingRun && !retryLegacyFailure) return runResult(existingRun);
    const target = await prisma.partMeasurementVisualTemplate.findUnique({ where: { id: visualTemplateId } });
    if (!target) throw new ApiError(404, '図面テンプレートが見つかりません。');
    const siblings = match.status === 'MATCHED' ? siblingMatchesSchema.parse(match.siblings) : [];
    const visuals = siblings.length ? await prisma.partMeasurementVisualTemplate.findMany({
      where: { id: { in: siblings.map((sibling) => sibling.visualTemplateId) }, isActive: true },
      select: { id: true, name: true, drawingImageRelativePath: true }
    }) : [];
    const siblingVisuals = siblings.flatMap((sibling) => visuals.filter((visual) => visual.id === sibling.visualTemplateId));
    const templates = siblingVisuals.length ? await prisma.partMeasurementTemplate.findMany({
      where: { visualTemplateId: { in: siblingVisuals.map((visual) => visual.id) }, isActive: true,
        processGroup: options.processGroup, items: { some: { markerXRatio: { not: null }, markerYRatio: { not: null } } } },
      include: { items: { orderBy: { sortOrder: 'asc' } } },
      orderBy: { id: 'asc' }
    }) : [];
    let source = layout ? null : chooseSourceSibling({
      target, targetMap, semantic,
      siblings: siblingVisuals.map((visual) => ({
        ...visual, isActive: true,
        templates: templates.filter((template) => template.visualTemplateId === visual.id)
          .map((template) => ({ ...template, items: sourceItems(template.items) }))
      }))
    });
    let transfers: PlacementTransferResult[] = [];
    if (layout) {
      const existingItems = await this.existingItems(visualTemplateId, options.processGroup);
      const candidates = siblingVisuals.filter((visual) => visual.id !== target.id).flatMap((sibling) =>
        templates.filter((template) => template.visualTemplateId === sibling.id)
          .map((template) => ({ sibling: { ...sibling, isActive: true, templates: [] },
            template: { ...template, items: sourceItems(template.items) } }))
          .filter(({ template }) => template.items.length > 0));
      source = null;
      let bestCount = 0;
      for (const candidate of candidates) {
        // eslint-disable-next-line no-await-in-loop
        const status = await this.drawingOcrService.getCurrentStatus(candidate.sibling.id);
        // eslint-disable-next-line no-await-in-loop
        const sourceMap = await this.dimensionMapService.getCompletedPayload(candidate.sibling.id, status.drawingImageFingerprint);
        const results = transferItemsByLayout({ targetMap, sourceMap, sourceItems: candidate.template.items, existingItems });
        const count = results.filter((entry) => entry.status === 'PROPOSED').length;
        if (!source || count > bestCount || (count > 0 && count === bestCount &&
          candidate.template.updatedAt.getTime() > source.template.updatedAt.getTime())) {
          source = candidate;
          bestCount = count;
          transfers = results;
        }
      }
    }
    // Semantic transfer takes minutes on the business LLM, so only the nightly backfill creates those runs.
    if (semantic && source && options.allowInference === false) return { status: 'map-pending', run: null };
    let rankingMethod = layout ? (source ? 'layout' : 'none') : semantic ? (source ? 'semantic' : 'none') : 'position';
    if (source && !layout) {
      const selectedSource = source;
      const existingItems = await this.existingItems(visualTemplateId, options.processGroup);
      const transfer = async () => {
        const status = await this.drawingOcrService.getCurrentStatus(selectedSource.sibling.id);
        const sourceMap = await this.dimensionMapService.getCompletedPayload(selectedSource.sibling.id, status.drawingImageFingerprint);
        if (semantic) return transferItemsSemantically({
          sourceDrawingPath: siblingVisuals.find((visual) => visual.id === selectedSource.sibling.id)!.drawingImageRelativePath,
          targetDrawingPath: target.drawingImageRelativePath,
          targetMap, sourceMap, sourceItems: selectedSource.template.items, existingItems
        });
        const reorder = options.reorder ?? await options.reorderProvider?.(visualTemplateId, {
          sourceVisualTemplateId: selectedSource.sibling.id, sourceMap
        });
        rankingMethod = reorder ? 'jev' : 'position';
        return transferItems({ targetMap, sourceMap, sourceItems: selectedSource.template.items, existingItems, reorder: reorder ?? undefined });
      };
      try {
        transfers = await transfer();
      } catch (error) {
        // Streaming failures are terminal; only undecided pre-stream failures receive one guarded retry.
        if (!semantic || error instanceof InferenceDeferredError || error instanceof InferenceUnavailableError) throw error;
        rankingMethod = 'semantic-failed-stream';
        transfers = unplacedSemanticItems(selectedSource.template.items);
        log.warn({ err: error, visualTemplateId, sourceVisualTemplateId: selectedSource.sibling.id }, 'drawing semantic placement failed');
      }
    }
    const originalItems = new Map(templates.flatMap((template) => template.items).map((item) => [item.id, item]));
    try {
      // Nested creation is one transaction, including the unique run key and all its proposals.
      const run = await prisma.$transaction(async (tx) => {
        if (retryLegacyFailure) {
          // Lock proposals before rechecking so a concurrent decision cannot be deleted.
          await tx.$queryRaw`SELECT "id" FROM "PartMeasurementDrawingPlacementProposal"
            WHERE "runId" = ${existingRun!.id} FOR UPDATE`;
          // Recheck decisions atomically: a decision or a concurrent replacement must keep its run.
          const deleted = await tx.partMeasurementDrawingPlacementRun.deleteMany({ where: {
            id: existingRun!.id, rankingMethod: { in: ['semantic-failed', 'semantic-failed-chunked'] }, proposals: { none: { decidedAt: { not: null } } }
          } });
          if (deleted.count === 0) {
            const current = await tx.partMeasurementDrawingPlacementRun.findUnique({ where, include: runInclude });
            if (current) return current;
          }
        }
        return tx.partMeasurementDrawingPlacementRun.create({
          data: {
            ...key,
            sourceVisualTemplateId: source?.sibling.id ?? null,
            sourceTemplateId: source?.template.id ?? null,
            rankingMethod,
            proposalCount: transfers.filter((entry) => entry.status === 'PROPOSED').length,
            unplacedCount: transfers.filter((entry) => entry.status === 'UNPLACED').length,
            proposals: { create: transfers.map((entry) => {
              const original = originalItems.get(entry.item.id)!;
              const { measurementPoint, measurementLabel } = original;
              const oldDepth = entry.item.nominalValue;
              const newDepth = entry.nominalValue;
              let updatedPoint = measurementPoint;
              if (semantic && measurementLabel === 'ネジ穴深さ' && measurementPoint.startsWith(`${measurementLabel} `)) {
                let supplement = measurementPoint.slice(measurementLabel.length);
                if (oldDepth !== null && newDepth !== null && oldDepth !== newDepth) {
                  supplement = supplement.replace(
                    /(深(?:[さサ])?\s*)([0-9]+(?:[.,][0-9]+)?)/g,
                    (match, prefix: string, depth: string) => Number(depth.replace(',', '.')) === oldDepth
                      ? `${prefix}${newDepth}` : match
                  );
                }
                const call = entry.dimension?.kind === 'thread'
                  ? entry.dimension.text.normalize('NFKC').match(/\bM\s*(\d+(?:[.,]\d+)?)(?![\d.,])/u)?.[1]
                  : undefined;
                if (call) {
                  supplement = supplement.replace(
                    /^(\s+(?:(?:正面|背面|両面)\s+)?)M\d+(?:\.\d+)?(?=\s|$)/u,
                    (_match, prefix: string) => `${prefix}M${call.replace(',', '.')}`
                  );
                }
                updatedPoint = measurementLabel + supplement;
              }
              return {
                visualTemplateId,
                sourceItemId: entry.item.id,
                status: entry.status,
                sortOrder: entry.item.sortOrder,
                measurementLabel: entry.item.measurementLabel,
                measurementPoint: updatedPoint,
                decimalPlaces: original.decimalPlaces,
                // The proposal column requires a number; the point's mode still controls saving without a nominal.
                nominalValue: (semantic || layout ? entry.nominalValue : original.nominalValue) ?? 0,
                lowerLimit: (semantic || layout || entry.lowerLimit !== entry.item.lowerLimit) ? entry.lowerLimit : original.lowerLimit,
                upperLimit: (semantic || layout || entry.upperLimit !== entry.item.upperLimit) ? entry.upperLimit : original.upperLimit,
                depthMode: entry.item.depthMode,
                valueKind: entry.item.valueKind,
                markerXRatio: entry.markerXRatio,
                markerYRatio: entry.markerYRatio,
                dimension: entry.dimension ?? Prisma.DbNull,
                candidates: entry.candidates
              };
            }) }
          },
          include: runInclude
        });
      });
      return runResult(run);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const winner = await prisma.partMeasurementDrawingPlacementRun.findUnique({ where, include: runInclude });
        if (winner) return runResult(winner);
      }
      throw error;
    }
  }

  private async existingItems(visualTemplateId: string, processGroup: PartMeasurementProcessGroup): Promise<PlacementExistingItem[]> {
    const items = await prisma.partMeasurementTemplateItem.findMany({
      where: { template: { visualTemplateId, isActive: true, processGroup } },
      select: { measurementLabel: true, nominalValue: true, measurementPoint: true, depthMode: true, valueKind: true }
    });
    return items.map((item) => ({ ...item, nominalValue: numeric(item.nominalValue) }));
  }

  private async baselineExistingItems(visualTemplateId: string, processGroup: PartMeasurementProcessGroup): Promise<BaselineExistingItem[]> {
    const items = await prisma.partMeasurementTemplateItem.findMany({
      where: { template: { visualTemplateId, isActive: true, processGroup } },
      select: { measurementLabel: true, nominalValue: true, depthMode: true, markerXRatio: true, markerYRatio: true,
        placementFeedback: { where: { action: 'SAVED' }, select: { proposalId: true } } }
    });
    return items.map((item) => ({
      origin: item.placementFeedback?.[0],
      measurementLabel: item.measurementLabel, nominalValue: numeric(item.nominalValue), depthMode: item.depthMode,
      markerXRatio: item.markerXRatio == null ? null : item.markerXRatio.toNumber(),
      markerYRatio: item.markerYRatio == null ? null : item.markerYRatio.toNumber()
    }));
  }

  private baselineAllowed(clientIdentifiers: readonly string[] | undefined): boolean {
    return baselinePlacementAllowed(env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS, clientIdentifiers);
  }

  /** Precomputed baseline proposals. Never creates a run and never triggers inference. */
  private async listBaseline(visualTemplateId: string, processGroup: PartMeasurementProcessGroup): Promise<{ result: PartMeasurementDrawingPlacementEditorResult; touched: boolean } | null> {
    const drawingImageFingerprint = await this.drawingOcrService.getCurrentFingerprint(visualTemplateId);
    const run = await selectBaselineRun(visualTemplateId, drawingImageFingerprint);
    if (!run) return null;
    if (!BASELINE_KINDS_BY_PROCESS_GROUP[processGroup]) return null;
    const existingItems = await this.baselineExistingItems(visualTemplateId, processGroup);
    const proposals = run.proposals
      .filter(({ status, dimension }) =>
        (status === 'PROPOSED' || status === 'APPROVED') &&
        isBaselineProposalForProcess(dimension, processGroup) &&
        !(dimension !== null && typeof dimension === 'object' && 'rejectedProcessGroups' in dimension &&
          Array.isArray(dimension.rejectedProcessGroups) && dimension.rejectedProcessGroups.includes(processGroup))
      )
      .map((row) => ({ ...toEditorProposal(row), ...baselineCalloutTip(row), nominalValue: baselineNominal(row), markerAtRatio: true as const }))
      .filter((row) => !baselineItemAlreadyExists(row, existingItems));
    return {
      result: { runId: run.id, status: 'ready', sourceDrawingName: null, proposals, unplaced: [] },
      touched: Boolean(run.placementFeedback?.some((row) => row.processGroup === processGroup))
    };
  }

  async listForEditor(visualTemplateId: string, processGroup: PartMeasurementProcessGroup, options: {
    clientIdentifiers?: readonly string[];
  } = {}): Promise<PartMeasurementDrawingPlacementEditorResult> {
    const baseline = this.baselineAllowed(options.clientIdentifiers)
      ? await this.listBaseline(visualTemplateId, processGroup) : null;
    if (!baseline) return this.listSibling(visualTemplateId, processGroup);
    if (baseline.result.proposals.length || baseline.touched) return baseline.result;
    // An empty, untouched baseline must not hide a sibling's proposals; without any, keep the run for manual points.
    const sibling = await this.listSibling(visualTemplateId, processGroup);
    return sibling.proposals.length || sibling.unplaced.length ? sibling : baseline.result;
  }

  private async listSibling(visualTemplateId: string, processGroup: PartMeasurementProcessGroup): Promise<PartMeasurementDrawingPlacementEditorResult> {
    const result = await this.ensureRun(visualTemplateId, { processGroup, allowInference: false });
    if (!result.run) return { status: result.status, sourceDrawingName: null, proposals: [], unplaced: [] };
    const existingItems = await this.existingItems(visualTemplateId, processGroup);
    const remaining = result.run.proposals.filter((row) => (row.status === 'PROPOSED' || row.status === 'UNPLACED') &&
      !placementItemAlreadyExists({
        ...row,
        // The proposal column stores zero when the original OK/NG or through point has no nominal.
        nominalValue: (row.valueKind === 'JUDGEMENT' || row.depthMode === 'THROUGH') && row.nominalValue.isZero()
          ? null : row.nominalValue.toNumber()
      }, existingItems));
    return {
      status: result.status,
      sourceDrawingName: result.run.sourceVisualTemplate?.name ?? null,
      proposals: remaining.filter((row) => row.status === 'PROPOSED').map(toEditorProposal),
      unplaced: remaining.filter((row) => row.status === 'UNPLACED').map((row) => ({
        id: row.id, measurementLabel: row.measurementLabel,
        measurementPoint: row.measurementPoint, decimalPlaces: row.decimalPlaces,
        nominalValue: row.nominalValue.toNumber(), lowerLimit: numeric(row.lowerLimit), upperLimit: numeric(row.upperLimit),
        depthMode: row.depthMode === 'THROUGH' ? 'through' : 'measured',
        valueKind: row.valueKind === 'JUDGEMENT' ? 'judgement' : 'numeric', reason: 'no-candidate'
      }))
    };
  }

  async recordDecisions(visualTemplateId: string, input: {
    approvedIds: string[]; rejectedIds: string[];
    approvedPositions?: Array<{ id: string; xRatio: number; yRatio: number }>;
    processGroup?: PartMeasurementProcessGroup;
  }): Promise<{ updated: number }> {
    const decidedAt = new Date();
    const { processGroup } = input;
    // Approval wins if a caller supplies an ID in both lists.
    return prisma.$transaction(async (tx) => {
      const positions = new Map((input.approvedPositions ?? [])
        .filter((position) => input.approvedIds.includes(position.id))
        .map((position) => [position.id, position]));
      let positionedCount = 0;
      for (const [id, position] of positions) {
        // eslint-disable-next-line no-await-in-loop
        const result = await tx.partMeasurementDrawingPlacementProposal.updateMany({
          where: { visualTemplateId, id: { in: [id] }, status: 'PROPOSED' },
          data: {
            status: 'APPROVED', decidedAt,
            decidedMarkerXRatio: position.xRatio,
            decidedMarkerYRatio: position.yRatio
          }
        });
        positionedCount += result.count;
      }
      const approved = await tx.partMeasurementDrawingPlacementProposal.updateMany({
        where: { visualTemplateId, id: { in: input.approvedIds }, status: 'PROPOSED' },
        data: { status: 'APPROVED', decidedAt }
      });
      let processRejectedCount = 0;
      const processRejectedIds = processGroup ? input.rejectedIds.filter((id) => !input.approvedIds.includes(id)) : [];
      if (processGroup && processRejectedIds.length > 0) {
        // Lock before reading dimension so concurrent decisions preserve both process groups.
        const rows = await tx.$queryRaw<Array<{ id: string; dimension: Prisma.JsonValue }>>`
          SELECT p."id", p."dimension"
          FROM "PartMeasurementDrawingPlacementProposal" p
          JOIN "PartMeasurementDrawingPlacementRun" r ON r."id" = p."runId"
          WHERE p."visualTemplateId" = ${visualTemplateId}
            AND p."id" IN (${Prisma.join(processRejectedIds)})
            AND p."status" IN ('PROPOSED', 'APPROVED')
            AND r."rankingMethod" = ${BASELINE_PLACEMENT_RANKING_METHOD}
          ORDER BY p."id"
          FOR UPDATE OF p
        `;
        for (const row of rows) {
          // eslint-disable-next-line no-await-in-loop
          await rejectForProcess(tx, row, processGroup, decidedAt);
        }
        processRejectedCount = rows.length;
      }
      const rejected = await tx.partMeasurementDrawingPlacementProposal.updateMany({
        where: {
          visualTemplateId, id: { in: input.rejectedIds }, status: 'PROPOSED',
          ...(processGroup && { run: { rankingMethod: { not: BASELINE_PLACEMENT_RANKING_METHOD } } })
        },
        data: { status: 'REJECTED', decidedAt }
      });
      return { updated: positionedCount + approved.count + rejected.count + processRejectedCount };
    });
  }

  async backfill(limit: number, reorderProvider: PlacementReorderProvider | null = null) {
    const batchLimit = Math.max(1, Math.min(1000, Math.trunc(limit) || 1));
    const latestMaps = Prisma.sql`
      SELECT vt."id", m."drawingImageFingerprint", m."createdAt"
      FROM "PartMeasurementVisualTemplate" vt
      JOIN LATERAL (
        SELECT * FROM "PartMeasurementDrawingDimensionMap" m
        WHERE m."visualTemplateId" = vt."id" AND m."analysisVersion" = ${PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION}
        ORDER BY m."createdAt" DESC, m."id" ASC LIMIT 1
      ) m ON m."status" = 'COMPLETED'::"PartMeasurementDrawingDimensionMapStatus"
      WHERE vt."isActive" = TRUE
    `;
    const targets = await prisma.$queryRaw<Array<{ id: string }>>`
      WITH maps AS (${latestMaps})
      SELECT m."id" FROM maps m
      LEFT JOIN "PartMeasurementDrawingSiblingMatch" s ON s."visualTemplateId" = m."id"
        AND s."drawingImageFingerprint" = m."drawingImageFingerprint" AND s."matchVersion" = ${SIBLING_MATCH_VERSION}
      WHERE s."id" IS NULL OR s."status" = 'PENDING'::"PartMeasurementDrawingSiblingMatchStatus"
        OR (s."status" = 'NO_MATCH' AND s."siblings" = '[]'::jsonb AND s."lastError" IS NULL
          AND s."method" <> ${FINAL_NO_MATCH_METHOD})
      ORDER BY (s."id" IS NULL) ASC, COALESCE(s."updatedAt", m."createdAt") ASC, m."id" ASC LIMIT ${batchLimit}
    `;
    const counts = { scanned: targets.length, matched: 0, noMatch: 0, deferred: 0, jev: 0,
      ready: 0, noSibling: 0, mapPending: 0, failed: 0 };
    for (const target of targets) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const match = await this.siblingMatchService.match(target.id);
        if (!match) counts.mapPending++;
        else if (match.status === 'PENDING') counts.deferred++;
        else if (match.status === 'MATCHED') counts.matched++;
        else counts.noMatch++;
        if (match?.method === 'jev-vision') counts.jev++;
      } catch (error) {
        counts.failed++;
        log.warn({ err: error, visualTemplateId: target.id }, 'drawing sibling match failed');
      }
    }
    const placementVersions = Prisma.join(Object.values(PartMeasurementProcessGroup).map((group) =>
      Prisma.sql`(${group}::"PartMeasurementProcessGroup", ${placementVersionFor(group)}::text)`));
    const rows = await prisma.$queryRaw<Array<{ id: string; processGroup: PartMeasurementProcessGroup }>>`
      WITH maps AS (${latestMaps})
      SELECT m."id", p."processGroup" FROM maps m
      JOIN "PartMeasurementDrawingSiblingMatch" s ON s."visualTemplateId" = m."id"
        AND s."drawingImageFingerprint" = m."drawingImageFingerprint" AND s."matchVersion" = ${SIBLING_MATCH_VERSION}
      CROSS JOIN LATERAL (
        SELECT 'CUTTING'::"PartMeasurementProcessGroup" AS "processGroup" WHERE s."status" = 'NO_MATCH'
        UNION
        SELECT t."processGroup" FROM jsonb_array_elements(s."siblings") sibling
        JOIN "PartMeasurementVisualTemplate" v ON v."id" = sibling->>'visualTemplateId' AND v."isActive" = TRUE
        JOIN "PartMeasurementTemplate" t ON t."visualTemplateId" = v."id" AND t."isActive" = TRUE
        WHERE s."status" = 'MATCHED'
      ) p
      JOIN (VALUES ${placementVersions}) versions("processGroup", "placementVersion") ON versions."processGroup" = p."processGroup"
      WHERE NOT EXISTS (
        SELECT 1 FROM "PartMeasurementDrawingPlacementRun" r WHERE r."visualTemplateId" = m."id"
          AND r."drawingImageFingerprint" = m."drawingImageFingerprint"
          AND r."analysisVersion" = ${PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION}
          AND r."placementVersion" = versions."placementVersion"
          AND (r."rankingMethod" NOT IN ('semantic-failed', 'semantic-failed-chunked') OR EXISTS (
            SELECT 1 FROM "PartMeasurementDrawingPlacementProposal" proposal
            WHERE proposal."runId" = r."id" AND proposal."decidedAt" IS NOT NULL
          ))
      )
      ORDER BY m."createdAt" ASC, m."id" ASC, p."processGroup" ASC LIMIT ${batchLimit}
    `;
    for (const row of rows) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const result = await this.ensureRun(row.id, { processGroup: row.processGroup, reorderProvider });
        if (result.status === 'ready') counts.ready++;
        else if (result.status === 'no-sibling') counts.noSibling++;
        else counts.mapPending++;
      } catch (error) {
        if (currentPlacementVersion(row.processGroup) === 'semantic-v1' && (error instanceof InferenceDeferredError || error instanceof InferenceUnavailableError)) {
          counts.deferred++;
          break;
        }
        counts.failed++;
        log.warn({ err: error, visualTemplateId: row.id }, 'drawing placement backfill failed');
      }
    }
    return counts;
  }
}

let instance: PartMeasurementDrawingPlacementService | null = null;
export function getPartMeasurementDrawingPlacementService(): PartMeasurementDrawingPlacementService {
  if (!instance) instance = new PartMeasurementDrawingPlacementService();
  return instance;
}
