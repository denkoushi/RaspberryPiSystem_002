import { getResourceCategoryPolicy, isProductionScheduleGrindingResourceCd, type ResourceCategoryPolicy } from '../../production-schedule/policies/resource-category-policy.service.js';
import type { ProductionSchedulePlant } from '@raspi-system/shared-types';
import { getSendaiResourceCds } from '../../production-schedule/resource-master.service.js';
import { planningPlantScope } from '../../production-schedule/grinding-planning-board/shared.js';
import { Prisma } from '@prisma/client';
import type {
  PartMeasurementProcessGroup,
  InspectionResult,
  SelfInspectionMeasurementReviewStatus,
  SelfInspectionMode
} from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { resolveProductionSchedulePlannedQuantity } from '../../production-schedule/self-inspection-schedule-eligibility.js';
import { partMeasurementTemplateFullInclude } from '../part-measurement-template-include.js';
import {
  isSessionCompletionReady,
  tryResolveExpectedEntryCount,
  type SelfInspectionTemplateConfig,
  SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT
} from '../self-inspection-config.js';


export type SelfInspectionTemplate = Prisma.PartMeasurementTemplateGetPayload<{
  include: typeof partMeasurementTemplateFullInclude;
}>;

/** 資源CDが仙台の機械か。工場の分け方は製番ボードと同じ planningPlantScope に従う。 */
export function isSendaiResourceCd(sendai: ReadonlySet<string>, resourceCd: string | null | undefined) {
  return planningPlantScope(sendai, 'sendai').includes(resourceCd ?? '');
}

/** 資源CDから自主検査の工程区分を決める。 */
export function processGroupForResourceCd(resourceCd: string, policy: ResourceCategoryPolicy) {
  return isProductionScheduleGrindingResourceCd(resourceCd, policy) ? 'GRINDING' as const : 'CUTTING' as const;
}

// 三島の兄弟資源への切替とは区別し、仙台では日程行の資源のまま三島の図面を使う。
export async function usesMishimaInspectionDrawing(
  resourceCd: string,
  template: Pick<SelfInspectionTemplate, 'resourceCd' | 'processGroup'>
) {
  if (resourceCd === normalizeText(template.resourceCd)) return false;
  const sendai = await getSendaiResourceCds();
  if (!isSendaiResourceCd(sendai, resourceCd)) return false;
  const policy = await getResourceCategoryPolicy({});
  const processGroup = processGroupForResourceCd(resourceCd, policy);
  if (isSendaiResourceCd(sendai, template.resourceCd) || template.processGroup !== processGroup) {
    throw new ApiError(400, '日程行の工程に対応する三島の検査図面を選択してください');
  }
  return true;
}

export async function inspectionResourceFilter(plant: ProductionSchedulePlant) {
  const codes = [...await getSendaiResourceCds()];
  return plant === 'sendai'
    ? { in: codes, mode: 'insensitive' as const }
    : { notIn: codes, mode: 'insensitive' as const };
}

export function normalizeText(value: string | null | undefined): string {
  return (value ?? '').trim();
}

export function isBlankValue(value: string | number | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  return false;
}

export function countDecimalPlacesString(raw: string): number {
  const s = raw.trim();
  const i = s.indexOf('.');
  if (i < 0) return 0;
  return s.length - i - 1;
}

export function assertDecimalPlacesWithinLimit(decimalValue: Prisma.Decimal, decimalPlaces: number): void {
  const quantized = decimalValue.toDecimalPlaces(decimalPlaces, Prisma.Decimal.ROUND_HALF_UP);
  if (!decimalValue.equals(quantized)) {
    throw new ApiError(400, `小数桁数は最大${decimalPlaces}桁です`);
  }
}

export function isValueWithinTolerance(
  item: {
    lowerLimit: Prisma.Decimal | null;
    upperLimit: Prisma.Decimal | null;
    depthMode?: 'MEASURED' | 'THROUGH' | string | null;
  },
  decimalValue: Prisma.Decimal
): boolean {
  if (String(item.depthMode ?? 'MEASURED').toUpperCase() === 'THROUGH') {
    return true;
  }
  if (item.lowerLimit == null || item.upperLimit == null) {
    return false;
  }
  const lower = item.lowerLimit;
  const upper = item.upperLimit;
  const ordered = lower.lessThanOrEqualTo(upper);
  const lo = ordered ? lower : upper;
  const hi = ordered ? upper : lower;
  return decimalValue.greaterThanOrEqualTo(lo) && decimalValue.lessThanOrEqualTo(hi);
}

export function parseDecimal(value: string | number | null | undefined): Prisma.Decimal | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return new Prisma.Decimal(String(value));
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return new Prisma.Decimal(trimmed);
  } catch {
    return null;
  }
}

export function hasInspectionDrawingTemplate(template: {
  isActive: boolean;
  visualTemplate: Pick<NonNullable<SelfInspectionTemplate['visualTemplate']>, 'drawingImageRelativePath'> | null;
  items: ReadonlyArray<Pick<SelfInspectionTemplate['items'][number],
    'markerXRatio' | 'markerYRatio' | 'lowerLimit' | 'upperLimit' | 'valueKind'
  >>;
}): boolean {
  if (!template.isActive || !template.visualTemplate?.drawingImageRelativePath?.trim()) return false;
  return template.items.length > 0 && template.items.every((item) => {
    if (item.markerXRatio == null || item.markerYRatio == null) return false;
    return item.valueKind === 'JUDGEMENT' || (item.lowerLimit != null && item.upperLimit != null);
  });
}

export function serializeProcessGroup(processGroup: PartMeasurementProcessGroup): 'cutting' | 'grinding' {
  return processGroup === 'GRINDING' ? 'grinding' : 'cutting';
}

export function templateConfigFromTemplate(template: {
  selfInspectionMode: SelfInspectionMode;
  selfInspectionFixedCount?: number | null;
  selfInspectionSampleSize?: number | null;
}): SelfInspectionTemplateConfig {
  return {
    selfInspectionMode: template.selfInspectionMode,
    selfInspectionFixedCount: template.selfInspectionFixedCount ?? null,
    selfInspectionSampleSize: template.selfInspectionSampleSize ?? null
  };
}

export function buildSessionBusinessKey(input: {
  productNo: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  scheduleRowId: string;
}): string {
  return [
    normalizeText(input.productNo),
    input.processGroup,
    normalizeText(input.resourceCd),
    normalizeText(input.scheduleRowId)
  ].join('::');
}

export type SessionForEntryCountPolicy = {
  expectedEntryCount: number;
  plannedQuantity: number;
  template: SelfInspectionTemplateConfig;
};

export function isMisalignedLegacyFullSelfInspectionSession(session: SessionForEntryCountPolicy): boolean {
  if (session.template.selfInspectionMode !== 'FULL') {
    return false;
  }
  const planned = resolveProductionSchedulePlannedQuantity(session.plannedQuantity);
  if (planned == null) {
    return false;
  }
  return session.expectedEntryCount < planned;
}

/** 旧形式で指示数が上限超・必要件数が食い違うセッション（再作成が必要） */
export function resolveLegacyFullSelfInspectionBlockedReason(
  session: SessionForEntryCountPolicy
): string | null {
  if (!isMisalignedLegacyFullSelfInspectionSession(session)) {
    return null;
  }
  const planned = resolveProductionSchedulePlannedQuantity(session.plannedQuantity);
  if (planned != null && planned > SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT) {
    return (
      `このセッションは旧形式のため、指示数 ${planned} 件の全数検査を完了できません。` +
      '生産日程から自主検査をやり直し、新しいセッションを作成してください。'
    );
  }
  return null;
}

/** 入力件の上限・完了判定の必要件数（修復後は expected と一致） */
export function resolveRequiredEntryCountForCompletion(session: SessionForEntryCountPolicy): number {
  if (session.template.selfInspectionMode !== 'FULL') {
    return session.expectedEntryCount;
  }
  const planned = resolveProductionSchedulePlannedQuantity(session.plannedQuantity);
  if (planned == null) {
    return session.expectedEntryCount;
  }
  return Math.max(session.expectedEntryCount, planned);
}

export function enrichSessionEntryCountFields<
  T extends SessionForEntryCountPolicy
>(session: T) {
  const requiredEntryCount = resolveRequiredEntryCountForCompletion(session);
  return {
    requiredEntryCount,
    entryCountBlockedReason: resolveLegacyFullSelfInspectionBlockedReason(session)
  };
}

export function isEntryUnmodifiedSince(
  ifUnmodifiedSince: string | null | undefined,
  entryUpdatedAt: Date | null
): boolean {
  const clientAt = ifUnmodifiedSince == null ? null : new Date(ifUnmodifiedSince);
  if (clientAt && Number.isNaN(clientAt.getTime())) {
    throw new ApiError(400, 'ifUnmodifiedSince の形式が不正です');
  }
  return clientAt?.getTime() === entryUpdatedAt?.getTime();
}

export function assertEntryUnmodifiedSince(
  ifUnmodifiedSince: string | null | undefined,
  entryUpdatedAt: Date | null
): void {
  if (!isEntryUnmodifiedSince(ifUnmodifiedSince, entryUpdatedAt)) {
    throw new ApiError(409, '他端末で更新されています。再読み込みしてください。');
  }
}

export function resolveExpectedEntryCount(template: SelfInspectionTemplateConfig, plannedQuantity: number): number {
  const count = tryResolveExpectedEntryCount(template, plannedQuantity);
  if (count != null) {
    return count;
  }
  throw new ApiError(400, '自主検査の必要件数を決定できません');
}

export type SelfInspectionStatusDto = 'not_started' | 'in_progress' | 'review_pending' | 'completed';

export type SelfInspectionInspectorMeasurementState =
  | 'not_required'
  | 'pending'
  | 'in_progress'
  | 'complete';

export type SelfInspectionMeasurementPayloadValue = {
  templateItemId: string;
  value?: string | number | null;
  judgementResult?: InspectionResult | null;
  outOfToleranceAcknowledged?: boolean;
};

export type ExistingMeasurementReviewValue = {
  templateItemId: string;
  value: Prisma.Decimal | null;
  judgementResult: InspectionResult | null;
  reviewStatus: SelfInspectionMeasurementReviewStatus;
  outOfToleranceAcknowledgedAt: Date | null;
  approvedAt: Date | null;
  approvedByUserId: string | null;
  approvedByUsername: string | null;
  approvalComment: string | null;
};

export type NormalizedMeasurementValue = ExistingMeasurementReviewValue;

export type { InspectorEntryValueCompletionSource } from './inspector-slot-state.js';
export { buildInspectorMeasurementCompletion } from './inspector-slot-state.js';

export function resolveStatus(input: {
  completedEntryCount: number;
  completedAt: Date | null;
  /** DRAFT|CONFIRMED いずれかの lot entry が1件以上あるか（仕掛中一覧表示用） */
  hasAnyLotEntry?: boolean;
  pendingReviewCount?: number;
  entryIndices?: number[];
  completionPolicy?: SessionForEntryCountPolicy;
}): SelfInspectionStatusDto {
  const {
    completedEntryCount,
    completedAt,
    hasAnyLotEntry = completedEntryCount > 0,
    pendingReviewCount = 0,
    entryIndices,
    completionPolicy
  } = input;
  if (completedAt) return 'completed';
  if (!hasAnyLotEntry) return 'not_started';
  if (completedEntryCount > 0 && pendingReviewCount > 0 && entryIndices && completionPolicy) {
    const templateConfig = templateConfigFromTemplate(completionPolicy.template);
    if (isSessionCompletionReady(templateConfig, completionPolicy.plannedQuantity, entryIndices)) {
      return 'review_pending';
    }
  }
  return 'in_progress';
}

export function sessionForEntryCountPolicy(session: {
  expectedEntryCount: number;
  plannedQuantity: number;
  template: {
    selfInspectionMode: SelfInspectionMode;
    selfInspectionFixedCount?: number | null;
    selfInspectionSampleSize?: number | null;
  };
}): SessionForEntryCountPolicy {
  return {
    expectedEntryCount: session.expectedEntryCount,
    plannedQuantity: session.plannedQuantity,
    template: templateConfigFromTemplate(session.template)
  };
}
