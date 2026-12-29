import { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { resolveProductionSchedulePlannedQuantity } from '../../production-schedule/self-inspection-schedule-eligibility.js';
import { partMeasurementTemplateFullInclude } from '../part-measurement-template-include.js';
import { assertSelfInspectionSessionActive } from '../self-inspection-invalidation-errors.js';
import { SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT } from '../self-inspection-config.js';
import {
  isSelfInspectionLotEntryRegistrationCompleteForPolicy,
  type SelfInspectionRegistrationRequirementPolicy
} from '../self-inspection-registration-policy.service.js';
import { confirmedWhere } from './entry-persistence-status.js';
import {
  assertDecimalPlacesWithinLimit,
  countDecimalPlacesString,
  isBlankValue,
  isEntryUnmodifiedSince,
  isMisalignedLegacyFullSelfInspectionSession,
  isValueWithinTolerance,
  parseDecimal,
  resolveLegacyFullSelfInspectionBlockedReason,
  type ExistingMeasurementReviewValue,
  type NormalizedMeasurementValue,
  type SelfInspectionMeasurementPayloadValue,
  type SelfInspectionTemplate,
  type SessionForEntryCountPolicy
} from './shared.js';


export async function loadSessionForMutation(
  db: Prisma.TransactionClient | typeof prisma,
  sessionId: string
) {
  let session = await db.selfInspectionSession.findUnique({
    where: { id: sessionId },
    include: {
      template: { include: partMeasurementTemplateFullInclude },
      entries: {
        select: { id: true, entryIndex: true }
      }
    }
  });
  if (!session) {
    throw new ApiError(404, '自主検査セッションが見つかりません');
  }
  assertSelfInspectionSessionActive(session);
  if (session.completedAt) {
    throw new ApiError(409, '完了済みの自主検査は編集できません');
  }
  if (isMisalignedLegacyFullSelfInspectionSession(session)) {
    const planned = resolveProductionSchedulePlannedQuantity(session.plannedQuantity);
    if (planned != null && planned <= SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT) {
      session = await db.selfInspectionSession.update({
        where: { id: sessionId },
        data: { expectedEntryCount: planned },
        include: {
          template: { include: partMeasurementTemplateFullInclude },
          entries: {
            select: { id: true, entryIndex: true }
          }
        }
      });
    }
  }
  return session;
}

export function assertSessionEntryCountWritable(session: SessionForEntryCountPolicy): void {
  const blocked = resolveLegacyFullSelfInspectionBlockedReason(session);
  if (blocked) {
    throw new ApiError(409, blocked);
  }
}

export async function lockSessionRow(db: Prisma.TransactionClient, sessionId: string) {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "SelfInspectionSession" WHERE id = ${sessionId} FOR UPDATE
  `;
  if (rows.length === 0) {
    throw new ApiError(404, '自主検査セッションが見つかりません');
  }
}

export function validateMeasurementPayload(
  template: SelfInspectionTemplate,
  values: SelfInspectionMeasurementPayloadValue[],
  existingValues: ExistingMeasurementReviewValue[] = []
): NormalizedMeasurementValue[] {
  if (values.length !== template.items.length) {
    throw new ApiError(400, '全測定点の値を送信してください');
  }
  const expectedIds = new Set(template.items.map((item) => item.id));
  const seen = new Set<string>();
  const existingByItemId = new Map(existingValues.map((value) => [value.templateItemId, value]));
  const acknowledgedAt = new Date();
  const normalized: NormalizedMeasurementValue[] = values.map((value) => {
    if (!expectedIds.has(value.templateItemId) || seen.has(value.templateItemId)) {
      throw new ApiError(400, '測定点の指定が不正です');
    }
    seen.add(value.templateItemId);
    const item = template.items.find((row) => row.id === value.templateItemId);
    if (!item) {
      throw new ApiError(400, '測定点の指定が不正です');
    }
    if (item.valueKind === 'JUDGEMENT') {
      if (!isBlankValue(value.value)) {
        throw new ApiError(400, 'OK/NG判定はOKまたはNGで入力してください');
      }
      if (value.judgementResult !== 'PASS' && value.judgementResult !== 'FAIL') {
        throw new ApiError(400, 'OK/NG判定でOKまたはNGを選択してください');
      }
      return {
        templateItemId: value.templateItemId,
        value: null,
        judgementResult: value.judgementResult,
        reviewStatus: 'NOT_REQUIRED',
        outOfToleranceAcknowledgedAt: null,
        approvedAt: null,
        approvedByUserId: null,
        approvedByUsername: null,
        approvalComment: null
      };
    }
    if (value.judgementResult != null) {
      throw new ApiError(400, '数値測定点にOK/NG判定は入力できません');
    }
    const decimalValue = parseDecimal(value.value);
    if (!isBlankValue(value.value) && decimalValue == null) {
      throw new ApiError(400, '測定値は数値で入力してください');
    }
    if (decimalValue == null) {
      throw new ApiError(400, '測定値は数値で入力してください');
    }
    if (!item.allowNegative && decimalValue.lessThan(0)) {
      throw new ApiError(400, '負の値は入力できません');
    }
    if (typeof value.value === 'string') {
      const places = countDecimalPlacesString(value.value);
      if (places > item.decimalPlaces) {
        throw new ApiError(400, `小数桁数は最大${item.decimalPlaces}桁です`);
      }
    }
    assertDecimalPlacesWithinLimit(decimalValue, item.decimalPlaces);
    const existingValue = existingByItemId.get(value.templateItemId);
    const existingSameValue =
      existingValue?.value != null && existingValue.value.equals(decimalValue);
    if (isValueWithinTolerance(item, decimalValue)) {
      return {
        templateItemId: value.templateItemId,
        value: decimalValue,
        judgementResult: null,
        reviewStatus: 'NOT_REQUIRED',
        outOfToleranceAcknowledgedAt: null,
        approvedAt: null,
        approvedByUserId: null,
        approvedByUsername: null,
        approvalComment: null
      };
    }
    if (existingSameValue && existingValue.reviewStatus !== 'NOT_REQUIRED') {
      return {
        templateItemId: value.templateItemId,
        value: decimalValue,
        judgementResult: null,
        reviewStatus: existingValue.reviewStatus,
        outOfToleranceAcknowledgedAt: existingValue.outOfToleranceAcknowledgedAt,
        approvedAt: existingValue.approvedAt,
        approvedByUserId: existingValue.approvedByUserId,
        approvedByUsername: existingValue.approvedByUsername,
        approvalComment: existingValue.approvalComment
      };
    }
    if (value.outOfToleranceAcknowledged !== true) {
      throw new ApiError(400, '公差外の測定値は確認が必要です');
    }
    return {
      templateItemId: value.templateItemId,
      value: decimalValue,
      judgementResult: null,
      reviewStatus: 'PENDING',
      outOfToleranceAcknowledgedAt: acknowledgedAt,
      approvedAt: null,
      approvedByUserId: null,
      approvedByUsername: null,
      approvalComment: null
    };
  });
  return normalized;
}

export async function assertAllEntriesReviewReady(
  db: Prisma.TransactionClient,
  sessionId: string,
  template: SelfInspectionTemplate
) {
  const entries = await db.selfInspectionLotEntry.findMany({
    where: { sessionId, ...confirmedWhere },
    include: { values: true }
  });
  for (const entry of entries) {
    const valuesByItem = new Map(entry.values.map((value) => [value.templateItemId, value]));
    for (const item of template.items) {
      const stored = valuesByItem.get(item.id);
      if (item.valueKind === 'JUDGEMENT') {
        if (stored?.judgementResult == null) {
          throw new ApiError(409, 'OK/NG判定が未登録のため完了できません');
        }
        continue;
      }
      if (stored?.value == null) {
        throw new ApiError(409, '測定値が未登録のため完了できません');
      }
      if (!isValueWithinTolerance(item, stored.value) && stored.reviewStatus !== 'APPROVED') {
        throw new ApiError(409, '公差外の測定値が未承認のため完了できません');
      }
    }
  }
}

async function loadEntryRegistrationPolicy(
  db: Prisma.TransactionClient,
  sessionId: string,
  mode: 'OPERATOR' | 'INSPECTOR',
  policy: SelfInspectionRegistrationRequirementPolicy
) {
  const confirmations = policy.requireMeasuringInstrumentTag
    ? await db.selfInspectionMeasurementOperation.findMany({
        where: { sessionId, mode, operationKind: 'ENTRY_CONFIRMED', entryIndex: { not: null } },
        orderBy: { occurredAt: 'desc' },
        select: {
          entryIndex: true,
          occurredAt: true,
          authentication: { select: { employeeId: true, employeeNfcTagUidSnapshot: true } }
        }
      })
    : [];
  const byIndex = new Map<number, typeof confirmations>();
  for (const operation of confirmations) {
    if (operation.entryIndex === null) continue;
    const history = byIndex.get(operation.entryIndex) ?? [];
    history.push(operation);
    byIndex.set(operation.entryIndex, history);
  }
  return (entryIndex: number, employeeId: string | null, judged = false) => {
    const history = byIndex.get(entryIndex);
    // 最終判定は一度だけで、判定後は再測定できない。判定分を除いて測定者と照合する。
    const index = judged ? 1 : 0;
    const measurement = history?.[index];
    if (!employeeId || !measurement || measurement.authentication.employeeNfcTagUidSnapshot !== null) return policy;
    if (mode === 'INSPECTOR' && measurement.authentication.employeeId !== employeeId) return policy;
    // 確定の順序が分からないときは免除しない。
    if (history?.[index + 1]?.occurredAt.getTime() === measurement.occurredAt.getTime() ||
        (judged && history?.[0]?.occurredAt.getTime() === measurement.occurredAt.getTime())) return policy;
    return { requireMeasuringInstrumentTag: false };
  };
}

export async function assertAllEntriesHaveRegistration(
  db: Prisma.TransactionClient,
  sessionId: string,
  registrationPolicy: SelfInspectionRegistrationRequirementPolicy
) {
  const entries = await db.selfInspectionLotEntry.findMany({
    where: { sessionId, ...confirmedWhere },
    select: {
      entryIndex: true,
      createdByEmployeeId: true,
      measuringInstrumentId: true,
      _count: { select: { instrumentUsages: true } }
    }
  });
  const policyForEntry = await loadEntryRegistrationPolicy(db, sessionId, 'OPERATOR', registrationPolicy);
  for (const entry of entries) {
    if (
      !isSelfInspectionLotEntryRegistrationCompleteForPolicy(
        { ...entry, measuringInstrumentUsageCount: entry._count.instrumentUsages },
        policyForEntry(entry.entryIndex, entry.createdByEmployeeId)
      )
    ) {
      const missing = entry.createdByEmployeeId
        ? '計測機器の使用前点検'
        : registrationPolicy.requireMeasuringInstrumentTag
          ? '測定者または計測機器の使用前点検'
          : '測定者';
      throw new ApiError(
        409,
        `入力件 ${entry.entryIndex + 1} の${missing}が未登録のため完了できません`
      );
    }
  }
}

export async function assertAllInspectorEntriesHaveRegistration(
  db: Prisma.TransactionClient,
  sessionId: string,
  registrationPolicy: SelfInspectionRegistrationRequirementPolicy
) {
  const entries = await db.selfInspectionInspectorEntry.findMany({
    where: { sessionId },
    orderBy: { entryIndex: 'asc' },
    select: {
      entryIndex: true,
      inspectorEmployeeId: true,
      measuringInstrumentId: true,
      _count: { select: { instrumentUsages: true, values: { where: { finalJudgementStatus: { not: null } } } } }
    }
  });
  const policyForEntry = await loadEntryRegistrationPolicy(db, sessionId, 'INSPECTOR', registrationPolicy);
  for (const entry of entries) {
    if (
      !isSelfInspectionLotEntryRegistrationCompleteForPolicy(
        {
          createdByEmployeeId: entry.inspectorEmployeeId,
          measuringInstrumentId: entry.measuringInstrumentId,
          measuringInstrumentUsageCount: entry._count.instrumentUsages
        },
        policyForEntry(entry.entryIndex, entry.inspectorEmployeeId, entry._count.values > 0)
      )
    ) {
      const missing = entry.inspectorEmployeeId
        ? '計測機器の使用前点検'
        : registrationPolicy.requireMeasuringInstrumentTag
          ? '検査員または計測機器の使用前点検'
          : '検査員';
      throw new ApiError(
        409,
        `検査員入力件 ${entry.entryIndex + 1} の${missing}が未登録のため完了できません`
      );
    }
  }
}

type SavedMeasurementValues = {
  values: Pick<Prisma.SelfInspectionMeasurementValueGetPayload<object>, 'templateItemId' | 'value' | 'judgementResult'>[];
};

function describeLotEntryValuesMismatch(
  existing: SavedMeasurementValues,
  normalized: NormalizedMeasurementValue[]
): string | null {
  if (existing.values.length !== normalized.length) {
    return '他端末で既に登録された入力と競合しています';
  }
  const existingByItem = new Map(existing.values.map((value) => [value.templateItemId, value]));
  for (const value of normalized) {
    const existingValue = existingByItem.get(value.templateItemId);
    if (!existingValue) {
      return '他端末で既に登録された入力と競合しています';
    }
    if (existingValue.judgementResult !== value.judgementResult) {
      return '他端末で既に登録された判定と競合しています';
    }
    if (existingValue.value == null || value.value == null) {
      if (existingValue.value === value.value) continue;
      return '他端末で既に登録された測定値と競合しています';
    }
    if (!existingValue.value.equals(value.value)) {
      return '他端末で既に登録された測定値と競合しています';
    }
  }
  return null;
}

export function assertLotEntryValuesMatchPayload(
  existing: SavedMeasurementValues,
  normalized: NormalizedMeasurementValue[]
) {
  const mismatch = describeLotEntryValuesMismatch(existing, normalized);
  if (mismatch) throw new ApiError(409, mismatch);
}

/**
 * 版は古いが、もう入っている保存の送り直しか(最後に書いたのが同じ測定者認証で、中身も同じ)。
 * 通信が切れると返事だけが失われ、アプリやブラウザーが同じ保存をもう一度送る。
 * 断ると端末は新しい版を知れず、その後の保存も断られ続ける。
 */
export async function isResentLotEntry(
  db: Prisma.TransactionClient,
  existing: Prisma.SelfInspectionLotEntryGetPayload<{ include: { values: true } }>,
  normalized: NormalizedMeasurementValue[],
  ifUnmodifiedSince: string | null | undefined,
  authenticationId: string
): Promise<boolean> {
  if (isEntryUnmodifiedSince(ifUnmodifiedSince, existing.updatedAt)) return false;
  if (describeLotEntryValuesMismatch(existing, normalized)) return false;
  const acknowledged = new Map(existing.values.map((value) => [value.templateItemId, value.outOfToleranceAcknowledgedAt != null]));
  if (normalized.some((value) => acknowledged.get(value.templateItemId) !== (value.outOfToleranceAcknowledgedAt != null))) return false;
  const last = await db.selfInspectionMeasurementOperation.findFirst({
    where: {
      sessionId: existing.sessionId, mode: 'OPERATOR', entryIndex: existing.entryIndex,
      operationKind: { in: ['DRAFT_AUTOSAVED', 'ENTRY_CONFIRMED'] }
    },
    orderBy: { occurredAt: 'desc' },
    select: { authenticationId: true }
  });
  return last?.authenticationId === authenticationId;
}
