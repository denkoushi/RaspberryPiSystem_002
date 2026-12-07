import { Prisma, type PartMeasurementProcessGroup } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../production-schedule/constants.js';
import { isUnassignedProductionSeiban } from '../production-schedule/row-resolver/constants.js';
import { resolveProductionSchedulePlannedQuantity } from '../production-schedule/self-inspection-schedule-eligibility.js';
import { verifyProductionScheduleRowOrThrow } from '../production-schedule/verify-production-schedule-row.js';

import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';
import { resetSelfInspectionMachineBoardScheduleRowCaches } from './self-inspection-machine-board-cache-invalidation.js';
import {
  assertSelfInspectionSessionActive,
  selfInspectionInvalidationConflict
} from './self-inspection-invalidation-errors.js';
import { lockSelfInspectionItemBusinessKey } from './self-inspection-item-lock.repository.js';
import { SelfInspectionPaperQrCodec } from './self-inspection-paper-qr-codec.js';
import { initialSelfInspectionWorkflow } from './self-inspection/session-workflow-defaults.js';
import {
  buildSelfInspectionPaperReportPagePlans,
  assertTemplateSupportsSelfInspectionPaperReport
} from './self-inspection-paper-report-planner.js';
import {
  SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT,
  tryResolveExpectedEntryCount,
  type SelfInspectionTemplateConfig
} from './self-inspection-config.js';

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
      fhincd,
      resourceCd: template.resourceCd
    });
    const scheduleFkojun = normalizeText(String(scheduleRowData.FKOJUN ?? ''));
    if (normalizeText(template.fkojun) && normalizeText(template.fkojun) !== scheduleFkojun) {
      throw new ApiError(400, '自主検査テンプレートの工順が日程行と一致しません');
    }
    let actualResourceTemplate = template;
    if (resourceCd !== normalizeText(template.resourceCd)) {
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

    const supplement = await prisma.productionScheduleOrderSupplement.findFirst({
      where: {
        csvDashboardRowId: scheduleRowId,
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        ...(isUnassignedProductionSeiban(fseiban) ? { productNo } : {})
      },
      select: { plannedQuantity: true }
    });
    const plannedQuantity = resolveProductionSchedulePlannedQuantity(supplement?.plannedQuantity ?? null);
    if (plannedQuantity == null) {
      throw new ApiError(400, '指示数が補助データにないため紙帳票を発行できません');
    }
    if (plannedQuantity > SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT) {
      throw new ApiError(400, `指示数は${SELF_INSPECTION_MAX_EXPECTED_ENTRY_COUNT}以下である必要があります`);
    }

    const templateConfig = templateConfigFromTemplate(actualResourceTemplate);
    const expectedEntryCount = tryResolveExpectedEntryCount(templateConfig, plannedQuantity);
    if (expectedEntryCount == null) {
      throw new ApiError(409, '自主検査の必要件数を解決できません');
    }
    const pagePlans = buildSelfInspectionPaperReportPagePlans(actualResourceTemplate, plannedQuantity);
    const now = new Date();
    const sessionBusinessKey = buildSessionBusinessKey({
      productNo,
      processGroup: template.processGroup,
      resourceCd: template.resourceCd,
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
      const workflow = initialSelfInspectionWorkflow();
      const session = await tx.selfInspectionSession.upsert({
        where: { sessionBusinessKey },
        create: {
          sessionBusinessKey,
          templateId: actualResourceTemplate.id,
          productNo,
          processGroup: template.processGroup,
          scheduleResourceCd: template.resourceCd,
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
          ...workflow
        },
        update: {},
        include: {
          template: true
        }
      });
      assertSelfInspectionSessionActive(session);
      if (session.completedAt) {
        throw new ApiError(409, '完了済みの自主検査は紙帳票を再発行できません');
      }
      if (session.templateId !== actualResourceTemplate.id) {
        throw new ApiError(
          409,
          '既存の自主検査セッションのテンプレートと印刷テンプレートが異なります。リセット後に再発行してください。'
        );
      }
      if (session.decisionWorkflow === null || session.recordApprovalWorkflowStartedAt === null) {
        await tx.selfInspectionSession.update({
          where: { id: session.id },
          data: {
            ...(session.decisionWorkflow === null ? { decisionWorkflow: workflow.decisionWorkflow } : {}),
            ...(session.recordApprovalWorkflowStartedAt === null
              ? { recordApprovalWorkflowStartedAt: workflow.recordApprovalWorkflowStartedAt }
              : {})
          }
        });
      }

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
    return report;
  }
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '').trim();
}

function templateConfigFromTemplate(template: SelfInspectionTemplateConfig): SelfInspectionTemplateConfig {
  return {
    selfInspectionMode: template.selfInspectionMode,
    selfInspectionFixedCount: template.selfInspectionFixedCount ?? null,
    selfInspectionSampleSize: template.selfInspectionSampleSize ?? null
  };
}

function buildSessionBusinessKey(input: {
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
