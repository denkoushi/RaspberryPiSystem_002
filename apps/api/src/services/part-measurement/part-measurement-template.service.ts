import { randomUUID } from 'node:crypto';

import { Prisma } from '@prisma/client';
import type { PartMeasurementProcessGroup, PartMeasurementTemplateScope, SelfInspectionMode } from '@prisma/client';
import { extractInspectionDrawingAsciiDigits, isInspectionDrawingGaugeLabel } from '@raspi-system/shared-types';

import { PartMeasurementDrawingStorage } from '../../lib/part-measurement-drawing-storage.js';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { isSerializationFailure } from '../../lib/serialization-failure.js';
import {
  PART_MEASUREMENT_FHINMEI_CANDIDATE_MIN_LEN,
  PART_MEASUREMENT_FHINMEI_ONLY_BUCKET_FHINCD,
  PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD
} from './part-measurement-constants.js';
import { normalizePartMeasurementResourceCd as normalizeResourceCd } from './part-measurement-resource-cd.js';
import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';
import { templateSupportsInspectionDrawing } from './part-measurement-inspection-drawing-policy.js';
import { hasLeftSiblingGroup, prepareStandaloneInspectionDrawingSource } from './inspection-drawing-standalone-group.js';
import {
  assertNumericOnlyMeasurementTemplate,
  assertOperableProductionPartMeasurementTemplate,
  isInspectionDrawingEvaluationTemplate,
  productionPartMeasurementTemplateWhere
} from './part-measurement-template-guards.js';
import { normalizeFhincd } from './template-candidate-rules.js';
import {
  existsActiveProductionThreeKeyTemplate,
  fkojunWhere,
  normalizeFkojun,
  threeKeyFhincdEqualsFilter
} from './production-three-key-template-read.js';
import {
  resolveReviseSelfInspectionFields,
  resolveTemplateFixedCount,
  validateSelfInspectionConfigFromDb
} from './self-inspection-config.js';
import {
  acquireThreeKeyLineageTransactionLock,
  isProductionThreeKeyLineage
} from './part-measurement-template-lineage-lock.js';
import { deleteUnreferencedVisualTemplate, lockActiveVisualTemplateForBindingInTransaction } from './part-measurement-visual-template.service.js';
import { recordPlacementSave } from './part-measurement-drawing-placement-feedback.js';
import {
  assertActiveSource, drawingTemplateInclude, preparePlacementSave, resolvePreviousTemplateId,
  type PlacementFeedback, type PlacementSave, type TemplateItemInput
} from './part-measurement-template-placement-save.js';

export type { TemplateItemInput } from './part-measurement-template-placement-save.js';

function isPipeThreadJudgementItem(item: TemplateItemInput): boolean {
  return item.measurementLabel.trim() === 'ネジ穴深さ' && item.measurementPoint.split(/\s+/).includes('管用');
}

export function normalizeTemplateItemValueKind(item: TemplateItemInput): 'NUMERIC' | 'JUDGEMENT' {
  const valueKind = item.valueKind === 'judgement' ? 'JUDGEMENT' : 'NUMERIC';
  if (valueKind === 'JUDGEMENT') {
    const isPipeThread = isPipeThreadJudgementItem(item);
    if (!isPipeThread && !isInspectionDrawingGaugeLabel(item.measurementLabel)) {
      throw new ApiError(400, 'OK/NG判定は「ネジ穴深さ / 管用」「穴径」「内径」に設定できます');
    }
    if (item.depthMode === 'through') {
      throw new ApiError(400, 'OK/NG判定には通しを設定できません');
    }
    if (isPipeThread && (item.nominalValue != null || item.lowerLimit != null || item.upperLimit != null)) {
      throw new ApiError(400, '管用ネジのOK/NG判定には基準値・公差を設定できません');
    }
  }
  return valueKind;
}

function optionalDecimal(value: number | null | undefined): Prisma.Decimal | null {
  if (value === null || value === undefined) return null;
  if (!Number.isFinite(value)) return null;
  return new Prisma.Decimal(String(value));
}

function clampRatio(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

function appendFkojunFilter(
  where: Prisma.PartMeasurementTemplateWhereInput,
  fkojun: string
): void {
  const existingAnd = where.AND == null
    ? []
    : Array.isArray(where.AND)
      ? where.AND
      : [where.AND];
  where.AND = [...existingAnd, fkojunWhere(fkojun)];
}

function lineageFhincdWhere(
  templateScope: PartMeasurementTemplateScope,
  processGroup: PartMeasurementProcessGroup,
  fhincd: string
): string | Prisma.StringFilter {
  return isProductionThreeKeyLineage(templateScope, processGroup)
    ? threeKeyFhincdEqualsFilter(fhincd)
    : fhincd;
}

function storageFhincdForLineage(
  templateScope: PartMeasurementTemplateScope,
  processGroup: PartMeasurementProcessGroup,
  fhincd: string
): string {
  return isProductionThreeKeyLineage(templateScope, processGroup) ? normalizeFhincd(fhincd) : fhincd;
}

function buildInspectionDrawingEvaluationTemplateName(
  baseName: string,
  referenceFhincd: string,
  referenceResourceCd: string,
  referenceProcessGroup: PartMeasurementProcessGroup
): string {
  const suffix = `[eval ${referenceFhincd}/${referenceResourceCd}/${referenceProcessGroup}]`;
  const maxBaseLen = Math.max(1, 200 - suffix.length - 1);
  const clippedBase = baseName.trim().slice(0, maxBaseLen);
  return `${clippedBase} ${suffix}`.slice(0, 200);
}

type ResolvedLineage = {
  templateScope: PartMeasurementTemplateScope;
  fhincd: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  fkojun?: string;
  candidateFhinmei: string | null;
};

type InsertNextTemplateVersionOptions = {
  /** createTemplateVersion 等で同一 tx 内に既に lineage lock を取得済みのとき true */
  lineageLockHeld?: boolean;
};

type TemplateWithSiblingResourceCds<T> = T & { siblingGroupActiveResourceCds?: string[] };

const ACTIVE_PRODUCTION_THREE_KEY_EXISTS_MESSAGE =
  '同一品番・工程・資源CDの有効テンプレートが既にあります。改版する場合は既存テンプレを編集してください。';

async function assertNoActiveProductionThreeKeyTemplateInTransaction(
  tx: Prisma.TransactionClient,
  fhincd: string,
  processGroup: PartMeasurementProcessGroup,
  resourceCd: string,
  fkojun = ''
): Promise<void> {
  const existingActive = await tx.partMeasurementTemplate.findFirst({
    where: {
      fhincd: threeKeyFhincdEqualsFilter(fhincd),
      processGroup,
      resourceCd,
      AND: [fkojunWhere(fkojun)],
      isActive: true,
      templateScope: 'THREE_KEY'
    },
    select: { id: true }
  });
  if (existingActive) {
    throw new ApiError(409, ACTIVE_PRODUCTION_THREE_KEY_EXISTS_MESSAGE);
  }
}

function normalizeUniqueResourceCds(raw: string[]): string[] {
  const seen = new Set<string>();
  const values: string[] = [];
  for (const item of raw) {
    const resourceCd = normalizeResourceCd(String(item ?? ''));
    if (seen.has(resourceCd)) continue;
    seen.add(resourceCd);
    values.push(resourceCd);
  }
  return values.sort((a, b) => a.localeCompare(b, 'ja'));
}

function copyTemplateItemsFromDb(
  items: Array<{
    sortOrder: number;
    datumSurface: string;
    measurementPoint: string;
    measurementLabel: string;
    displayMarker?: string | null;
    unit: string | null;
    allowNegative: boolean;
    decimalPlaces: number;
    markerXRatio?: unknown;
    markerYRatio?: unknown;
    calloutTipXRatio?: unknown;
    calloutTipYRatio?: unknown;
    calloutDims?: unknown;
    nominalValue?: unknown;
    lowerLimit?: unknown;
    upperLimit?: unknown;
    depthMode?: 'MEASURED' | 'THROUGH' | string | null;
    valueKind?: 'NUMERIC' | 'JUDGEMENT' | string | null;
  }>
): TemplateItemInput[] {
  return items.map((item) => ({
    sortOrder: item.sortOrder,
    datumSurface: item.datumSurface,
    measurementPoint: item.measurementPoint,
    measurementLabel: item.measurementLabel,
    displayMarker: item.displayMarker,
    unit: item.unit,
    allowNegative: item.allowNegative,
    decimalPlaces: item.decimalPlaces,
    markerXRatio: item.markerXRatio != null ? Number(item.markerXRatio) : null,
    markerYRatio: item.markerYRatio != null ? Number(item.markerYRatio) : null,
    calloutTipXRatio: item.calloutTipXRatio != null ? Number(item.calloutTipXRatio) : null,
    calloutTipYRatio: item.calloutTipYRatio != null ? Number(item.calloutTipYRatio) : null,
    calloutDims: item.calloutDims as TemplateItemInput['calloutDims'],
    nominalValue: item.nominalValue != null ? Number(item.nominalValue) : null,
    lowerLimit: item.lowerLimit != null ? Number(item.lowerLimit) : null,
    upperLimit: item.upperLimit != null ? Number(item.upperLimit) : null,
    depthMode: String(item.depthMode ?? 'MEASURED').toUpperCase() === 'THROUGH' ? 'through' : 'measured',
    valueKind: String(item.valueKind ?? 'NUMERIC').toUpperCase() === 'JUDGEMENT' ? 'judgement' : 'numeric'
  }));
}

async function insertNextTemplateVersionInTransaction(
  tx: Prisma.TransactionClient,
  lineage: ResolvedLineage,
  content: {
    name: string;
    items: TemplateItemInput[];
    revisionId?: string;
    save?: PlacementSave;
    sourceTemplateId?: string;
    sourceTemplateIds?: string[];
    visualTemplateId: string | null;
    selfInspectionMode: SelfInspectionMode;
    selfInspectionFixedCount: number | null;
    siblingGroupId?: string | null;
  },
  options?: InsertNextTemplateVersionOptions
) {
  const { fhincd, processGroup, resourceCd, templateScope, candidateFhinmei } = lineage;
  const fkojun = normalizeFkojun(lineage.fkojun);

  if (isProductionThreeKeyLineage(templateScope, processGroup) && !options?.lineageLockHeld) {
    await acquireThreeKeyLineageTransactionLock(tx, fhincd, processGroup, resourceCd);
  }

  const visualId = content.visualTemplateId?.trim() || null;
  if (visualId) {
    await lockActiveVisualTemplateForBindingInTransaction(tx, visualId);
  }

  const previousTemplateId = content.save && content.sourceTemplateId
    ? await resolvePreviousTemplateId(tx, { id: content.sourceTemplateId, processGroup, resourceCd }, visualId)
    : undefined;
  const fhincdWhere = lineageFhincdWhere(templateScope, processGroup, fhincd);
  const persistedFhincd = storageFhincdForLineage(templateScope, processGroup, fhincd);

  // Keep versions unique under the retained pre-FKOJUN DB index while the
  // active-version switch remains scoped to this FKOJUN lineage.
  const agg = await tx.partMeasurementTemplate.aggregate({
    where: { fhincd: fhincdWhere, processGroup, resourceCd },
    _max: { version: true }
  });
  const nextVersion = (agg._max.version ?? 0) + 1;

  await tx.partMeasurementTemplate.updateMany({
    where: {
      fhincd: fhincdWhere,
      processGroup,
      resourceCd,
      AND: [fkojunWhere(fkojun)]
    },
    data: { isActive: false }
  });

  const points: Parameters<typeof recordPlacementSave>[1]['points'] = [];
  const template = await tx.partMeasurementTemplate.create({
    data: {
      id: content.revisionId,
      templateScope,
      fhincd: persistedFhincd,
      processGroup,
      resourceCd,
      fkojun,
      candidateFhinmei,
      name: content.name.trim(),
      version: nextVersion,
      isActive: true,
      selfInspectionMode: content.selfInspectionMode,
      selfInspectionFixedCount: content.selfInspectionFixedCount,
      selfInspectionSampleSize: null,
      visualTemplateId: visualId,
      siblingGroupId: content.siblingGroupId ?? null,
      items: {
        create: content.items.map((item) => {
          const dp = item.decimalPlaces ?? 6;
          const clamped = Math.min(6, Math.max(0, Math.floor(dp)));
          const dm = item.displayMarker?.trim();
          const xRatio = clampRatio(item.markerXRatio);
          const yRatio = clampRatio(item.markerYRatio);
          const tipXRatio = clampRatio(item.calloutTipXRatio);
          const tipYRatio = clampRatio(item.calloutTipYRatio);
          const valueKind = normalizeTemplateItemValueKind(item);
          const itemId = item.placementOrigin ? randomUUID() : undefined;
          if (itemId && item.placementOrigin) {
            if (xRatio == null || yRatio == null) throw new ApiError(400, '追跡する点の座標が必要です');
            points.push({ itemId, ...item.placementOrigin });
          }
          return {
            ...(itemId && { id: itemId }),
            sortOrder: item.sortOrder,
            datumSurface: item.datumSurface.trim(),
            measurementPoint: item.measurementPoint.trim(),
            measurementLabel: item.measurementLabel.trim(),
            displayMarker: dm && dm.length > 0 ? dm.slice(0, 40) : null,
            unit: item.unit?.trim() || null,
            allowNegative: item.allowNegative !== false,
            decimalPlaces: clamped,
            markerXRatio: xRatio != null ? optionalDecimal(xRatio) : null,
            markerYRatio: yRatio != null ? optionalDecimal(yRatio) : null,
            calloutTipXRatio: tipXRatio != null ? optionalDecimal(tipXRatio) : null,
            calloutTipYRatio: tipYRatio != null ? optionalDecimal(tipYRatio) : null,
            calloutDims: tipXRatio != null && tipYRatio != null && item.calloutDims?.length
              ? item.calloutDims.map((dim) => ({
                  dir: dim.dir,
                  baseXRatio: clampRatio(dim.baseXRatio) ?? 0,
                  baseYRatio: clampRatio(dim.baseYRatio) ?? 0,
                  offsetRatio: clampRatio(dim.offsetRatio) ?? 0
                }))
              : Prisma.DbNull,
            nominalValue: optionalDecimal(item.nominalValue),
            lowerLimit: optionalDecimal(item.lowerLimit),
            upperLimit: optionalDecimal(item.upperLimit),
            depthMode: item.depthMode === 'through' ? 'THROUGH' : 'MEASURED',
            valueKind
          };
        })
      }
    },
    include: partMeasurementTemplateFullInclude
  });
  if (!content.save) return template;
  await recordPlacementSave(tx, {
    ...content.save,
    templateId: template.id,
    visualTemplateId: visualId,
    processGroup,
    resourceCd,
    previousTemplateId,
    sourceTemplateIds: content.sourceTemplateIds,
    points
  });
  return tx.partMeasurementTemplate.findUniqueOrThrow({
    where: { id: template.id },
    include: drawingTemplateInclude
  });
}

export class PartMeasurementTemplateService {
  private async loadActiveResourceCdsBySiblingGroupIds(groupIds: string[]): Promise<Map<string, string[]>> {
    const uniqueIds = Array.from(new Set(groupIds.filter((id) => id.trim().length > 0)));
    const map = new Map<string, string[]>();
    if (uniqueIds.length === 0) return map;

    const rows = await prisma.partMeasurementTemplate.findMany({
      where: {
        siblingGroupId: { in: uniqueIds },
        isActive: true,
        templateScope: 'THREE_KEY'
      },
      orderBy: [{ siblingGroupId: 'asc' }, { resourceCd: 'asc' }],
      select: {
        siblingGroupId: true,
        resourceCd: true
      }
    });

    for (const row of rows) {
      if (!row.siblingGroupId) continue;
      const list = map.get(row.siblingGroupId) ?? [];
      list.push(row.resourceCd);
      map.set(row.siblingGroupId, list);
    }
    return map;
  }

  private attachSiblingGroupResourceCds<T extends { siblingGroupId?: string | null }>(
    template: T,
    resourceMap: Map<string, string[]>
  ): TemplateWithSiblingResourceCds<T> {
    return {
      ...template,
      siblingGroupActiveResourceCds: template.siblingGroupId
        ? (resourceMap.get(template.siblingGroupId) ?? [])
        : []
    };
  }

  async getActiveResourceCdsBySiblingGroupIds(groupIds: string[]): Promise<Map<string, string[]>> {
    return this.loadActiveResourceCdsBySiblingGroupIds(groupIds);
  }

  /**
   * キオスク検査図面テンプレ編集用。本番テンプレ条件 + 図面・全測定点マーカー必須。
   * 履歴版（isActive=false）も閲覧用に返す。
   */
  async getKioskInspectionDrawingTemplateById(id: string) {
    const template = await prisma.partMeasurementTemplate.findFirst({
      where: productionPartMeasurementTemplateWhere({ id }),
      include: drawingTemplateInclude
    });
    if (!template) {
      throw new ApiError(404, '検査図面テンプレートが見つかりません');
    }
    assertOperableProductionPartMeasurementTemplate(template);
    if (template.templateScope !== 'THREE_KEY') {
      throw new ApiError(409, 'このテンプレートは検査図面編集の対象外です');
    }
    if (template.processGroup !== 'CUTTING' && template.processGroup !== 'GRINDING') {
      throw new ApiError(409, 'このテンプレートは検査図面編集の対象外です');
    }
    if (!templateSupportsInspectionDrawing(template)) {
      throw new ApiError(409, 'このテンプレートは検査図面編集の対象外です');
    }
    const resourceMap = await this.loadActiveResourceCdsBySiblingGroupIds(
      template.siblingGroupId ? [template.siblingGroupId] : []
    );
    return this.attachSiblingGroupResourceCds(template, resourceMap);
  }

  /**
   * キオスク検査図面一覧用。本番 THREE_KEY（切削/研削）かつ図面・全マーカーありのみ。
   * fhincd は部分一致（大文字小文字無視）。
   */
  async listKioskInspectionDrawingTemplates(query: {
    fhincd?: string;
    processGroup?: PartMeasurementProcessGroup;
    resourceCd?: string;
    fkojun?: string;
    includeInactive?: boolean;
    /** 図面名の部分一致（大文字小文字無視） */
    visualName?: string;
    /** 図面名から抽出した ASCII 数字列の部分一致 */
    digitQuery?: string;
  }) {
    const where: Prisma.PartMeasurementTemplateWhereInput = {
      templateScope: 'THREE_KEY',
      processGroup: { in: ['CUTTING', 'GRINDING'] },
      visualTemplateId: { not: null }
    };
    const fhincdQ = query.fhincd?.trim();
    if (fhincdQ) {
      where.fhincd = { contains: fhincdQ, mode: 'insensitive' };
    }
    if (query.processGroup) {
      where.processGroup = query.processGroup;
    }
    if (query.resourceCd !== undefined) {
      where.resourceCd = normalizeResourceCd(query.resourceCd);
    }
    if (query.fkojun !== undefined) {
      appendFkojunFilter(where, query.fkojun);
    }
    if (!query.includeInactive) {
      where.isActive = true;
    }
    const visualNameQ = query.visualName?.trim();
    const digitQuery = extractInspectionDrawingAsciiDigits(query.digitQuery);
    const visualWhere: Prisma.PartMeasurementVisualTemplateWhereInput = {};
    if (visualNameQ) {
      visualWhere.name = { contains: visualNameQ, mode: 'insensitive' };
    }
    if (digitQuery) {
      visualWhere.searchDigits = { contains: digitQuery };
    }
    if (visualNameQ || digitQuery) {
      where.visualTemplate = { is: visualWhere };
    }

    const rows = await prisma.partMeasurementTemplate.findMany({
      where: productionPartMeasurementTemplateWhere(where),
      orderBy: [{ fhincd: 'asc' }, { processGroup: 'asc' }, { fkojun: 'asc' }, { resourceCd: 'asc' }, { version: 'desc' }],
      include: {
        siblingGroup: true,
        visualTemplate: true,
        items: {
          orderBy: { sortOrder: 'asc' },
          select: {
            markerXRatio: true,
            markerYRatio: true,
            lowerLimit: true,
            upperLimit: true,
            valueKind: true
          }
        }
      }
    });

    const filteredRows = rows
      .filter((row) => templateSupportsInspectionDrawing(row))
      .map((row) => ({
        template: row,
        itemCount: row.items.length
      }));
    const resourceMap = await this.loadActiveResourceCdsBySiblingGroupIds(
      filteredRows.map(({ template }) => template.siblingGroupId ?? '').filter(Boolean)
    );

    return filteredRows.map((row) => ({
      template: this.attachSiblingGroupResourceCds(row.template, resourceMap),
      itemCount: row.itemCount
    }));
  }

  /** キオスク検査図面テンプレの改版（有効版かつ図面対象のみ） */
  async reviseKioskInspectionDrawingTemplate(
    sourceTemplateId: string,
    body: Omit<Parameters<PartMeasurementTemplateService['reviseActiveTemplate']>[1], 'candidateFhinmei'>
  ) {
    await this.getKioskInspectionDrawingTemplateById(sourceTemplateId);
    return this.reviseActiveTemplate(sourceTemplateId, body);
  }

  async findActiveByFhincdGroupAndResource(
    fhincd: string,
    processGroup: PartMeasurementProcessGroup,
    resourceCd: string,
    fkojun = ''
  ) {
    const f = normalizeFhincd(fhincd);
    const r = normalizeResourceCd(resourceCd);
    if (f.length === 0) return null;
    return prisma.partMeasurementTemplate.findFirst({
      where: {
        fhincd: threeKeyFhincdEqualsFilter(f),
        processGroup,
        resourceCd: r,
        AND: [fkojunWhere(fkojun)],
        isActive: true,
        templateScope: 'THREE_KEY'
      },
      orderBy: { version: 'desc' },
      include: partMeasurementTemplateFullInclude
    });
  }

  /** 本番 THREE_KEY の有効テンプレ存在確認（items/visual を読まない） */
  existsActiveProductionThreeKeyTemplate = existsActiveProductionThreeKeyTemplate;

  async listTemplates(query: {
    fhincd?: string;
    processGroup?: PartMeasurementProcessGroup;
    resourceCd?: string;
    fkojun?: string;
    includeInactive?: boolean;
  }) {
    const where: Prisma.PartMeasurementTemplateWhereInput = {};
    if (query.fhincd?.trim()) {
      where.fhincd = query.fhincd.trim();
    }
    if (query.processGroup) {
      where.processGroup = query.processGroup;
    }
    if (query.resourceCd !== undefined) {
      where.resourceCd = normalizeResourceCd(query.resourceCd);
    }
    if (query.fkojun !== undefined) {
      appendFkojunFilter(where, query.fkojun);
    }
    if (!query.includeInactive) {
      where.isActive = true;
    }
    return prisma.partMeasurementTemplate.findMany({
      where: productionPartMeasurementTemplateWhere(where),
      orderBy: [{ fhincd: 'asc' }, { processGroup: 'asc' }, { fkojun: 'asc' }, { resourceCd: 'asc' }, { version: 'desc' }],
      include: partMeasurementTemplateFullInclude
    });
  }

  /**
   * 同一 FIHNCD + 工程 + 資源CD で新バージョンを作成し、同キーの旧版を非アクティブ化する。
   */
  async createTemplateVersion(params: {
    fhincd: string;
    processGroup: PartMeasurementProcessGroup;
    resourceCd: string;
    fkojun?: string;
    name: string;
    items: TemplateItemInput[];
    saveId?: string;
    placementFeedback?: PlacementFeedback;
    visualTemplateId?: string | null;
    /** 既定 THREE_KEY（clone / 正本登録）。候補登録では FHINCD_RESOURCE / FHINMEI_ONLY */
    templateScope?: PartMeasurementTemplateScope;
    candidateFhinmei?: string | null;
    selfInspectionMode?: SelfInspectionMode;
    selfInspectionFixedCount?: number | null;
    /** @deprecated API 互換 */
    selfInspectionSampleSize?: number | null;
    /** true のとき同一キーに active があると 409（検査図面の新規作成向け） */
    failIfActiveExists?: boolean;
  }) {
    const templateScope: PartMeasurementTemplateScope = params.templateScope ?? 'THREE_KEY';
    let fhincd = params.fhincd.trim();
    let processGroup: PartMeasurementProcessGroup = params.processGroup;
    let resourceCd = normalizeResourceCd(params.resourceCd);
    let fkojun = normalizeFkojun(params.fkojun);
    let candidateFhinmei: string | null =
      params.candidateFhinmei != null && String(params.candidateFhinmei).trim().length > 0
        ? String(params.candidateFhinmei).trim()
        : null;

    if (templateScope === 'FHINCD_RESOURCE') {
      processGroup = 'CANDIDATE_FHINCD_RESOURCE';
      fkojun = '';
      candidateFhinmei = null;
      if (fhincd.length === 0) {
        throw new ApiError(400, 'FIHNCD が空です');
      }
      fhincd = normalizeFhincd(fhincd);
    } else if (templateScope === 'FHINMEI_ONLY') {
      processGroup = 'CANDIDATE_FHINMEI_ONLY';
      fkojun = '';
      fhincd = PART_MEASUREMENT_FHINMEI_ONLY_BUCKET_FHINCD;
      resourceCd = randomUUID().replace(/-/g, '').slice(0, 32);
      if (!candidateFhinmei || candidateFhinmei.length === 0) {
        throw new ApiError(400, 'FHINMEI（候補キー）が空です');
      }
      if (candidateFhinmei.length < PART_MEASUREMENT_FHINMEI_CANDIDATE_MIN_LEN) {
        throw new ApiError(400, 'FHINMEI（候補キー）は 2 文字以上にしてください');
      }
    } else {
      candidateFhinmei = null;
      if (fhincd.length === 0) {
        throw new ApiError(400, 'FIHNCD が空です');
      }
      fhincd = normalizeFhincd(fhincd);
    }

    if (params.items.length === 0) {
      throw new ApiError(400, 'テンプレート項目が空です');
    }
    const validated = validateSelfInspectionConfigFromDb(
      params.selfInspectionMode ?? 'FULL',
      params.selfInspectionFixedCount,
      params.selfInspectionSampleSize
    );

    const visualId = params.visualTemplateId?.trim() || null;

    return prisma.$transaction(async (tx) => {
      const { save, replay, revisionId } = await preparePlacementSave(tx, 'create', params);
      if (replay) return replay[0]!;
      let lineageLockHeld = false;
      if (isProductionThreeKeyLineage(templateScope, processGroup)) {
        await acquireThreeKeyLineageTransactionLock(tx, fhincd, processGroup, resourceCd);
        lineageLockHeld = true;
        if (params.failIfActiveExists) {
          await assertNoActiveProductionThreeKeyTemplateInTransaction(
            tx,
            fhincd,
            processGroup,
            resourceCd,
            fkojun
          );
        }
      }

      return insertNextTemplateVersionInTransaction(
        tx,
        { templateScope, fhincd, processGroup, resourceCd, fkojun, candidateFhinmei },
        {
          name: params.name,
          items: params.items,
          save, revisionId: revisionId?.(),
          visualTemplateId: visualId,
          selfInspectionMode: validated.mode,
          selfInspectionFixedCount: validated.fixedCount
        },
        { lineageLockHeld }
      );
    });
  }

  async createInspectionDrawingTemplateSiblingGroup(params: {
    fhincd: string;
    processGroup: PartMeasurementProcessGroup;
    resourceCds: string[];
    fkojun?: string;
    name: string;
    displayName?: string | null;
    items: TemplateItemInput[];
    saveId?: string;
    placementFeedback?: PlacementFeedback;
    visualTemplateId?: string | null;
    selfInspectionMode?: SelfInspectionMode;
    selfInspectionFixedCount?: number | null;
    /** @deprecated API 互換 */
    selfInspectionSampleSize?: number | null;
  }) {
    if (params.items.length === 0) {
      throw new ApiError(400, 'テンプレート項目が空です');
    }
    if (params.processGroup !== 'CUTTING' && params.processGroup !== 'GRINDING') {
      throw new ApiError(400, '検査図面テンプレートは切削または研削で作成してください');
    }
    const fhincd = normalizeFhincd(params.fhincd);
    if (fhincd.length === 0) {
      throw new ApiError(400, 'FIHNCD が空です');
    }
    const resourceCds = normalizeUniqueResourceCds(params.resourceCds);
    const fkojun = normalizeFkojun(params.fkojun);
    if (resourceCds.length === 0) {
      throw new ApiError(400, '資源CDを1件以上選択してください');
    }
    const visualTemplateId = params.visualTemplateId?.trim() || null;
    if (!visualTemplateId) {
      throw new ApiError(400, '図面テンプレートを選択してください');
    }
    const validated = validateSelfInspectionConfigFromDb(
      params.selfInspectionMode ?? 'FULL',
      params.selfInspectionFixedCount,
      params.selfInspectionSampleSize
    );
    const name = params.name.trim();
    const displayName = (params.displayName?.trim() || name).slice(0, 200);

    const result = await prisma.$transaction(async (tx) => {
      const { save, replay, revisionId } = await preparePlacementSave(tx, 'group-create', params, { resourceCds });
      if (replay) return { group: replay[0]!.siblingGroup!, templates: replay };
      for (const resourceCd of resourceCds) {
        await acquireThreeKeyLineageTransactionLock(tx, fhincd, params.processGroup, resourceCd);
      }
      for (const resourceCd of resourceCds) {
        await assertNoActiveProductionThreeKeyTemplateInTransaction(
          tx,
          fhincd,
          params.processGroup,
          resourceCd,
          fkojun
        );
      }

      const group = await tx.partMeasurementTemplateSiblingGroup.create({
        data: {
          displayName,
          fhincd,
          processGroup: params.processGroup,
          fkojun
        }
      });
      const templates = [];
      for (const resourceCd of resourceCds) {
        const template = await insertNextTemplateVersionInTransaction(
          tx,
          {
            templateScope: 'THREE_KEY',
            fhincd,
            processGroup: params.processGroup,
            resourceCd,
            fkojun,
            candidateFhinmei: null
          },
          {
            name,
            items: params.items,
            save,
            revisionId: revisionId?.(resourceCd),
            visualTemplateId,
            selfInspectionMode: validated.mode,
            selfInspectionFixedCount: validated.fixedCount,
            siblingGroupId: group.id
          },
          { lineageLockHeld: true }
        );
        templates.push(template);
      }
      return { group, templates };
    });

    const activeResourceCds = result.templates.map((template) => template.resourceCd).sort((a, b) => a.localeCompare(b, 'ja'));
    return {
      group: { ...result.group, activeResourceCds },
      templates: result.templates.map((template) => ({
        ...template,
        siblingGroupActiveResourceCds: activeResourceCds
      }))
    };
  }

  async reviseInspectionDrawingTemplateSiblingGroup(
    siblingGroupId: string,
    body: {
      /** 編集の元にした版。別の改版が先に入っていたら止める */
      sourceTemplateId?: string;
      name: string;
      items: TemplateItemInput[];
      saveId?: string;
      placementFeedback?: PlacementFeedback;
      visualTemplateId?: string | null;
      selfInspectionMode?: SelfInspectionMode;
      selfInspectionFixedCount?: number | null;
      /** @deprecated API 互換 */
      selfInspectionSampleSize?: number | null;
    }
  ) {
    if (body.items.length === 0) {
      throw new ApiError(400, 'テンプレート項目が空です');
    }
    const result = await prisma.$transaction(async (tx) => {
      const { save, replay, revisionId } = await preparePlacementSave(tx, `group-revise:${siblingGroupId}`, body, { groupId: siblingGroupId });
      if (replay) return { group: replay[0]!.siblingGroup!, templates: replay };
      const group = await tx.partMeasurementTemplateSiblingGroup.findUnique({
        where: { id: siblingGroupId }
      });
      if (!group) {
        throw new ApiError(404, '兄弟テンプレートグループが見つかりません');
      }
      const activeMembers = await tx.partMeasurementTemplate.findMany({
        where: {
          siblingGroupId,
          isActive: true,
          templateScope: 'THREE_KEY'
        },
        orderBy: [{ resourceCd: 'asc' }],
        include: partMeasurementTemplateFullInclude
      });
      const members = activeMembers.filter((template) => templateSupportsInspectionDrawing(template));
      if (members.length === 0) {
        throw new ApiError(409, 'まとめて改版できる有効な兄弟テンプレートがありません');
      }
      const visualTemplateId =
        body.visualTemplateId !== undefined
          ? (body.visualTemplateId?.trim() || null)
          : members[0]!.visualTemplateId;
      if (!visualTemplateId) {
        throw new ApiError(400, '図面テンプレートを選択してください');
      }
      const validated = resolveReviseSelfInspectionFields(body, members[0]!);
      const resourceCds = members.map((member) => member.resourceCd).sort((a, b) => a.localeCompare(b, 'ja'));
      const name = body.name.trim();

      for (const resourceCd of resourceCds) {
        await acquireThreeKeyLineageTransactionLock(tx, group.fhincd, group.processGroup, resourceCd);
      }
      if (body.sourceTemplateId) await assertActiveSource(tx, [body.sourceTemplateId], siblingGroupId);
      // ロックを待つ間に個別に改版された兄弟を、上書きしない。
      await assertActiveSource(tx, members.map(({ id }) => id), siblingGroupId);
      const updatedGroup = await tx.partMeasurementTemplateSiblingGroup.update({
        where: { id: siblingGroupId },
        data: { displayName: name }
      });
      const templates = [];
      for (const member of members) {
        const template = await insertNextTemplateVersionInTransaction(
          tx,
          {
            templateScope: member.templateScope,
            fhincd: member.fhincd,
            processGroup: member.processGroup,
            resourceCd: member.resourceCd,
            fkojun: normalizeFkojun(member.fkojun),
            candidateFhinmei: member.candidateFhinmei
          },
          {
            name,
            items: body.items,
            save,
            revisionId: revisionId?.(member.resourceCd),
            sourceTemplateId: member.id,
            sourceTemplateIds: members.map(({ id }) => id),
            visualTemplateId,
            selfInspectionMode: validated.mode,
            selfInspectionFixedCount: validated.fixedCount,
            siblingGroupId
          },
          { lineageLockHeld: true }
        );
        templates.push(template);
      }
      return { group: updatedGroup, templates };
    });

    const activeResourceCds = result.templates.map((template) => template.resourceCd).sort((a, b) => a.localeCompare(b, 'ja'));
    return {
      group: { ...result.group, activeResourceCds },
      templates: result.templates.map((template) => ({
        ...template,
        siblingGroupActiveResourceCds: activeResourceCds
      }))
    };
  }

  async addResourcesToInspectionDrawingTemplateSiblingGroup(
    siblingGroupId: string,
    params: {
      resourceCds: string[];
      sourceTemplateId?: string | null;
    }
  ) {
    return this.addInspectionDrawingTemplateResources({ siblingGroupId, ...params });
  }

  async addResourcesToInspectionDrawingTemplate(templateId: string, resourceCds: string[]) {
    return this.addInspectionDrawingTemplateResources({ templateId, resourceCds });
  }

  private async addInspectionDrawingTemplateResources(
    params: { resourceCds: string[] } & (
      | { siblingGroupId: string; sourceTemplateId?: string | null }
      | { templateId: string }
    )
  ) {
    const resourceCds = normalizeUniqueResourceCds(params.resourceCds);
    const result = await prisma.$transaction(async (tx) => {
      const groupModel = tx.partMeasurementTemplateSiblingGroup;
      let group;
      let source;
      if ('templateId' in params) {
        ({ source, group } = await prepareStandaloneInspectionDrawingSource(tx, params.templateId, resourceCds, {
          normalizeResourceCds: normalizeUniqueResourceCds,
          normalizeFkojun
        }));
      } else {
        group = await groupModel.findUnique({ where: { id: params.siblingGroupId } });
        if (!group) {
          throw new ApiError(404, '兄弟テンプレートグループが見つかりません');
        }
        for (const resourceCd of resourceCds) {
          await acquireThreeKeyLineageTransactionLock(tx, group.fhincd, group.processGroup, resourceCd);
        }
        const activeMembers = await tx.partMeasurementTemplate.findMany({
          where: { siblingGroupId: group.id, isActive: true, templateScope: 'THREE_KEY' },
          orderBy: [{ updatedAt: 'desc' }, { resourceCd: 'asc' }],
          include: partMeasurementTemplateFullInclude
        });
        if (activeMembers.length === 0) {
          throw new ApiError(409, 'コピー元にできる有効な兄弟テンプレートがありません');
        }
        source = params.sourceTemplateId != null
          ? activeMembers.find((member) => member.id === params.sourceTemplateId)
          : activeMembers[0];
        if (!source) {
          throw new ApiError(400, '指定されたコピー元テンプレートはこのグループの有効版ではありません');
        }
      }
      if (resourceCds.length === 0) {
        throw new ApiError(400, '追加する資源CDを1件以上選択してください');
      }
      if (!source.items.length) {
        throw new ApiError(400, 'コピー元テンプレートに項目がありません');
      }
      if (!source.visualTemplateId) {
        throw new ApiError(400, 'コピー元テンプレートに図面がありません');
      }
      const sourceItems = copyTemplateItemsFromDb(source.items);
      const siblingGroupId = group.id;

      const templates = [];
      for (const resourceCd of resourceCds) {
        const existingActive = await tx.partMeasurementTemplate.findFirst({
          where: productionPartMeasurementTemplateWhere({
            fhincd: threeKeyFhincdEqualsFilter(group.fhincd),
            processGroup: group.processGroup,
            resourceCd,
            AND: [fkojunWhere(normalizeFkojun(group.fkojun))],
            isActive: true,
            templateScope: 'THREE_KEY'
          }),
          orderBy: { version: 'desc' },
          include: partMeasurementTemplateFullInclude
        });
        if (existingActive) {
          if (existingActive.siblingGroupId === siblingGroupId) {
            templates.push(existingActive);
            continue;
          }
          throw new ApiError(409, ACTIVE_PRODUCTION_THREE_KEY_EXISTS_MESSAGE);
        }

        const created = await insertNextTemplateVersionInTransaction(
          tx,
          {
            templateScope: 'THREE_KEY',
            fhincd: group.fhincd,
            processGroup: group.processGroup,
            resourceCd,
            fkojun: normalizeFkojun(group.fkojun),
            candidateFhinmei: null
          },
          {
            name: source.name,
            items: sourceItems,
            visualTemplateId: source.visualTemplateId,
            selfInspectionMode: source.selfInspectionMode,
            selfInspectionFixedCount: resolveTemplateFixedCount(source),
            siblingGroupId
          },
          { lineageLockHeld: true }
        );
        templates.push(created);
      }
      const allActive = await tx.partMeasurementTemplate.findMany({
        where: {
          siblingGroupId,
          isActive: true,
          templateScope: 'THREE_KEY'
        },
        orderBy: { resourceCd: 'asc' },
        include: partMeasurementTemplateFullInclude
      });
      return { group, templates, allActive };
    });

    const activeResourceCds = result.allActive.map((template) => template.resourceCd).sort((a, b) => a.localeCompare(b, 'ja'));
    return {
      group: { ...result.group, activeResourceCds },
      templates: result.templates.map((template) => ({
        ...template,
        siblingGroupActiveResourceCds: activeResourceCds
      }))
    };
  }

  /**
   * 検査図面 MVP 用の評価テンプレ。実品番・資源CD とは別バケットに保存し、本番 active テンプレを非アクティブ化しない。
   */
  async createInspectionDrawingEvaluationTemplate(params: {
    referenceFhincd: string;
    referenceResourceCd: string;
    referenceProcessGroup: PartMeasurementProcessGroup;
    name: string;
    items: TemplateItemInput[];
    visualTemplateId?: string | null;
    /** 取込済み図面 URL と表示名（multipart 経路では importDrawingAndSave 済み） */
    drawingUpload?: { relativeUrl: string; sourceStorageKey?: string | null; displayName: string };
  }) {
    const referenceFhincd = params.referenceFhincd.trim();
    const referenceResourceCd = normalizeResourceCd(params.referenceResourceCd);
    if (referenceFhincd.length === 0) {
      throw new ApiError(400, '品番（評価用ラベル）が空です');
    }
    if (params.items.length === 0) {
      throw new ApiError(400, 'テンプレート項目が空です');
    }

    const resourceCd = randomUUID().replace(/-/g, '').slice(0, 32);
    const templateName = buildInspectionDrawingEvaluationTemplateName(
      params.name,
      referenceFhincd,
      referenceResourceCd,
      params.referenceProcessGroup
    );

    const lineage: ResolvedLineage = {
      templateScope: 'THREE_KEY',
      fhincd: PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD,
      processGroup: 'CANDIDATE_FHINMEI_ONLY',
      resourceCd,
      candidateFhinmei: null
    };

    let drawingPathToCleanup: string | null = null;
    let orphanVisualTemplateId: string | null = null;
    try {
      let visualTemplateId = params.visualTemplateId?.trim() || null;
      if (params.drawingUpload) {
        const relativeUrl = params.drawingUpload.relativeUrl.trim();
        if (!relativeUrl.startsWith('/api/storage/part-measurement-drawings/')) {
          throw new ApiError(400, '図面の保存パスが不正です');
        }
        drawingPathToCleanup = relativeUrl;
        const vt = await prisma.partMeasurementVisualTemplate.create({
          data: {
            name: params.drawingUpload.displayName.slice(0, 200),
            searchDigits: extractInspectionDrawingAsciiDigits(params.drawingUpload.displayName.slice(0, 200)),
            drawingImageRelativePath: relativeUrl,
            drawingSourceStorageKey: params.drawingUpload.sourceStorageKey ?? null,
            isActive: true
          }
        });
        orphanVisualTemplateId = vt.id;
        visualTemplateId = vt.id;
      }
      if (!visualTemplateId) {
        throw new ApiError(400, 'visualTemplateId または図面ファイルが必要です');
      }

      const template = await prisma.$transaction((tx) =>
        insertNextTemplateVersionInTransaction(tx, lineage, {
          name: templateName,
          items: params.items,
          visualTemplateId,
          selfInspectionMode: 'FULL',
          selfInspectionFixedCount: null
        })
      );
      drawingPathToCleanup = null;
      const createdVisualTemplateId = orphanVisualTemplateId;
      orphanVisualTemplateId = null;
      return { template, createdVisualTemplateId };
    } catch (error) {
      if (orphanVisualTemplateId) {
        await prisma.partMeasurementVisualTemplate
          .delete({ where: { id: orphanVisualTemplateId } })
          .catch(() => undefined);
      }
      if (drawingPathToCleanup) {
        await PartMeasurementDrawingStorage.deleteDrawing(drawingPathToCleanup).catch(() => undefined);
      }
      throw error;
    }
  }

  /**
   * 評価用テンプレ作成直後に記録表作成が失敗したときの片残り回収（通常一覧からは非表示のため）。
   * 既存 visual template を再利用した場合は `createdVisualTemplateId` を渡さず、図面資産を削除しない。
   */
  async cleanupInspectionDrawingEvaluationTemplate(
    templateId: string,
    options?: { createdVisualTemplateId?: string | null }
  ): Promise<void> {
    const template = await prisma.partMeasurementTemplate.findUnique({
      where: { id: templateId },
      include: { visualTemplate: true }
    });
    if (!template || !isInspectionDrawingEvaluationTemplate(template)) {
      return;
    }
    const visualTemplateId = template.visualTemplateId;
    const mayDeleteVisual =
      visualTemplateId != null &&
      options?.createdVisualTemplateId != null &&
      options.createdVisualTemplateId === visualTemplateId;
    const drawingPath = mayDeleteVisual
      ? (template.visualTemplate?.drawingImageRelativePath ?? null)
      : null;
    const drawingSourceKey = mayDeleteVisual
      ? (template.visualTemplate?.drawingSourceStorageKey ?? null)
      : null;

    await prisma.$transaction(async (tx) => {
      await tx.partMeasurementSheet.deleteMany({ where: { templateId } });
      await tx.partMeasurementTemplate.delete({ where: { id: templateId } });
      if (mayDeleteVisual && visualTemplateId) {
        await deleteUnreferencedVisualTemplate(tx, visualTemplateId);
      }
    });

    if (drawingPath) {
      await PartMeasurementDrawingStorage.deleteDrawing(drawingPath).catch(() => undefined);
    }
    if (drawingSourceKey) {
      await PartMeasurementDrawingStorage.deleteDrawingSource(drawingSourceKey);
    }
  }

  /**
   * 有効版テンプレの系譜を固定したまま次バージョンを作成する（管理コンソール「編集」用）。
   * FHINMEI_ONLY でも DB 上の resourceCd を変えず版だけ上げる。
   */
  async reviseActiveTemplate(
    sourceTemplateId: string,
    body: {
      name: string;
      items: TemplateItemInput[];
      saveId?: string;
      placementFeedback?: PlacementFeedback;
      visualTemplateId?: string | null;
      /** FHINMEI_ONLY の改版でのみ指定可 */
      candidateFhinmei?: string | null;
      selfInspectionMode?: SelfInspectionMode;
      selfInspectionFixedCount?: number | null;
      /** @deprecated API 互換 */
      selfInspectionSampleSize?: number | null;
      /** true のとき個別改版として兄弟グループから外す */
      detachFromSiblingGroup?: boolean;
    }
  ) {
    if (body.items.length === 0) {
      throw new ApiError(400, 'テンプレート項目が空です');
    }

    const source = await prisma.partMeasurementTemplate.findUnique({
      where: { id: sourceTemplateId }
    });
    if (!source) {
      throw new ApiError(404, 'テンプレートが見つかりません');
    }
    assertOperableProductionPartMeasurementTemplate(source);
    if (!source.isActive && !body.placementFeedback && !body.saveId) {
      throw new ApiError(409, '無効なテンプレートは編集できません。有効版を選び直してください。');
    }

    if (body.candidateFhinmei !== undefined && body.candidateFhinmei !== null && source.templateScope !== 'FHINMEI_ONLY') {
      throw new ApiError(400, 'FHINMEI_ONLY 以外では FHINMEI 候補キーを変更できません');
    }

    let nextCandidate = source.candidateFhinmei;
    if (body.candidateFhinmei !== undefined && source.templateScope === 'FHINMEI_ONLY') {
      const c = String(body.candidateFhinmei ?? '').trim();
      if (c.length < PART_MEASUREMENT_FHINMEI_CANDIDATE_MIN_LEN) {
        throw new ApiError(400, 'FHINMEI（候補キー）は 2 文字以上にしてください');
      }
      nextCandidate = c;
    }

    const lineage: ResolvedLineage = {
      templateScope: source.templateScope,
      fhincd: source.fhincd,
      processGroup: source.processGroup,
      resourceCd: source.resourceCd,
      fkojun: normalizeFkojun(source.fkojun),
      candidateFhinmei: nextCandidate
    };

    const visualId = body.visualTemplateId !== undefined ? body.visualTemplateId : source.visualTemplateId;
    const normalizedVisual = visualId?.trim() ? visualId.trim() : null;
    const validated = resolveReviseSelfInspectionFields(body, source);

    return prisma.$transaction(async (tx) => {
      const { save, replay, revisionId } = await preparePlacementSave(tx, `revise:${sourceTemplateId}`, body);
      if (replay) return replay[0]!;
      if (!source.isActive) {
        throw new ApiError(409, '無効なテンプレートは編集できません。有効版を選び直してください。');
      }
      let lineageLockHeld = false;
      if (isProductionThreeKeyLineage(lineage.templateScope, lineage.processGroup)) {
        await acquireThreeKeyLineageTransactionLock(
          tx,
          lineage.fhincd,
          lineage.processGroup,
          lineage.resourceCd
        );
        lineageLockHeld = true;
      }
      // 事前の確認は同時の保存を防げない。元の版をロックし、まだ有効かを確かめ直す。
      await assertActiveSource(tx, [sourceTemplateId]);

      return insertNextTemplateVersionInTransaction(
        tx,
        lineage,
        {
          name: body.name,
          items: body.items,
          save,
          revisionId: revisionId?.(),
          sourceTemplateId,
          visualTemplateId: normalizedVisual,
          selfInspectionMode: validated.mode,
          selfInspectionFixedCount: validated.fixedCount,
          siblingGroupId: body.detachFromSiblingGroup === true ? null : source.siblingGroupId
        },
        { lineageLockHeld }
      );
    });
  }

  /**
   * 図面・測定点の内容を変えず、自主検査頻度だけを標準の版上げで変更する。
   * 運用補正CLI等から既存の改版契約を再利用するための内部サービス境界。
   */
  async reviseSelfInspectionPolicyOnly(
    sourceTemplateId: string,
    input: {
      selfInspectionMode: SelfInspectionMode;
      selfInspectionFixedCount: number | null;
    }
  ) {
    const source = await prisma.partMeasurementTemplate.findUnique({
      where: { id: sourceTemplateId },
      include: { items: { orderBy: { sortOrder: 'asc' } } }
    });
    if (!source) {
      throw new ApiError(404, 'テンプレートが見つかりません');
    }
    return this.reviseActiveTemplate(sourceTemplateId, {
      name: source.name,
      items: copyTemplateItemsFromDb(source.items),
      visualTemplateId: source.visualTemplateId,
      selfInspectionMode: input.selfInspectionMode,
      selfInspectionFixedCount: input.selfInspectionFixedCount
    });
  }

  /**
   * 最新の有効版を論理削除する（行の isActive のみ false。旧版は自動で有効化しない）。
   */
  async retireActiveTemplate(templateId: string) {
    const t = await prisma.partMeasurementTemplate.findUnique({
      where: { id: templateId }
    });
    if (!t) {
      throw new ApiError(404, 'テンプレートが見つかりません');
    }
    assertOperableProductionPartMeasurementTemplate(t);
    if (!t.isActive) {
      throw new ApiError(409, '無効なテンプレートは削除できません。有効版を選び直してください。');
    }
    return prisma.partMeasurementTemplate.update({
      where: { id: templateId },
      data: { isActive: false },
      include: partMeasurementTemplateFullInclude
    });
  }

  /**
   * キオスク候補選択: 参照テンプレの項目・図面を、日程の **FIHNCD + 工程 + 資源CD** に複製する。
   * 同一キーで既に active がある場合は新規作成せずそれを返す。
   */
  async cloneActiveTemplateToScheduleKey(params: {
    sourceTemplateId: string;
    targetFhincd: string;
    targetProcessGroup: PartMeasurementProcessGroup;
    targetResourceCd: string;
    targetFkojun?: string;
  }) {
    const fhincd = normalizeFhincd(params.targetFhincd);
    const resourceCd = normalizeResourceCd(params.targetResourceCd);
    const fkojun = normalizeFkojun(params.targetFkojun);
    if (fhincd.length === 0) {
      throw new ApiError(400, 'FIHNCD が空です');
    }

    const source = await prisma.partMeasurementTemplate.findFirst({
      where: { id: params.sourceTemplateId, isActive: true },
      include: partMeasurementTemplateFullInclude
    });
    if (!source) {
      throw new ApiError(404, 'テンプレートが見つからないか無効です');
    }
    assertOperableProductionPartMeasurementTemplate(source);
    assertNumericOnlyMeasurementTemplate(source);

    const targetFhincdNorm = normalizeFhincd(fhincd);
    const sourceFhincdNorm = normalizeFhincd(source.fhincd);
    const sourceResNorm = normalizeResourceCd(source.resourceCd);
    const sameThreeKey =
      source.templateScope === 'THREE_KEY' &&
      sourceFhincdNorm === targetFhincdNorm &&
      sourceResNorm === resourceCd &&
      source.processGroup === params.targetProcessGroup &&
      normalizeFkojun(source.fkojun) === fkojun;

    if (sameThreeKey) {
      return {
        template: source,
        reusedExistingActive: false,
        didClone: false
      };
    }

    if (!source.items?.length) {
      throw new ApiError(400, '参照テンプレートに項目がありません');
    }

    const items = copyTemplateItemsFromDb(source.items);

    const baseName = source.name.trim().slice(0, 120);
    const crossPart = sourceFhincdNorm !== targetFhincdNorm;
    const name = (
      crossPart
        ? `${fhincd} ${baseName}（類似流用）`
        : `${baseName}（資源${resourceCd}へ流用）`
    ).slice(0, 200);

    const outcome = await prisma.$transaction(async (tx) => {
      if (isProductionThreeKeyLineage('THREE_KEY', params.targetProcessGroup)) {
        await acquireThreeKeyLineageTransactionLock(tx, fhincd, params.targetProcessGroup, resourceCd);
      }

      const existingActive = await tx.partMeasurementTemplate.findFirst({
        where: productionPartMeasurementTemplateWhere({
          fhincd: threeKeyFhincdEqualsFilter(fhincd),
          processGroup: params.targetProcessGroup,
          resourceCd,
          AND: [fkojunWhere(fkojun)],
          isActive: true,
          templateScope: 'THREE_KEY'
        }),
        orderBy: { version: 'desc' },
        include: partMeasurementTemplateFullInclude
      });
      if (existingActive) {
        return { kind: 'reused' as const, template: existingActive };
      }

      const created = await insertNextTemplateVersionInTransaction(
        tx,
        {
          templateScope: 'THREE_KEY',
          fhincd,
          processGroup: params.targetProcessGroup,
          resourceCd,
          fkojun,
          candidateFhinmei: null
        },
        {
          name,
          items,
          visualTemplateId: source.visualTemplateId,
          selfInspectionMode: source.selfInspectionMode,
          selfInspectionFixedCount: source.selfInspectionFixedCount
        },
        { lineageLockHeld: true }
      );
      return { kind: 'created' as const, template: created };
    });

    if (outcome.kind === 'reused') {
      return {
        template: outcome.template,
        reusedExistingActive: true,
        didClone: false
      };
    }

    return {
      template: outcome.template,
      reusedExistingActive: false,
      didClone: true
    };
  }

  /**
   * キオスク検査図面テンプレの工程変更。同一系譜（全バージョン）と兄弟グループ全体に適用する。
   * Sheet の processGroupSnapshot 等の過去記録は変更しない。
   */
  async changeInspectionDrawingTemplateProcessGroup(
    templateId: string,
    newProcessGroup: PartMeasurementProcessGroup
  ) {
    if (newProcessGroup !== 'CUTTING' && newProcessGroup !== 'GRINDING') {
      throw new ApiError(400, '検査図面テンプレートは切削または研削にのみ変更できます');
    }

    const source = await this.getKioskInspectionDrawingTemplateById(templateId);
    if (source.processGroup === newProcessGroup) {
      return source;
    }

    const currentProcessGroup = source.processGroup;
    const fhincdWhere = threeKeyFhincdEqualsFilter(source.fhincd);
    const scope = {
      fhincd: fhincdWhere,
      templateScope: 'THREE_KEY',
      AND: [fkojunWhere(normalizeFkojun(source.fkojun))]
    } satisfies Prisma.PartMeasurementTemplateWhereInput;
    const conflictMessage = '変更先の工程に同じ品番・資源のテンプレートが既に存在します';
    try {
      await prisma.$transaction(async (tx) => {
        // 資源ごとの所属は有効な版で判定し、有効な版が無ければ最大の版で判定する（停止後もグループIDが残る）。
        const latestVersions = source.siblingGroupId
          ? await tx.partMeasurementTemplate.findMany({
              where: { ...scope, processGroup: currentProcessGroup },
              select: { resourceCd: true, siblingGroupId: true },
              orderBy: [{ isActive: 'desc' }, { version: 'desc' }],
              distinct: ['resourceCd']
            })
          : [];
        const resourceCds = normalizeUniqueResourceCds([
          source.resourceCd,
          ...latestVersions.filter((row) => row.siblingGroupId === source.siblingGroupId).map((row) => row.resourceCd)
        ]);
        const moveScope = { ...scope, resourceCd: { in: resourceCds } };
        const conflict = await tx.partMeasurementTemplate.findFirst({
          where: { ...moveScope, processGroup: newProcessGroup },
          select: { id: true }
        });
        if (conflict) {
          throw new ApiError(409, conflictMessage);
        }

        const updated = await tx.partMeasurementTemplate.updateMany({
          where: { ...moveScope, processGroup: currentProcessGroup },
          data: { processGroup: newProcessGroup }
        });
        if (updated.count === 0) {
          throw new ApiError(409, '工程を変更できるテンプレートがありません');
        }
        if (source.siblingGroupId) {
          await tx.partMeasurementTemplateSiblingGroup.updateMany({
            where: { id: source.siblingGroupId },
            data: { processGroup: newProcessGroup }
          });
        }
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      // 版番号のDB制約は工順を含まないため、別工順でも同じ版番号への移動はできない。
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ApiError(409, '変更先の工程に同じ品番・資源・版番号のテンプレートが既に存在します');
      }
      if (isSerializationFailure(error)) {
        throw new ApiError(409, '同時に変更されました。図面を再読み込みしてください');
      }
      throw error;
    }

    const updated = await prisma.partMeasurementTemplate.findFirstOrThrow({
      where: { id: templateId },
      include: partMeasurementTemplateFullInclude
    });
    const resourceMap = await this.loadActiveResourceCdsBySiblingGroupIds(
      updated.siblingGroupId ? [updated.siblingGroupId] : []
    );
    return this.attachSiblingGroupResourceCds(updated, resourceMap);
  }

  async setActiveVersion(templateId: string) {
    const t = await prisma.partMeasurementTemplate.findUnique({ where: { id: templateId } });
    if (!t) {
      throw new ApiError(404, 'テンプレートが見つかりません');
    }
    assertOperableProductionPartMeasurementTemplate(t);
    await prisma.$transaction(async (tx) => {
      if (isProductionThreeKeyLineage(t.templateScope, t.processGroup)) {
        await acquireThreeKeyLineageTransactionLock(tx, t.fhincd, t.processGroup, t.resourceCd);
      }
      const lineage = {
        fhincd: lineageFhincdWhere(t.templateScope, t.processGroup, t.fhincd),
        processGroup: t.processGroup,
        resourceCd: t.resourceCd,
        AND: [fkojunWhere(normalizeFkojun(t.fkojun))]
      } satisfies Prisma.PartMeasurementTemplateWhereInput;
      const detached = await hasLeftSiblingGroup(tx, t.siblingGroupId, lineage);
      await tx.partMeasurementTemplate.updateMany({ where: lineage, data: { isActive: false } });
      await tx.partMeasurementTemplate.update({
        where: { id: templateId },
        data: { isActive: true, ...(detached ? { siblingGroupId: null } : {}) }
      });
    });
    return prisma.partMeasurementTemplate.findUniqueOrThrow({
      where: { id: templateId },
      include: partMeasurementTemplateFullInclude
    });
  }
}
