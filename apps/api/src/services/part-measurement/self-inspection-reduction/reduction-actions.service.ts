import type { Prisma, SelfInspectionChangePointKind } from '@prisma/client';
import {
  SELF_INSPECTION_REDUCTION_VERDICT_LABELS,
  judgeSelfInspectionReduction,
  selfInspectionReductionLevelLabel,
  type SelfInspectionReductionCpkThreshold,
  type SelfInspectionReductionLevel,
  isSelfInspectionReductionAlreadyApproved
} from '@raspi-system/shared-types';

import { lockByTextKey } from '../../../lib/advisory-lock.js';
import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { parseSelfInspectionModeDto } from '../self-inspection-config.js';

import type { ReductionPartKeyFilter } from './reduction-insights.service.js';
import { getSelfInspectionReductionInsights } from './reduction-insights.service.js';
import { getSelfInspectionReductionPolicy, requireActiveEmployeeByName, requireActiveEmployeeByTag } from './reduction-policy.service.js';

export async function recordSelfInspectionChangePoint(input: {
  key: ReductionPartKeyFilter;
  kind: SelfInspectionChangePointKind;
  clientDeviceId: string | null;
} & ({ employeeTagUid: string } | { employeeId: string })) {
  const employee = 'employeeId' in input ? await requireActiveEmployeeByName(input) : await requireActiveEmployeeByTag(input.employeeTagUid);
  const row = await prisma.selfInspectionChangePoint.create({
    data: {
      fhincd: input.key.fhincd,
      processGroup: input.key.processGroup,
      resourceCd: input.key.resourceCd,
      kind: input.kind,
      recordedByEmployeeId: employee.id,
      recordedByEmployeeCodeSnapshot: employee.employeeCode,
      recordedByEmployeeNameSnapshot: employee.displayName,
      clientDeviceId: input.clientDeviceId
    }
  });
  return {
    id: row.id,
    kind: row.kind,
    occurredAt: row.occurredAt.toISOString(),
    recordedByName: row.recordedByEmployeeNameSnapshot
  };
}

/**
 * 検査レベル変更の承認を記録する（運用A: 記録のみ）。
 * 画面で見た判定を、同じ期間・同じ Cpk 基準でサーバー側でも再判定してから保存する。
 */
export async function recordSelfInspectionLevelDecision(input: {
  key: ReductionPartKeyFilter;
  direction: 'reduce' | 'restore';
  expectedTarget: SelfInspectionReductionLevel;
  periodDays: number;
  cpkThreshold: SelfInspectionReductionCpkThreshold;
  clientDeviceId: string | null;
} & ({ approverEmployeeTagUid: string } | { employeeId: string })) {
  const employee = 'employeeId' in input ? await requireActiveEmployeeByName(input) : await requireActiveEmployeeByTag(input.approverEmployeeTagUid);
  const approvers = await prisma.selfInspectionReductionApprover.findMany({ select: { employeeId: true } });
  if (approvers.length === 0) {
    throw new ApiError(409, '承認できる人が設定されていません。判定設定で追加してください');
  }
  if (!approvers.some((approver) => approver.employeeId === employee.id)) {
    throw new ApiError(403, `${employee.displayName} は承認できる人に登録されていません`);
  }

  const savedPolicy = await getSelfInspectionReductionPolicy();
  const policy = {
    cpkThreshold: input.cpkThreshold,
    requiredConsecutiveLots: savedPolicy.requiredConsecutiveLots,
    minimumSampleCount: savedPolicy.minimumSampleCount,
    resetStreakOnChangePoint: savedPolicy.resetStreakOnChangePoint
  };
  const insights = await getSelfInspectionReductionInsights({ periodDays: input.periodDays, key: input.key });
  const part = insights.parts[0];
  if (!part) {
    throw new ApiError(404, '期間内に完了した自主検査の記録がありません');
  }
  if (!part.templateId) {
    throw new ApiError(409, '有効な検査テンプレートがないため承認できません');
  }
  const judgement = judgeSelfInspectionReduction(part.metrics, policy);
  if (judgement.verdict !== input.direction || !judgement.target) {
    throw new ApiError(
      409,
      `いまの判定は「${SELF_INSPECTION_REDUCTION_VERDICT_LABELS[judgement.verdict]}」のため承認できません`
    );
  }

  const from = part.metrics.level;
  const to = judgement.target;
  if (input.expectedTarget.mode !== to.mode || input.expectedTarget.fixedCount !== to.fixedCount) {
    throw new ApiError(409, '変更先が変わりました。最新の判定を確認してから承認してください');
  }
  const previous = part.latestDecision;
  const alreadyApproved = 'この検査レベルの変更は承認済みです';
  if (isSelfInspectionReductionAlreadyApproved(previous, input.direction, from, to)) {
    throw new ApiError(409, alreadyApproved);
  }
  const metricsSnapshot = {
    periodDays: input.periodDays,
    policy,
    metrics: part.metrics,
    checks: judgement.checks,
    effectiveConsecutivePassLots: judgement.effectiveConsecutivePassLots,
    worstItemKey: part.worstItemKey,
    lotCount: part.lotCount
  } satisfies Prisma.InputJsonValue;

  const change = {
    ...input.key,
    templateIdSnapshot: part.templateId,
    direction: input.direction === 'restore' ? 'RESTORE' : 'REDUCE',
    fromMode: parseSelfInspectionModeDto(from.mode),
    fromFixedCount: from.fixedCount,
    toMode: parseSelfInspectionModeDto(to.mode),
    toFixedCount: to.fixedCount
  } satisfies Prisma.SelfInspectionLevelDecisionWhereInput;

  const row = await prisma.$transaction(async (tx) => {
    const lockKey = JSON.stringify(['self-inspection-level-decision', input.key.fhincd, input.key.processGroup, input.key.resourceCd]);
    await lockByTextKey(tx, lockKey);
    const latest = await tx.selfInspectionLevelDecision.findFirst({
      where: input.key,
      orderBy: { decidedAt: 'desc' },
      select: {
        templateIdSnapshot: true,
        direction: true,
        fromMode: true,
        fromFixedCount: true,
        toMode: true,
        toFixedCount: true
      }
    });
    if (
      latest?.templateIdSnapshot === change.templateIdSnapshot &&
      latest.direction === change.direction &&
      latest.fromMode === change.fromMode &&
      latest.fromFixedCount === change.fromFixedCount &&
      latest.toMode === change.toMode &&
      latest.toFixedCount === change.toFixedCount
    ) {
      throw new ApiError(409, alreadyApproved);
    }

    return tx.selfInspectionLevelDecision.create({
      data: {
        ...change,
        templateVersionSnapshot: part.templateVersion,
        cpkThreshold: input.cpkThreshold,
        metricsSnapshot,
        approverEmployeeId: employee.id,
        approverEmployeeCodeSnapshot: employee.employeeCode,
        approverEmployeeNameSnapshot: employee.displayName,
        clientDeviceId: input.clientDeviceId
      }
    });
  }, { isolationLevel: 'ReadCommitted' });

  return {
    id: row.id,
    direction: input.direction,
    fromLabel: selfInspectionReductionLevelLabel(from),
    toLevel: to,
    toLabel: selfInspectionReductionLevelLabel(to),
    decidedAt: row.decidedAt.toISOString(),
    approverName: employee.displayName
  };
}
