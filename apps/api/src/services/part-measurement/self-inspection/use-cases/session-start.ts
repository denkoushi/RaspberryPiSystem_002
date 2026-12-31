import type { PartMeasurementProcessGroup } from '@prisma/client';

import { ApiError } from '../../../../lib/errors.js';
import { prisma } from '../../../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../../production-schedule/constants.js';
import { isUnassignedProductionSeiban } from '../../../production-schedule/row-resolver/constants.js';
import { resolveProductionSchedulePlannedQuantity } from '../../../production-schedule/self-inspection-schedule-eligibility.js';
import { resolveSeibanMachineDisplayNamesBatched } from '../../../production-schedule/seiban-machine-display-names.service.js';
import { normalizeSeibanMachineNameForPersistence } from '../../../production-schedule/seiban-machine-name-state.js';
import {
  assertScheduleRowNotSupersededOrThrow,
  verifyProductionScheduleRowOrThrow
} from '../../../production-schedule/verify-production-schedule-row.js';
import { partMeasurementTemplateFullInclude } from '../../part-measurement-template-include.js';
import { lockSelfInspectionItemBusinessKey } from '../../self-inspection-item-lock.repository.js';
import { selfInspectionInvalidationConflict } from '../../self-inspection-invalidation-errors.js';
import {
  buildSessionBusinessKey,
  usesMishimaInspectionDrawing,
  hasInspectionDrawingTemplate,
  normalizeText,
  resolveExpectedEntryCount,
  templateConfigFromTemplate
} from '../shared.js';
import {
  listSessionsSummaryInclude,
  serializeSessionSummaryWithAggregatedParticipantNames
} from '../serialization.js';
import { initialSelfInspectionWorkflow } from '../session-workflow-defaults.js';
import { isTemplateFkojunUsableForSchedule } from '../../template-fkojun-preference.js';
import { readProductionScheduleRowKeyFields } from '../../../production-schedule/production-schedule-snapshot-fields.js';

export type ResolveOrCreateSelfInspectionSessionInput = {
  templateId: string;
  productNo: string;
  processGroup: PartMeasurementProcessGroup;
  resourceCd: string;
  scheduleRowId: string;
  fseiban: string;
  fhincd?: string | null;
  fhinmei?: string | null;
  machineName?: string | null;
  clientDeviceId?: string | null;
};

export async function resolveOrCreateSelfInspectionSession(
  input: ResolveOrCreateSelfInspectionSessionInput
) {
  const productNo = normalizeText(input.productNo);
  const resourceCd = normalizeText(input.resourceCd);
  if (!productNo || !resourceCd) {
    throw new ApiError(400, '製造order と資源CDが必要です');
  }
  const template = await prisma.partMeasurementTemplate.findFirst({
    where: {
      id: input.templateId,
      isActive: true,
      processGroup: input.processGroup,
      templateScope: 'THREE_KEY'
    },
    include: partMeasurementTemplateFullInclude
  });
  if (!template) {
    throw new ApiError(404, '自主検査テンプレートが見つかりません');
  }
  if (!hasInspectionDrawingTemplate(template)) {
    throw new ApiError(409, '自主検査対象の検査図面テンプレートではありません');
  }
  const fhincdInput = normalizeText(input.fhincd);
  const fhincd = fhincdInput || template.fhincd;
  if (fhincdInput && fhincdInput !== normalizeText(template.fhincd)) {
    throw new ApiError(400, '品番がテンプレートと一致しません');
  }
  const fhinmei = normalizeText(input.fhinmei);
  if (!fhincd || !fhinmei) {
    throw new ApiError(400, '品番と品名が必要です');
  }
  const scheduleRowId = normalizeText(input.scheduleRowId);
  if (!scheduleRowId) {
    throw new ApiError(400, '日程行IDが必要です');
  }
  const fseiban = normalizeText(input.fseiban);
  if (!fseiban) {
    throw new ApiError(400, '製番が必要です');
  }
  const sharedDrawing = await usesMishimaInspectionDrawing(resourceCd, template);
  const scheduleResourceCd = sharedDrawing ? resourceCd : template.resourceCd;
  const scheduleRowData = await verifyProductionScheduleRowOrThrow(scheduleRowId, {
    productNo,
    fseiban,
    fhincd,
    resourceCd: scheduleResourceCd
  });
  const scheduleFkojun = normalizeText(String(readProductionScheduleRowKeyFields(scheduleRowData).processOrder ?? ''));
  if (!isTemplateFkojunUsableForSchedule(template.fkojun, scheduleFkojun)) {
    throw new ApiError(400, '自主検査テンプレートの工順が日程行と一致しません');
  }
  let actualResourceTemplate = template;
  if (!sharedDrawing && resourceCd !== normalizeText(template.resourceCd)) {
    if (!template.siblingGroupId) {
      throw new ApiError(400, '選択した資源はこの自主検査テンプレートに登録されていません');
    }
    const sibling = await prisma.partMeasurementTemplate.findFirst({
      where: {
        siblingGroupId: template.siblingGroupId,
        fhincd: template.fhincd,
        processGroup: template.processGroup,
        OR: normalizeText(template.fkojun)
          ? [{ fkojun: normalizeText(template.fkojun) }]
          : [{ fkojun: '' }, { fkojun: null }],
        resourceCd,
        isActive: true,
        templateScope: 'THREE_KEY'
      },
      include: partMeasurementTemplateFullInclude
    });
    if (!sibling || !hasInspectionDrawingTemplate(sibling)) {
      throw new ApiError(400, '選択した資源の有効な自主検査テンプレートがありません');
    }
    actualResourceTemplate = sibling;
  }
  const { machineNames } = await resolveSeibanMachineDisplayNamesBatched([fseiban]);
  const canonicalMachineName = normalizeSeibanMachineNameForPersistence(machineNames[fseiban]);
  const sessionBusinessKey = buildSessionBusinessKey({
    productNo,
    processGroup: input.processGroup,
    resourceCd: scheduleResourceCd,
    scheduleRowId
  });

  const sessionInclude = {
    ...listSessionsSummaryInclude,
    template: { include: partMeasurementTemplateFullInclude },
    recordApproval: { select: { id: true } }
  } as const;

  const session = await prisma.$transaction(async (tx) => {
    await lockSelfInspectionItemBusinessKey(tx, sessionBusinessKey);
    const invalidation = await tx.selfInspectionItemInvalidation.findUnique({
      where: { itemBusinessKey: sessionBusinessKey },
      select: { id: true }
    });
    if (invalidation) {
      throw selfInspectionInvalidationConflict('削除済みの自主検査アイテムは再開始できません');
    }
    const existingSession = await tx.selfInspectionSession.findUnique({
      where: { sessionBusinessKey },
      select: { plannedQuantity: true, expectedEntryCount: true }
    });
    if (!existingSession) {
      await assertScheduleRowNotSupersededOrThrow(tx, scheduleRowId);
    }
    const supplement = existingSession ? null : await tx.productionScheduleOrderSupplement.findFirst({
      where: {
        csvDashboardRowId: scheduleRowId,
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        ...(isUnassignedProductionSeiban(fseiban) ? { productNo } : {})
      },
      select: { plannedQuantity: true }
    });
    const plannedQuantity = existingSession?.plannedQuantity
      ?? resolveProductionSchedulePlannedQuantity(supplement?.plannedQuantity ?? null);
    if (plannedQuantity == null) {
      throw new ApiError(400, '指示数が補助データにないため自主検査を開始できません');
    }
    const expectedEntryCount = existingSession?.expectedEntryCount
      ?? resolveExpectedEntryCount(templateConfigFromTemplate(actualResourceTemplate), plannedQuantity);
    const startedSession = await tx.selfInspectionSession.upsert({
      where: { sessionBusinessKey },
      create: {
        sessionBusinessKey,
        templateId: actualResourceTemplate.id,
        productNo,
        processGroup: input.processGroup,
        scheduleResourceCd,
        resourceCd,
        scheduleRowId,
        fseiban,
        fhincd,
        fhinmei,
        machineName: canonicalMachineName,
        plannedQuantity,
        expectedEntryCount,
        clientDeviceId: input.clientDeviceId ?? null,
        startedAt: new Date(),
        ...initialSelfInspectionWorkflow()
      },
      update: {},
      include: sessionInclude
    });
    if (startedSession.resourceCd !== resourceCd) {
      throw new ApiError(409, `この日程は資源 ${startedSession.resourceCd} で自主検査が始まっています`);
    }
    if (sharedDrawing && startedSession.templateId !== actualResourceTemplate.id) {
      throw new ApiError(409, 'この日程は別の図面で自主検査が始まっています');
    }
    return startedSession;
  });

  return serializeSessionSummaryWithAggregatedParticipantNames(session);
}
