import { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { isUnassignedProductionSeiban } from '../production-schedule/row-resolver/constants.js';
import { resolveProductionSchedulePlannedQuantity } from '../production-schedule/self-inspection-schedule-eligibility.js';
import {
  assertScheduleRowNotSupersededOrThrow,
  verifyProductionScheduleRowOrThrow
} from '../production-schedule/verify-production-schedule-row.js';

import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';
import { resetSelfInspectionMachineBoardScheduleRowCaches } from './self-inspection-machine-board-cache-invalidation.js';
import {
  assertSelfInspectionSessionActive,
  selfInspectionInvalidationConflict
} from './self-inspection-invalidation-errors.js';
import { lockSelfInspectionItemBusinessKey } from './self-inspection-item-lock.repository.js';
import { SelfInspectionPaperQrCodec } from './self-inspection-paper-qr-codec.js';
import { initialSelfInspectionWorkflow } from './self-inspection/session-workflow-defaults.js';
import { buildSessionBusinessKey, normalizeText, usesMishimaInspectionDrawing } from './self-inspection/shared.js';
import {
  buildSelfInspectionPaperReportPagePlans,
  assertTemplateSupportsSelfInspectionPaperReport
} from './self-inspection-paper-report-planner.js';
import {
  isFullSelfInspectionPlannedQuantityWithinLimit,
  SELF_INSPECTION_FULL_MODE_PLANNED_QUANTITY_LIMIT_MESSAGE,
  SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT,
  tryResolveExpectedEntryCount
} from './self-inspection-config.js';
import { isTemplateFkojunUsableForSchedule } from './template-fkojun-preference.js';
import { readProductionScheduleRowKeyFields } from '../production-schedule/production-schedule-snapshot-fields.js';

const paperReportPrintInclude = {
  session: true,
  template: {
    include: partMeasurementTemplateFullInclude
  },
  pages: {
    orderBy: { pageNumber: 'asc' as const }
  }
} as const;

export type SelfInspectionPaperReportForPrint = Prisma.SelfInspectionPaperReportGetPayload<{
  include: typeof paperReportPrintInclude;
}>;

export type IssueSelfInspectionPaperReportInput = {
  templateId: string;
  productNo: string;
  scheduleRowId: string;
  fseiban: string;
  fhincd: string;
  fhinmei: string;
  resourceCd: string;
  machineName?: string | null;
  clientDeviceId?: string | null;
};

export class SelfInspectionPaperReportIssueService {
  constructor(private readonly qrCodec = new SelfInspectionPaperQrCodec()) {}

  async issue(input: IssueSelfInspectionPaperReportInput): Promise<SelfInspectionPaperReportForPrint> {
    const template = await prisma.partMeasurementTemplate.findFirst({
      where: {
        id: input.templateId,
        isActive: true,
        templateScope: 'THREE_KEY'
      },
      include: partMeasurementTemplateFullInclude
    });
    if (!template) {
      throw new ApiError(404, '自主検査テンプレートが見つかりません');
    }
    assertTemplateSupportsSelfInspectionPaperReport(template);

    const productNo = normalizeText(input.productNo);
    const scheduleRowId = normalizeText(input.scheduleRowId);
    const fseiban = normalizeText(input.fseiban);
    const fhincd = normalizeText(input.fhincd);
    const fhinmei = normalizeText(input.fhinmei);
    const resourceCd = normalizeText(input.resourceCd);
    if (!productNo || !scheduleRowId || !fseiban || !fhincd || !fhinmei || !resourceCd) {
      throw new ApiError(400, '紙帳票発行に必要な日程行情報が不足しています');
    }
    if (fhincd !== normalizeText(template.fhincd)) {
      throw new ApiError(400, '品番がテンプレートと一致しません');
    }
    const scheduleRowData = await verifyProductionScheduleRowOrThrow(scheduleRowId, {
      productNo,
      fseiban,
      fhincd
    });
    const scheduleFields = readProductionScheduleRowKeyFields(scheduleRowData);
    const scheduleResourceCd = typeof scheduleFields.resourceCode === 'string'
      ? normalizeText(scheduleFields.resourceCode)
      : '';
    if (!scheduleResourceCd) {
      throw new ApiError(400, '日程行の資源CDがありません');
    }
    const scheduleFkojun = normalizeText(String(scheduleFields.processOrder ?? ''));
    if (!isTemplateFkojunUsableForSchedule(template.fkojun, scheduleFkojun)) {
      throw new ApiError(400, '自主検査テンプレートの工順が日程行と一致しません');
    }
    const templateResourceCd = normalizeText(template.resourceCd);
    let actualResourceTemplate = template;
    const sharedDrawing = scheduleResourceCd === resourceCd && await usesMishimaInspectionDrawing(resourceCd, template);
    if (!sharedDrawing && resourceCd !== templateResourceCd) {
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
      if (!sibling) {
        throw new ApiError(400, '選択した資源の有効な自主検査テンプレートがありません');
      }
      assertTemplateSupportsSelfInspectionPaperReport(sibling);
      actualResourceTemplate = sibling;
    }

    const now = new Date();
    const sessionBusinessKey = buildSessionBusinessKey({
      productNo,
      processGroup: template.processGroup,
      resourceCd: scheduleResourceCd,
      scheduleRowId
    });

    const report = await prisma.$transaction(async (tx) => {
      await lockSelfInspectionItemBusinessKey(tx, sessionBusinessKey);
      const invalidation = await tx.selfInspectionItemInvalidation.findUnique({
        where: { itemBusinessKey: sessionBusinessKey },
        select: { id: true }
      });
      if (invalidation) {
        throw selfInspectionInvalidationConflict(
          '削除済みの自主検査アイテムは紙帳票を再発行できません'
        );
      }
      const existingSession = await tx.selfInspectionSession.findUnique({
        where: { sessionBusinessKey }
      });
      if (!existingSession) {
        await assertScheduleRowNotSupersededOrThrow(tx, scheduleRowId);
      }
      if (!sharedDrawing && scheduleResourceCd !== templateResourceCd && existingSession?.templateId !== template.id) {
        throw new ApiError(400, '日程行の資源CDが一致しません');
      }
      if (existingSession) {
        assertSelfInspectionSessionActive(existingSession);
        if (existingSession.completedAt) {
          throw new ApiError(409, '完了済みの自主検査は紙帳票を再発行できません');
        }
        if (existingSession.templateId !== actualResourceTemplate.id) {
          throw new ApiError(
            409,
            '既存の自主検査セッションのテンプレートと印刷テンプレートが異なります。リセット後に再発行してください。'
          );
        }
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
        ?? resolveProductionSchedulePlannedQuantity(supplement?.plannedQuantity);
      if (plannedQuantity == null) {
        throw new ApiError(400, '指示数が補助データにないため紙帳票を発行できません');
      }
      const mode = actualResourceTemplate.selfInspectionMode;
      if (mode === 'FULL' && !isFullSelfInspectionPlannedQuantityWithinLimit(plannedQuantity)) {
        throw new ApiError(400, SELF_INSPECTION_FULL_MODE_PLANNED_QUANTITY_LIMIT_MESSAGE);
      }
      // 最終個体の entryIndex は指示数 - 1 で、紙転記 API の上限は 1999。
      if (mode === 'FIRST_LAST' && plannedQuantity > SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT) {
        throw new ApiError(400, `最初と最後の紙帳票は指示数が${SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT}以下の場合のみ発行できます`);
      }
      const expectedEntryCount = tryResolveExpectedEntryCount(actualResourceTemplate, plannedQuantity);
      if (expectedEntryCount == null) {
        throw new ApiError(409, '自主検査の必要件数を解決できません');
      }
      if (expectedEntryCount > SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT) {
        throw new ApiError(400, `検査件数は${SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT}以下である必要があります`);
      }
      const pagePlans = buildSelfInspectionPaperReportPagePlans(actualResourceTemplate, plannedQuantity);
      const session = existingSession ?? await tx.selfInspectionSession.create({
        data: {
          sessionBusinessKey,
          templateId: actualResourceTemplate.id,
          productNo,
          processGroup: template.processGroup,
          scheduleResourceCd,
          resourceCd,
          scheduleRowId,
          fseiban,
          fhincd,
          fhinmei,
          machineName: normalizeText(input.machineName) || null,
          plannedQuantity,
          expectedEntryCount,
          clientDeviceId: input.clientDeviceId ?? null,
          startedAt: now,
          ...initialSelfInspectionWorkflow()
        }
      });

      await tx.selfInspectionPaperReport.updateMany({
        where: {
          scheduleRowId,
          status: { in: ['ISSUED', 'OCR_REVIEW'] }
        },
        data: {
          status: 'SUPERSEDED',
          supersededAt: now
        }
      });

      const created = await tx.selfInspectionPaperReport.create({
        data: {
          sessionId: session.id,
          scheduleRowId,
          templateId: actualResourceTemplate.id,
          status: 'ISSUED',
          issuedAt: now,
          clientDeviceId: input.clientDeviceId ?? null,
          plannedQuantity,
          templateVersion: actualResourceTemplate.version
        }
      });

      await tx.selfInspectionPaperReportPage.createMany({
        data: pagePlans.map((page) => {
          const pageCode = this.qrCodec.generatePageCode();
          return {
            reportId: created.id,
            pageCode,
            pageNumber: page.pageNumber,
            qrPayload: this.qrCodec.encode(pageCode),
            entryIndexFrom: page.entryIndexFrom,
            entryIndexTo: page.entryIndexTo,
            markerNoFrom: page.markerNoFrom,
            markerNoTo: page.markerNoTo
          };
        })
      });

      return tx.selfInspectionPaperReport.findUniqueOrThrow({
        where: { id: created.id },
        include: paperReportPrintInclude
      });
    });

    resetSelfInspectionMachineBoardScheduleRowCaches();
    return report;
  }

  async getPrintReport(reportId: string): Promise<SelfInspectionPaperReportForPrint> {
    const report = await prisma.selfInspectionPaperReport.findUnique({
      where: { id: reportId },
      include: paperReportPrintInclude
    });
    if (!report) {
      throw new ApiError(404, '紙帳票が見つかりません');
    }
    assertSelfInspectionSessionActive(report.session);
    if (report.status === 'SUPERSEDED') {
      throw new ApiError(409, '再印刷により無効になった古い紙帳票です');
    }
    if (report.status === 'CANCELLED') {
      throw new ApiError(409, '取消済みの紙帳票です');
    }
    return report;
  }
}
