import { isConfirmed } from './self-inspection/entry-persistence-status.js';
import {
  buildInspectorMeasurementCompletion,
  resolveRequiredEntryCountForCompletion,
  templateConfigFromTemplate,
} from './self-inspection/shared.js';
import type { ProductionScheduleResourceNameMap } from '../production-schedule/resource-master.service.js';
import {
  resolveSelfInspectionMachineBoardOutcome,
  type SelfInspectionMachineBoardMeasurementOutcome,
} from './self-inspection-machine-board-outcome.js';
import type { SelfInspectionMachineBoardAggregationRow } from './self-inspection-machine-board-aggregation.js';
import type { SelfInspectionMachineBoardCard } from './self-inspection-machine-board.types.js';
import type { SelfInspectionMachineBoardActiveSession } from './self-inspection-machine-board-active.repository.js';
import { countMachineBoardRejections } from './self-inspection-machine-board-rejections.js';
import { resolveSelfInspectionMachineBoardResourceDisplayName } from './self-inspection-machine-board-resource-name.js';

export { resolveSelfInspectionMachineBoardResourceDisplayName } from './self-inspection-machine-board-resource-name.js';

export type SelfInspectionMachineBoardActiveSessionTransformOptions = {
  /** session.machineName が未保存／未登録のときに使う製番別 fallback。 */
  machineNameByFseiban?: Readonly<Record<string, string | null | undefined>>;
  /** 資源CDごとの日本語名。未登録時は CD 自体へ fallback する。 */
  resourceNameMap?: ProductionScheduleResourceNameMap;
};

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function normalizeResourceCd(value: string | null | undefined): string {
  return normalizeText(value).toUpperCase();
}

function finiteNonNegative(value: number | null | undefined, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(0, Math.floor(value as number));
}

function resolveMachineName(
  session: SelfInspectionMachineBoardActiveSession,
  machineNameByFseiban: Readonly<Record<string, string | null | undefined>> | undefined
): string | null {
  const snapshot = normalizeText(session.machineName);
  if (snapshot.length > 0) {
    return snapshot;
  }
  const fseiban = normalizeText(session.fseiban);
  const fallback = normalizeText(fseiban ? machineNameByFseiban?.[fseiban] : undefined);
  return fallback.length > 0 ? fallback : null;
}

export function toMachineBoardOutcomeInput(
  session: Pick<
    SelfInspectionMachineBoardActiveSession,
    'entries' | 'inspectorEntries' | 'completedAt' | 'inspectorRemeasurementRequiredAt' |
    'recordApproval' | 'template' | 'plannedQuantity'
  >,
  requiredEntryCount: number
) {
  const confirmedEntries = session.entries.filter((entry) => isConfirmed(entry.persistenceStatus));
  const values = confirmedEntries.flatMap((entry) => entry.values);
  const pendingReviewCount = values.filter((value) => {
    const finalStatus = normalizeText(value.finalReviewStatus).toUpperCase();
    return finalStatus.length > 0 ? finalStatus === 'PENDING' : value.reviewStatus === 'PENDING';
  }).length;
  const directFailCount = values.filter((value) => value.judgementResult === 'FAIL').length;
  const rejectedCount = countMachineBoardRejections(confirmedEntries, session.inspectorEntries);
  const measurementOutcomes: SelfInspectionMachineBoardMeasurementOutcome[] = values.map(
    (value) => ({
      judgementResult: value.judgementResult,
      reviewStatus: value.reviewStatus,
      finalReviewStatus: value.finalReviewStatus,
    })
  );
  const inspectorMeasurement = buildInspectorMeasurementCompletion({
    inspectorRemeasurementRequiredAt: session.inspectorRemeasurementRequiredAt,
    recordApproval: session.recordApproval,
    completedAt: session.completedAt,
    template: {
      ...templateConfigFromTemplate(session.template),
      itemIds: session.template.items.map((item) => item.id),
    },
    plannedQuantity: session.plannedQuantity,
    operatorEntries: session.entries,
    inspectorEntries: session.inspectorEntries,
  });
  const entryCountComplete = confirmedEntries.length >= requiredEntryCount;
  return {
    confirmedEntryCount: confirmedEntries.length,
    completedEntryCount: confirmedEntries.length,
    requiredEntryCount,
    completedAt: session.completedAt,
    hasAnyLotEntry: session.entries.length > 0,
    pendingReviewCount,
    directFailCount,
    rejectedCount,
    judgementResults: values.map((value) => value.judgementResult),
    reviewStatuses: values.map((value) => value.reviewStatus),
    finalReviewStatuses: values.map((value) => value.finalReviewStatus),
    measurementOutcomes,
    inspectorMeasurementState: inspectorMeasurement.state,
    inspectorProgress: session.inspectorRemeasurementRequiredAt
      ? {
          confirmedEntryCount: inspectorMeasurement.slotStates.filter(
            (slot) => slot.operatorState === 'confirmed' && slot.inspectorState === 'complete'
          ).length,
          requiredEntryCount: inspectorMeasurement.requiredEntryCount,
        }
      : undefined,
    finalizationPending:
      session.completedAt == null &&
      (inspectorMeasurement.state === 'complete' ||
        (inspectorMeasurement.state === 'not_required' && entryCountComplete)),
    inspectorMeasurementInProgress:
      inspectorMeasurement.state === 'pending' || inspectorMeasurement.state === 'in_progress',
  };
}

/**
 * active session snapshot を既存カード集約の入力へ変換する DB 非依存関数。
 *
 * セッションの `machineName` は開始時 snapshot を優先し、欠損時だけ製番 lookup
 * を使う。作業者の進捗・判定は CONFIRMED のみ集計する。
 */
export function mapSelfInspectionMachineBoardActiveSessionsToAggregationRows(
  sessions: readonly SelfInspectionMachineBoardActiveSession[],
  options: SelfInspectionMachineBoardActiveSessionTransformOptions = {}
): SelfInspectionMachineBoardAggregationRow[] {
  return sessions.map((session) => {
    const fseiban = normalizeText(session.fseiban);
    const resourceCd = normalizeResourceCd(session.resourceCd);
    const requiredEntryCount = Math.max(
      1,
      finiteNonNegative(
        resolveRequiredEntryCountForCompletion({
          expectedEntryCount: session.expectedEntryCount,
          plannedQuantity: session.plannedQuantity,
          template: session.template,
        }),
        1
      )
    );
    const scheduleRowId = normalizeText(session.scheduleRowId) || `active-session:${session.id}`;
    const machineName = resolveMachineName(session, options.machineNameByFseiban);
    const input = toMachineBoardOutcomeInput(session, requiredEntryCount);
    const outcome = resolveSelfInspectionMachineBoardOutcome(input, input.inspectorMeasurementState);

    return {
      scheduleRowId,
      fseiban,
      productNo: normalizeText(session.productNo),
      fhincd: normalizeText(session.fhincd),
      fhinmei: normalizeText(session.fhinmei) || normalizeText(session.fhincd),
      machineName,
      normalizedMachineName: undefined,
      resourceCd,
      resourceDisplayName: resolveSelfInspectionMachineBoardResourceDisplayName(
        resourceCd,
        options.resourceNameMap
      ),
      dueDate: null,
      isScheduled: false,
      confirmedEntryCount: input.confirmedEntryCount,
      completedEntryCount: input.confirmedEntryCount,
      requiredEntryCount,
      outcome,
      inspectorProgress: input.inspectorProgress,
      completedAt: outcome === 'pass' ? session.completedAt ?? undefined : undefined,
      updatedAt: session.updatedAt,
      sessionId: session.id,
    };
  });
}

export const buildSelfInspectionMachineBoardActiveAggregationRows =
  mapSelfInspectionMachineBoardActiveSessionsToAggregationRows;

/** active-session カードを最新更新順へ並べる。同時刻は内部キーで決定的にする。 */
export function compareSelfInspectionMachineBoardActiveCardsByUpdatedAt(
  a: SelfInspectionMachineBoardCard,
  b: SelfInspectionMachineBoardCard
): number {
  const updatedAtDiff = (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0);
  return updatedAtDiff || a.cardKey.localeCompare(b.cardKey);
}
