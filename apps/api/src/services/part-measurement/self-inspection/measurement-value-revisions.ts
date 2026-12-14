import type {
  Prisma,
  SelfInspectionInspectorEntry,
  SelfInspectionInspectorMeasurementValue,
  SelfInspectionLotEntry,
  SelfInspectionMeasurementValue
} from '@prisma/client';

import { isConfirmed } from './entry-persistence-status.js';
import type { MeasurementActorAuthenticationContext } from './measurement-actor-authentication.js';
import type { NormalizedMeasurementValue } from './shared.js';

type SavedEntry =
  | (Pick<SelfInspectionLotEntry, 'sessionId' | 'entryIndex' | 'persistenceStatus'> & {
      values: SelfInspectionMeasurementValue[];
    })
  | (Pick<SelfInspectionInspectorEntry, 'sessionId' | 'entryIndex'> & {
      values: SelfInspectionInspectorMeasurementValue[];
    });

/** 現在値の置換と同じセッションロック・トランザクション内で、変更点だけを追記する。 */
export async function appendMeasurementValueRevisions(
  tx: Prisma.TransactionClient,
  entry: SavedEntry,
  values: Pick<NormalizedMeasurementValue, 'templateItemId' | 'value' | 'judgementResult'>[],
  actor: MeasurementActorAuthenticationContext | { paperOcrReviewId: string; employeeNameSnapshot: string | null }
) {
  if ('persistenceStatus' in entry && !isConfirmed(entry.persistenceStatus)) return;

  const previous = new Map(entry.values.map((row) => [row.templateItemId, row] as const));
  const data: Prisma.SelfInspectionMeasurementValueRevisionCreateManyInput[] = [];
  for (const next of values) {
    const row = previous.get(next.templateItemId);
    if (!row) continue;
    const operator = 'value' in row;
    const previousValue = operator ? row.value : row.inspectorValue;
    const previousJudgementResult = operator ? row.judgementResult : row.inspectorJudgementResult;
    const sameValue = previousValue == null || next.value == null
      ? previousValue === next.value
      : previousValue.equals(next.value);
    if (sameValue && previousJudgementResult === next.judgementResult) continue;

    data.push({
      sessionId: entry.sessionId,
      mode: operator ? 'OPERATOR' : 'INSPECTOR',
      entryIndex: entry.entryIndex,
      templateItemId: row.templateItemId,
      previousValue,
      previousJudgementResult,
      previousReviewStatus: operator ? row.reviewStatus : null,
      previousFinalReviewStatus: operator ? row.finalReviewStatus : row.finalJudgementStatus,
      previousApprovedAt: operator ? row.approvedAt : null,
      previousApprovedByUserId: operator ? row.approvedByUserId : null,
      previousApprovedByUsername: operator ? row.approvedByUsername : null,
      previousApprovalComment: operator ? row.approvalComment : null,
      previousOutOfToleranceAcknowledgedAt: operator ? row.outOfToleranceAcknowledgedAt : null,
      changedAt: new Date(),
      newValue: next.value,
      newJudgementResult: next.judgementResult,
      employeeNameSnapshot: actor.employeeNameSnapshot,
      ...('id' in actor ? { authenticationId: actor.id } : { paperOcrReviewId: actor.paperOcrReviewId })
    });
  }
  if (data.length > 0) {
    await tx.selfInspectionMeasurementValueRevision.createMany({ data });
  }
}
