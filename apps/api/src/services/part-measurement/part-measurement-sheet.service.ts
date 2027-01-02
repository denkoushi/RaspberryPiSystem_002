import { PartMeasurementSheetStatus, Prisma } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { escapeCsvCell as esc } from '../../lib/csv.js';
import { resolveMachineNameForSeiban } from '../production-schedule/production-schedule-lookup.service.js';
import { EmployeeService } from '../tools/employee.service.js';
import { apiProcessGroupToPrisma, parseApiProcessGroup } from './part-measurement-process-group.adapter.js';
import {
  PART_MEASUREMENT_EDIT_LOCK_TTL_MS,
  PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD
} from './part-measurement-constants.js';
import { normalizePartMeasurementResourceCd as normalizeResourceCd } from './part-measurement-resource-cd.js';
import {
  assertNumericOnlyMeasurementTemplate,
  isInspectionDrawingEvaluationTemplate,
  productionPartMeasurementSheetWhere
} from './part-measurement-template-guards.js';
import {
  INSPECTION_DRAWING_UI_QUANTITY,
  templateSupportsInspectionDrawing as templateSupportsInspectionDrawingPolicy
} from './part-measurement-inspection-drawing-policy.js';
import { partMeasurementTemplateFullInclude } from './part-measurement-template-include.js';
import { PartMeasurementSessionService } from './part-measurement-session.service.js';
import { lockPartMeasurementSheetRow } from './part-measurement-sheet-lock.repository.js';
import { assertKnownValues } from './part-measurement-sheet-known-values.js';
import { isBlankValue, parseDecimal } from './self-inspection/shared.js';
import { fkojunWhere, normalizeFkojun, threeKeyFhincdEqualsFilter } from './production-three-key-template-read.js';
import { findByTemplateFkojunPreference, isTemplateFkojunUsableForSchedule } from './template-fkojun-preference.js';
import { normalizeFhincd } from './template-candidate-rules.js';
import { assertActiveEmployee } from './active-employee.js';

const sheetListInclude = {
  template: { include: partMeasurementTemplateFullInclude },
  results: true,
  employee: true,
  createdByEmployee: true,
  finalizedByEmployee: true,
  clientDevice: true,
  editLockClientDevice: true
} satisfies Prisma.PartMeasurementSheetInclude;

const sheetFullIncludeWithSession = {
  ...sheetListInclude,
  session: {
    include: {
      sheets: {
        orderBy: { updatedAt: 'desc' as const },
        include: {
          template: { select: { id: true, name: true, version: true } }
        }
      }
    }
  }
} satisfies Prisma.PartMeasurementSheetInclude;

function initialQuantityForTemplate(template: {
  visualTemplate: { drawingImageRelativePath: string } | null;
  items: Array<{
    markerXRatio: Prisma.Decimal | string | number | null;
    markerYRatio: Prisma.Decimal | string | number | null;
    lowerLimit: Prisma.Decimal | string | number | null;
    upperLimit: Prisma.Decimal | string | number | null;
  }>;
}): number | null {
  return templateSupportsInspectionDrawingPolicy(template) ? INSPECTION_DRAWING_UI_QUANTITY : null;
}

export type CreateSheetInput = {
  productNo: string;
  fseiban: string;
  fhincd: string;
  fhinmei: string;
  machineName?: string | null;
  resourceCdSnapshot: string;
  processGroup: string;
  templateId: string;
  /** キオスクで別テンプレ追加するときの整合チェック用（省略可） */
  sessionId?: string | null;
  scannedBarcodeRaw?: string | null;
  clientDeviceId?: string | null;
  /**
   * true のとき、テンプレートの資源CDとスナップショットが不一致でも可（キオスクで別資源登録テンプレを借用）。
   * fhincd・工程は現行どおり一致必須。
   */
  allowAlternateResourceTemplate?: boolean;
};

export type PatchSheetInput = {
  quantity?: number | null;
  employeeTagUid?: string | null;
  clearEmployee?: boolean;
  results?: Array<{
    pieceIndex: number;
    templateItemId: string;
    value?: string | number | null;
  }>;
  /** 画面が知っている保存済みの値。添えてあるときだけ、今の値と照らして他の端末の値を守る。古い画面は添えない。 */
  base?: {
    quantities?: Array<number | null>;
    results: Array<{ pieceIndex: number; templateItemId: string; values: Array<string | null>; savedAt?: string }>;
  };
};

export type FindOrOpenInput = {
  productNo: string;
  processGroup: string;
  resourceCd: string;
  fkojun?: string | null;
  /** 日程行からヘッダを埋める（検証用） */
  scheduleRowId?: string | null;
  fseiban?: string | null;
  fhincd?: string | null;
  fhinmei?: string | null;
  machineName?: string | null;
  scannedBarcodeRaw?: string | null;
  clientDeviceId?: string | null;
};

function lockExpiryFromNow(): Date {
  return new Date(Date.now() + PART_MEASUREMENT_EDIT_LOCK_TTL_MS);
}

function isLockValid(sheet: { editLockExpiresAt: Date | null }): boolean {
  if (!sheet.editLockExpiresAt) return false;
  return sheet.editLockExpiresAt.getTime() > Date.now();
}

function countDecimalPlaces(value: string | number, decimal: Prisma.Decimal): number {
  if (typeof value === 'number') return decimal.decimalPlaces();

  // 入力された末尾の0も数え、指数分だけ小数点を移動する。
  const match = /^[+-]?\d*(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(value.trim());
  return match
    ? Math.max(0, (match[1]?.length ?? 0) - Number(match[2] ?? 0))
    : decimal.decimalPlaces();
}

export class PartMeasurementSheetService {
  private readonly employees = new EmployeeService();
  private readonly sessions = new PartMeasurementSessionService();

  private async assertDraftEditLock(
    sheet: {
      id: string;
      status: string;
      editLockClientDeviceId: string | null;
      editLockExpiresAt: Date | null;
    },
    clientDeviceId: string | null | undefined
  ) {
    if (sheet.status !== 'DRAFT') return;
    // 管理JWTのみ（x-client-key なし）の場合は現場ロックを適用しない
    if (!clientDeviceId) return;
    if (!isLockValid(sheet)) {
      return;
    }
    if (sheet.editLockClientDeviceId && sheet.editLockClientDeviceId !== clientDeviceId) {
      throw new ApiError(
        409,
        'この記録表は別の端末で編集中です。引き継ぎ操作を行ってください。',
        undefined,
        'PART_MEASUREMENT_EDIT_LOCKED'
      );
    }
  }

  private async refreshEditLock(
    tx: Prisma.TransactionClient,
    sheetId: string,
    clientDeviceId: string | null | undefined
  ) {
    if (!clientDeviceId) return;
    await tx.partMeasurementSheet.update({
      where: { id: sheetId },
      data: {
        editLockClientDeviceId: clientDeviceId,
        editLockExpiresAt: lockExpiryFromNow()
      }
    });
  }

  async transferEditLock(sheetId: string, clientDeviceId: string | null | undefined, confirm: boolean) {
    if (!clientDeviceId) {
      throw new ApiError(400, '端末識別が必要です');
    }
    return prisma.$transaction(async (tx) => {
      await lockPartMeasurementSheetRow(tx, sheetId);
      const sheet = await tx.partMeasurementSheet.findUniqueOrThrow({ where: { id: sheetId } });
      if (sheet.status !== 'DRAFT') {
        throw new ApiError(400, '下書きのみ編集ロックを譲渡できます');
      }
      if (isLockValid(sheet) && sheet.editLockClientDeviceId && sheet.editLockClientDeviceId !== clientDeviceId) {
        if (!confirm) {
          throw new ApiError(
            409,
            '別端末が編集中です。引き継ぎを確認してください。',
            undefined,
            'PART_MEASUREMENT_TRANSFER_CONFIRM_REQUIRED'
          );
        }
      }
      return tx.partMeasurementSheet.update({
        where: { id: sheetId },
        data: {
          editLockClientDeviceId: clientDeviceId,
          editLockExpiresAt: lockExpiryFromNow()
        },
        include: sheetFullIncludeWithSession
      });
    });
  }

  async findOrOpen(input: FindOrOpenInput) {
    const group = parseApiProcessGroup(input.processGroup);
    const prismaGroup = apiProcessGroupToPrisma(group);
    const resourceCd = normalizeResourceCd(input.resourceCd);
    const pn = input.productNo.trim();
    const fhincd = input.fhincd?.trim() ?? '';
    const normalizedFhincd = normalizeFhincd(fhincd);
    const fkojun = normalizeFkojun(input.fkojun);
    const fseiban = input.fseiban?.trim() ?? '';
    const fhinmei = input.fhinmei?.trim() ?? '';
    const needsResolve = !fseiban || !fhincd || !fhinmei;

    const templateWhere = {
      fhincd: threeKeyFhincdEqualsFilter(fhincd),
      processGroup: prismaGroup,
      resourceCd,
      isActive: true
    };
    const template = needsResolve
      ? null
      : await findByTemplateFkojunPreference(fkojun, (fk) =>
          prisma.partMeasurementTemplate.findFirst({
            where: { ...templateWhere, ...fkojunWhere(fk) },
            orderBy: { version: 'desc' },
            include: partMeasurementTemplateFullInclude
          })
        );

    const session = await this.sessions.findByBusinessKey(pn, prismaGroup, resourceCd);
    // 既存の表は、表のテンプレの工順が日程の工順と一致するか空欄のものを再開する(工順専用の優先は新規作成のテンプレ選びだけ)。
    // 後から専用版ができても、共通版で作った下書き・確定表を開き直せるようにするため。
    if (session) {
      const sheets = await prisma.partMeasurementSheet.findMany({
        where: { sessionId: session.id },
        orderBy: { updatedAt: 'desc' },
        include: sheetListInclude
      });
      const sheetFkojun = (s: (typeof sheets)[number]) => normalizeFkojun(s.template?.fkojun);
      const matchingSheets = sheets
        .filter((s) => {
          if (normalizedFhincd && normalizeFhincd(s.fhincd) !== normalizedFhincd) return false;
          if (s.template && isInspectionDrawingEvaluationTemplate(s.template)) return false;
          return isTemplateFkojunUsableForSchedule(sheetFkojun(s), fkojun);
        })
        .sort((a, b) => Number(sheetFkojun(b) === fkojun) - Number(sheetFkojun(a) === fkojun));
      const draft = matchingSheets.find((s) => s.status === 'DRAFT');
      if (draft) {
        return { mode: 'resume_draft' as const, sheet: draft };
      }
      const finalized = matchingSheets.find((s) => s.status === 'FINALIZED');
      if (finalized) {
        return { mode: 'view_finalized' as const, sheet: finalized };
      }
    }

    if (needsResolve) {
      return { mode: 'needs_resolve' as const, sheet: null };
    }

    const machineName = input.machineName?.trim() ||
      (input.scheduleRowId ? await resolveMachineNameForSeiban(fseiban) : null);
    if (!template) {
      return {
        mode: 'needs_template' as const,
        sheet: null,
        header: {
          productNo: pn,
          fseiban,
          fhincd,
          fhinmei,
          machineName,
          resourceCd,
          processGroup: group,
          fkojun
        }
      };
    }

    const created = await this.createDraft({
      productNo: pn,
      fseiban,
      fhincd,
      fhinmei,
      machineName,
      resourceCdSnapshot: resourceCd,
      processGroup: input.processGroup,
      templateId: template.id,
      scannedBarcodeRaw: input.scannedBarcodeRaw ?? null,
      clientDeviceId: input.clientDeviceId ?? null,
      sessionId: session?.id ?? null
    });
    return { mode: 'created_draft' as const, sheet: created };
  }

  async createDraft(input: CreateSheetInput) {
    const group = parseApiProcessGroup(input.processGroup);
    const prismaGroup = apiProcessGroupToPrisma(group);
    const resourceCd = normalizeResourceCd(input.resourceCdSnapshot);

    const session = await this.sessions.ensureSession(input.productNo, prismaGroup, resourceCd);
    if (input.sessionId && input.sessionId !== session.id) {
      throw new ApiError(400, 'セッションIDが製造order・工程・資源CDと一致しません');
    }

    const template = await prisma.partMeasurementTemplate.findFirst({
      where: { id: input.templateId, isActive: true },
      include: partMeasurementTemplateFullInclude
    });
    if (!template) {
      throw new ApiError(404, 'テンプレートが見つかりません');
    }
    if (isInspectionDrawingEvaluationTemplate(template)) {
      throw new ApiError(
        409,
        '評価用テンプレートから記録表を作るには POST /part-measurement/inspection-drawing/evaluation-sheets を使用してください'
      );
    }
    assertNumericOnlyMeasurementTemplate(template);
    if (template.fhincd.trim().toUpperCase() !== input.fhincd.trim().toUpperCase()) {
      throw new ApiError(400, 'テンプレートと品番が一致しません');
    }
    if (template.processGroup !== prismaGroup) {
      throw new ApiError(400, 'テンプレートと工程区分が一致しません');
    }
    const templateResourceNorm = normalizeResourceCd(template.resourceCd);
    const allowAlternate = input.allowAlternateResourceTemplate === true;
    if (!allowAlternate && templateResourceNorm !== resourceCd) {
      throw new ApiError(400, 'テンプレートと資源CDが一致しません');
    }

    await this.sessions.assertTemplateUniqueInSession(session.id, template.id);

    return prisma.$transaction(async (tx) => {
      // 完了済み親に新しい下書きが追加された時点で、親完了は解除する。
      if (session.completedAt) {
        await tx.partMeasurementSession.update({
          where: { id: session.id },
          data: { completedAt: null }
        });
      }

      return tx.partMeasurementSheet.create({
        data: {
          status: 'DRAFT',
          productNo: input.productNo.trim(),
          fseiban: input.fseiban.trim(),
          fhincd: input.fhincd.trim(),
          fhinmei: input.fhinmei.trim(),
          machineName: input.machineName?.trim() || null,
          resourceCdSnapshot: resourceCd,
          processGroupSnapshot: prismaGroup,
          quantity: initialQuantityForTemplate(template),
          sessionId: session.id,
          templateId: template.id,
          scannedBarcodeRaw: input.scannedBarcodeRaw?.trim() || null,
          clientDeviceId: input.clientDeviceId ?? undefined,
          editLockClientDeviceId: input.clientDeviceId ?? undefined,
          editLockExpiresAt: input.clientDeviceId ? lockExpiryFromNow() : null
        },
        include: sheetFullIncludeWithSession
      });
    });
  }

  /**
   * 検査図面 MVP: 評価用テンプレから数量1の下書き記録表を作成（通常 createDraft の品番・工程一致は不要）。
   */
  async createInspectionDrawingEvaluationDraft(templateId: string, clientDeviceId?: string | null) {
    const template = await prisma.partMeasurementTemplate.findFirst({
      where: { id: templateId, isActive: true },
      include: { items: true }
    });
    if (!template) {
      throw new ApiError(404, 'テンプレートが見つかりません');
    }
    if (!isInspectionDrawingEvaluationTemplate(template)) {
      throw new ApiError(409, '評価用テンプレートのみこの API で記録表を作成できます');
    }
    assertNumericOnlyMeasurementTemplate(template);
    if (template.processGroup !== 'CANDIDATE_FHINMEI_ONLY') {
      throw new ApiError(409, '検査図面評価用テンプレートの工程が不正です');
    }

    const productNo = PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD;
    const resourceCd = normalizeResourceCd(template.resourceCd);
    const session = await this.sessions.ensureSession(productNo, 'CANDIDATE_FHINMEI_ONLY', resourceCd);
    await this.sessions.assertTemplateUniqueInSession(session.id, template.id);

    return prisma.$transaction(async (tx) => {
      if (session.completedAt) {
        await tx.partMeasurementSession.update({
          where: { id: session.id },
          data: { completedAt: null }
        });
      }

      return tx.partMeasurementSheet.create({
        data: {
          status: 'DRAFT',
          productNo,
          fseiban: 'EVAL',
          fhincd: PART_MEASUREMENT_INSPECTION_DRAWING_EVAL_BUCKET_FHINCD,
          fhinmei: template.name.trim().slice(0, 500),
          machineName: null,
          resourceCdSnapshot: resourceCd,
          processGroupSnapshot: 'CANDIDATE_FHINMEI_ONLY',
          quantity: 1,
          sessionId: session.id,
          templateId: template.id,
          clientDeviceId: clientDeviceId ?? undefined,
          editLockClientDeviceId: clientDeviceId ?? undefined,
          editLockExpiresAt: clientDeviceId ? lockExpiryFromNow() : null
        },
        include: sheetFullIncludeWithSession
      });
    });
  }

  async getById(id: string) {
    const sheet = await prisma.partMeasurementSheet.findUnique({
      where: { id },
      include: sheetFullIncludeWithSession
    });
    if (!sheet) {
      throw new ApiError(404, '記録表が見つかりません');
    }
    return sheet;
  }

  async listDrafts(params: { limit: number; cursor?: string | null }) {
    const take = Math.min(Math.max(params.limit, 1), 100);
    const rows = await prisma.partMeasurementSheet.findMany({
      where: productionPartMeasurementSheetWhere({ status: 'DRAFT' }),
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      cursor: params.cursor ? { id: params.cursor } : undefined,
      skip: params.cursor ? 1 : 0,
      include: {
        template: { include: partMeasurementTemplateFullInclude },
        results: true,
        employee: true,
        createdByEmployee: true,
        finalizedByEmployee: true,
        clientDevice: true,
        editLockClientDevice: true
      }
    });
    let nextCursor: string | null = null;
    if (rows.length > take) {
      rows.pop();
      nextCursor = rows.at(-1)?.id ?? null;
    }
    return { sheets: rows, nextCursor };
  }

  async listFinalized(params: {
    limit: number;
    cursor?: string | null;
    productNo?: string | null;
    fseiban?: string | null;
    fhincd?: string | null;
    processGroup?: 'CUTTING' | 'GRINDING' | null;
    resourceCd?: string | null;
    dateFrom?: Date | null;
    dateTo?: Date | null;
    includeCancelled?: boolean;
    includeInvalidated?: boolean;
  }) {
    const take = Math.min(Math.max(params.limit, 1), 100);
    const statuses: PartMeasurementSheetStatus[] = ['FINALIZED'];
    if (params.includeCancelled) statuses.push('CANCELLED');
    if (params.includeInvalidated) statuses.push('INVALIDATED');

    const baseWhere: Prisma.PartMeasurementSheetWhereInput = {
      status: { in: statuses }
    };
    if (params.productNo?.trim()) baseWhere.productNo = { contains: params.productNo.trim(), mode: 'insensitive' };
    if (params.fseiban?.trim()) baseWhere.fseiban = { contains: params.fseiban.trim(), mode: 'insensitive' };
    if (params.fhincd?.trim()) baseWhere.fhincd = { contains: params.fhincd.trim(), mode: 'insensitive' };
    if (params.processGroup) baseWhere.processGroupSnapshot = params.processGroup;
    if (params.resourceCd?.trim()) {
      baseWhere.resourceCdSnapshot = normalizeResourceCd(params.resourceCd);
    }
    if (params.dateFrom || params.dateTo) {
      baseWhere.finalizedAt = {};
      if (params.dateFrom) baseWhere.finalizedAt.gte = params.dateFrom;
      if (params.dateTo) baseWhere.finalizedAt.lte = params.dateTo;
    }

    const rows = await prisma.partMeasurementSheet.findMany({
      where: productionPartMeasurementSheetWhere(baseWhere),
      orderBy: [{ finalizedAt: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
      cursor: params.cursor ? { id: params.cursor } : undefined,
      skip: params.cursor ? 1 : 0,
      include: {
        template: { include: partMeasurementTemplateFullInclude },
        results: true,
        employee: true,
        createdByEmployee: true,
        finalizedByEmployee: true,
        clientDevice: true,
        editLockClientDevice: true
      }
    });
    let nextCursor: string | null = null;
    if (rows.length > take) {
      rows.pop();
      nextCursor = rows.at(-1)?.id ?? null;
    }
    return { sheets: rows, nextCursor };
  }

  async patch(id: string, input: PatchSheetInput, clientDeviceId?: string | null) {
    let employeeId: string | null | undefined;
    let employeeNameSnapshot: string | null | undefined;
    let touchEmployee = false;
    if (input.clearEmployee) {
      employeeId = null;
      employeeNameSnapshot = null;
      touchEmployee = true;
    } else if (input.employeeTagUid !== undefined) {
      const tag = (input.employeeTagUid ?? '').trim();
      if (tag.length > 0) {
        const emp = await this.employees.findByNfcTagUid(tag);
        if (!emp) {
          throw new ApiError(404, '従業員が登録されていません');
        }
        assertActiveEmployee(emp, '有効な社員のみ自主検査を入力できます');
        employeeId = emp.id;
        employeeNameSnapshot = emp.displayName;
        touchEmployee = true;
      }
    }

    const quantityUpdate =
      input.quantity === undefined ? undefined : input.quantity === null ? null : input.quantity;

    await prisma.$transaction(async (tx) => {
      await lockPartMeasurementSheetRow(tx, id);
      const lockedSheet = await tx.partMeasurementSheet.findUniqueOrThrow({
        where: { id },
        include: { template: { include: partMeasurementTemplateFullInclude }, results: true }
      });
      if (lockedSheet.status !== 'DRAFT') {
        throw new ApiError(409, '下書き以外は更新できません', undefined, 'PART_MEASUREMENT_STATE_CONFLICT');
      }
      await this.assertDraftEditLock(lockedSheet, clientDeviceId);
      assertKnownValues(lockedSheet, input, clientDeviceId);
      await this.refreshEditLock(tx, id, clientDeviceId ?? undefined);

      const data: Prisma.PartMeasurementSheetUpdateInput = {};
      if (quantityUpdate !== undefined) {
        data.quantity = quantityUpdate;
      }
      if (touchEmployee) {
        data.employeeNameSnapshot = employeeNameSnapshot ?? null;
        data.employee =
          employeeId !== undefined && employeeId !== null
            ? { connect: { id: employeeId } }
            : { disconnect: true };
      }
      await tx.partMeasurementSheet.update({
        where: { id },
        data
      });

      const afterEmp = await tx.partMeasurementSheet.findUnique({ where: { id } });
      if (afterEmp?.employeeId && !afterEmp.createdByEmployeeId) {
        await tx.partMeasurementSheet.update({
          where: { id },
          data: {
            createdByEmployeeId: afterEmp.employeeId,
            createdByEmployeeNameSnapshot: afterEmp.employeeNameSnapshot
          }
        });
      }

      const updated = await tx.partMeasurementSheet.findUnique({ where: { id } });
      const q = updated?.quantity;
      if (typeof q === 'number' && q >= 0) {
        // 空にした時刻を updatedAt に残すため、行は消さない(assertKnownValues が見る)。確定するときに消す。
        await tx.partMeasurementResult.updateMany({
          where: { sheetId: id, pieceIndex: { gte: q }, NOT: { value: null } },
          data: { value: null }
        });
      }

      if (input.results && input.results.length > 0) {
        const template = await tx.partMeasurementSheet.findUnique({
          where: { id },
          include: { template: { include: partMeasurementTemplateFullInclude } }
        });
        const items = template?.template?.items ?? [];
        if (template?.template) {
          assertNumericOnlyMeasurementTemplate(template.template);
        }
        const itemIds = new Set(items.map((i) => i.id));
        const qty = template?.quantity;

        for (const r of input.results) {
          if (!itemIds.has(r.templateItemId)) {
            throw new ApiError(400, 'テンプレート項目IDが不正です');
          }
          if (r.pieceIndex < 0) {
            throw new ApiError(400, '個体番号が範囲外です');
          }
          if (typeof qty === 'number' && r.pieceIndex >= qty) {
            throw new ApiError(400, '個体番号が範囲外です');
          }
          const item = items.find((i) => i.id === r.templateItemId);
          const dec = parseDecimal(r.value);
          if (!isBlankValue(r.value) && (dec === null || !dec.isFinite())) {
            throw new ApiError(400, '測定値は数値で入力してください');
          }
          if (dec !== null && item && !item.allowNegative && dec.lessThan(0)) {
            throw new ApiError(400, '負の値は入力できません');
          }
          if (dec !== null && r.value != null && item && countDecimalPlaces(r.value, dec) > item.decimalPlaces) {
            throw new ApiError(400, `小数桁数は最大${item.decimalPlaces}桁です`);
          }
          if (isBlankValue(r.value)) {
            await tx.partMeasurementResult.updateMany({
              where: {
                sheetId: id,
                pieceIndex: r.pieceIndex,
                templateItemId: r.templateItemId,
                NOT: { value: null }
              },
              data: { value: null }
            });
            continue;
          }
          await tx.partMeasurementResult.upsert({
            where: {
              sheetId_pieceIndex_templateItemId: {
                sheetId: id,
                pieceIndex: r.pieceIndex,
                templateItemId: r.templateItemId
              }
            },
            create: {
              sheetId: id,
              pieceIndex: r.pieceIndex,
              templateItemId: r.templateItemId,
              value: dec
            },
            update: { value: dec }
          });
        }
      }
    });

    return this.getById(id);
  }

  async finalize(id: string, clientDeviceId?: string | null) {
    const sessionId = await prisma.$transaction(async (tx) => {
      await lockPartMeasurementSheetRow(tx, id);
      const sheet = await tx.partMeasurementSheet.findUniqueOrThrow({
        where: { id },
        include: {
          template: { include: partMeasurementTemplateFullInclude },
          employee: { select: { status: true } }
        }
      });
      if (sheet.status !== 'DRAFT') {
        throw new ApiError(409, '下書きのみ確定できます', undefined, 'PART_MEASUREMENT_STATE_CONFLICT');
      }
      await this.assertDraftEditLock(sheet, clientDeviceId);
      if (!sheet.employeeId) {
        throw new ApiError(400, '確定前に作業者（社員）のNFCを読み取ってください');
      }
      assertActiveEmployee(sheet.employee, '有効な社員のNFC認証が必要です');
      if (sheet.quantity === null || sheet.quantity === undefined || sheet.quantity < 1) {
        throw new ApiError(400, '個数を入力してください');
      }
      const items = sheet.template?.items ?? [];
      if (sheet.template) {
        assertNumericOnlyMeasurementTemplate(sheet.template);
      }
      if (items.length === 0) {
        throw new ApiError(400, 'テンプレート項目がありません');
      }
      const expectedCount = sheet.quantity * items.length;
      const itemIds = items.map((it) => it.id);
      const actualCount = await tx.partMeasurementResult.count({
        where: {
          sheetId: id,
          templateItemId: { in: itemIds },
          pieceIndex: { gte: 0, lt: sheet.quantity },
          NOT: { value: null }
        }
      });
      if (actualCount < expectedCount) {
        throw new ApiError(400, '未入力の測定値があります');
      }
      await tx.partMeasurementResult.deleteMany({ where: { sheetId: id, value: null } });
      await tx.partMeasurementSheet.update({
        where: { id },
        data: {
          status: 'FINALIZED',
          finalizedAt: new Date(),
          finalizedByEmployeeId: sheet.employeeId,
          finalizedByEmployeeNameSnapshot: sheet.employeeNameSnapshot,
          editLockClientDeviceId: null,
          editLockExpiresAt: null
        }
      });
      return sheet.sessionId;
    });
    await this.sessions.refreshCompletedAt(sessionId);
    return this.getById(id);
  }

  async cancelDraft(id: string, reason: string, clientDeviceId?: string | null) {
    const r = reason.trim();
    if (r.length === 0) {
      throw new ApiError(400, '取消理由を入力してください');
    }

    const sessionId = await prisma.$transaction(async (tx) => {
      await lockPartMeasurementSheetRow(tx, id);
      const sheet = await tx.partMeasurementSheet.findUniqueOrThrow({ where: { id } });
      if (sheet.status !== 'DRAFT') {
        throw new ApiError(409, '下書きのみ取消できます', undefined, 'PART_MEASUREMENT_STATE_CONFLICT');
      }
      await this.assertDraftEditLock(sheet, clientDeviceId);
      await tx.partMeasurementSheet.update({
        where: { id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: r.slice(0, 2000),
          editLockClientDeviceId: null,
          editLockExpiresAt: null
        }
      });
      return sheet.sessionId;
    });
    await this.sessions.refreshCompletedAt(sessionId);
    return this.getById(id);
  }

  async invalidateFinalized(id: string, reason: string, clientDeviceId?: string | null) {
    const sheet = await prisma.partMeasurementSheet.findUnique({ where: { id } });
    if (!sheet) {
      throw new ApiError(404, '記録表が見つかりません');
    }
    if (sheet.status !== 'FINALIZED') {
      throw new ApiError(400, '確定済みのみ無効化できます');
    }
    const r = reason.trim();
    if (r.length === 0) {
      throw new ApiError(400, '無効化理由を入力してください');
    }
    void clientDeviceId;

    const sessionId = sheet.sessionId;
    await prisma.partMeasurementSheet.update({
      where: { id },
      data: {
        status: 'INVALIDATED',
        invalidatedAt: new Date(),
        invalidatedReason: r.slice(0, 2000)
      }
    });
    await this.sessions.refreshCompletedAt(sessionId);
    return this.getById(id);
  }

  buildSheetCsv(sheet: Awaited<ReturnType<PartMeasurementSheetService['getById']>>): string {
    if (sheet.template) {
      assertNumericOnlyMeasurementTemplate(sheet.template);
    }
    const lines: string[] = [];

    lines.push('rowType,key,value');
    lines.push(`H,id,${esc(sheet.id)}`);
    lines.push(`H,sessionId,${esc(sheet.sessionId)}`);
    lines.push(`H,status,${esc(sheet.status)}`);
    lines.push(`H,productNo,${esc(sheet.productNo)}`);
    lines.push(`H,fseiban,${esc(sheet.fseiban)}`);
    lines.push(`H,fhincd,${esc(sheet.fhincd)}`);
    lines.push(`H,fhinmei,${esc(sheet.fhinmei)}`);
    lines.push(`H,machineName,${esc(sheet.machineName)}`);
    lines.push(`H,resourceCd,${esc(sheet.resourceCdSnapshot)}`);
    lines.push(
      `H,processGroup,${esc(sheet.processGroupSnapshot === 'GRINDING' ? 'grinding' : 'cutting')}`
    );
    lines.push(`H,quantity,${esc(sheet.quantity)}`);
    lines.push(`H,createdAt,${esc(sheet.createdAt.toISOString())}`);
    lines.push(`H,finalizedAt,${esc(sheet.finalizedAt?.toISOString() ?? '')}`);
    lines.push(`H,createdByName,${esc(sheet.createdByEmployeeNameSnapshot)}`);
    lines.push(`H,finalizedByName,${esc(sheet.finalizedByEmployeeNameSnapshot)}`);
    lines.push(`H,employeeName,${esc(sheet.employeeNameSnapshot)}`);

    const items = sheet.template?.items ?? [];
    const itemById = new Map(items.map((it) => [it.id, it]));
    const sortedResults = sheet.results.filter((r) => r.value !== null).sort((a, b) => {
      if (a.pieceIndex !== b.pieceIndex) return a.pieceIndex - b.pieceIndex;
      const oa = itemById.get(a.templateItemId)?.sortOrder ?? 0;
      const ob = itemById.get(b.templateItemId)?.sortOrder ?? 0;
      return oa - ob;
    });

    lines.push('rowType,pieceIndex,displayMarker,datumSurface,measurementPoint,measurementLabel,unit,value');
    for (const r of sortedResults) {
      const it = itemById.get(r.templateItemId);
      const val =
        r.value !== null && r.value !== undefined
          ? typeof r.value === 'object' && 'toFixed' in r.value
            ? String(r.value)
            : String(r.value)
          : '';
      lines.push(
        [
          'D',
          esc(r.pieceIndex + 1),
          esc(it?.displayMarker),
          esc(it?.datumSurface),
          esc(it?.measurementPoint),
          esc(it?.measurementLabel),
          esc(it?.unit),
          esc(val)
        ].join(',')
      );
    }

    return `${lines.join('\n')}\n`;
  }
}
