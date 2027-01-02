import { assertClientDeviceOperationScope, type ClientDeviceOperationActor } from '../clients/client-device-resolution.service.js';
import { Prisma, type AssemblyTorqueInputSource } from '@prisma/client';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import {
  assemblyTemplateDetailInclude,
  resolveAssemblyTraceabilityMode,
  type AssemblyTemplateDetailRow
} from './assembly-template.service.js';
import { normalizeAssemblyUpperIdentifier } from './assembly-identifiers.js';
import { isAssemblyUniqueConstraintError } from './assembly-prisma-errors.js';
import {
  assemblyOperatorAccessConflict,
  appendAssemblyOperatorAccess,
  findIdempotentAssemblyOperatorAccess
} from './assembly-operator-access.service.js';
import { resolveActiveAssemblyOperatorNfcUid } from './assembly-operator-nfc-resolve.service.js';
import { computeAssemblyCheckSummary, type AssemblyCheckSummary } from './assembly-check-summary.js';
import {
  assemblyWorkSessionDetailInclude,
  type AssemblyWorkSessionDetail,
} from './assembly-work-session-detail.js';
import {
  runAssemblyTransaction,
  runLockedAssemblyWorkSessionTransaction
} from './assembly-transaction.js';
import { acceptedOkRecords } from './assembly-area-restart.policy.js';
import { lockAssemblyWorkId } from './assembly-work-id-lock.js';
import { lockAssemblyWorkUnits } from './assembly-work-unit-lock.repository.js';
import {
  countUpperLimitNgAttempts,
  toNewtonMetresOrNull,
  UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD
} from '../torque-wrenches/torque-upper-limit-ng.policy.js';
import { AssemblyTorqueTraceabilityService } from '../torque-wrenches/assembly-torque-traceability.service.js';
import { isTorqueWithinLimits } from '../torque-wrenches/torque-limit-judgement.policy.js';
export { assemblyWorkSessionDetailInclude, type AssemblyWorkSessionDetail } from './assembly-work-session-detail.js';

export type AssemblyStartInput = {
  templateId: string;
  productNo: string;
  workId?: string;
  /** Legacy boundary name. New callers should use workId. */
  serialNo?: string;
  nameplateNo?: string | null;
  operatorNfcTagUid: string;
  requestId: string;
  targetUnit: string;
  torqueWrenchId?: string | null;
  clientDeviceId?: string | null;
  clientDeviceNameSnapshot?: string | null;
};

export type AssemblyRegisteredSerialStartInput = {
  lotId: string;
  lotSerialId: string;
  operatorNfcTagUid: string;
  requestId: string;
  clientDeviceId?: string | null;
  clientDeviceNameSnapshot?: string | null;
};

export type AssemblyWorkSessionSummary = {
  id: string;
  workUnitId: string | null;
  lotSerialId: string | null;
  templateId: string;
  status: string;
  productNo: string;
  workId: string;
  /** Legacy compatibility value mirroring workId. */
  serialNo: string;
  nameplateNo: string;
  operatorNameSnapshot: string;
  targetUnit: string;
  torqueWrenchId: string | null;
  startedAt: Date;
  completedAt: Date | null;
  cancelledAt: Date | null;
  updatedAt: Date;
  templateModelCode: string;
  templateProcedurePattern: string;
  templateName: string;
  templateVersion: number;
  currentAreaId: string | null;
  currentAreaName: string | null;
  currentBoltId: string | null;
  currentBoltMarkerNo: number | null;
  acceptedBoltCount: number;
  totalBoltCount: number;
  approval: AssemblyWorkSessionDetail['approval'];
  isTopLevel: boolean;
  formalId: string | null;
};

export type AssemblyTorqueRecordOutcome = {
  kind: 'accepted_ok' | 'recorded_ng' | 'ignored_duplicate';
  movedToBoltId: string | null;
  areaCompleted: boolean;
  allBoltsCompleted: boolean;
  requiresAreaRestart: boolean;
};

export type AssemblyCheckRecordResult = {
  checkItemId: string;
  checked: boolean;
  checkedByOperatorName: string | null;
  checkedAt: Date | null;
};

export type AssemblyWorkSessionCheckItemView = AssemblyTemplateDetailRow['checkItems'][number] & {
  record: AssemblyCheckRecordResult | null;
};

const DUPLICATE_SUPPRESSION_MS = 1000;

function required(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ApiError(400, `${label}が必要です`);
  return trimmed;
}

function sortedAreas(template: AssemblyTemplateDetailRow) {
  return [...template.areas].sort((a, b) => a.sortOrder - b.sortOrder);
}

function sortedBoltsForArea(area: AssemblyTemplateDetailRow['areas'][number]) {
  return [...area.bolts].sort((a, b) => a.sortOrder - b.sortOrder);
}

function flattenBolts(template: AssemblyTemplateDetailRow) {
  return sortedAreas(template).flatMap((area) => sortedBoltsForArea(area).map((bolt) => ({ area, bolt })));
}

function firstPosition(template: AssemblyTemplateDetailRow): { areaId: string; boltId: string } {
  const first = flattenBolts(template)[0];
  if (!first) {
    throw new ApiError(409, 'テンプレートに締付箇所がありません');
  }
  return { areaId: first.area.id, boltId: first.bolt.id };
}

function findBoltPosition(template: AssemblyTemplateDetailRow, boltId: string) {
  return flattenBolts(template).find((entry) => entry.bolt.id === boltId) ?? null;
}

function nextBoltInSameArea(template: AssemblyTemplateDetailRow, currentBoltId: string): string | null {
  const current = findBoltPosition(template, currentBoltId);
  if (!current) return null;
  const bolts = sortedBoltsForArea(current.area);
  const index = bolts.findIndex((bolt) => bolt.id === currentBoltId);
  return index >= 0 ? (bolts[index + 1]?.id ?? null) : null;
}

function nextAreaFirstBolt(template: AssemblyTemplateDetailRow, currentAreaId: string): { areaId: string; boltId: string } | null {
  const areas = sortedAreas(template);
  const index = areas.findIndex((area) => area.id === currentAreaId);
  const nextArea = index >= 0 ? areas[index + 1] : null;
  if (!nextArea) return null;
  const firstBolt = sortedBoltsForArea(nextArea)[0];
  return firstBolt ? { areaId: nextArea.id, boltId: firstBolt.id } : null;
}

function acceptedOkBoltIds(session: AssemblyWorkSessionDetail): Set<string> {
  return new Set(acceptedOkRecords(session).map((record) => record.templateBoltId));
}

function areaIsComplete(session: AssemblyWorkSessionDetail, areaId: string): boolean {
  const area = session.template.areas.find((candidate) => candidate.id === areaId);
  if (!area) return false;
  const okBoltIds = acceptedOkBoltIds(session);
  return sortedBoltsForArea(area).every((bolt) => okBoltIds.has(bolt.id));
}

function allBoltsComplete(session: AssemblyWorkSessionDetail): boolean {
  const okBoltIds = acceptedOkBoltIds(session);
  return flattenBolts(session.template).every(({ bolt }) => okBoltIds.has(bolt.id));
}

function nextAttempt(session: AssemblyWorkSessionDetail, boltId: string): number {
  return session.torqueRecords.filter((record) => record.templateBoltId === boltId).length + 1;
}

function recentlyAcceptedDuplicate(session: AssemblyWorkSessionDetail, now: Date): boolean {
  const last = [...session.torqueRecords]
    .reverse()
    .find((record) => record.accepted && record.judgement === 'OK');
  if (!last) return false;
  return now.getTime() - last.recordedAt.getTime() < DUPLICATE_SUPPRESSION_MS;
}

function duplicateWorkIdError(workId: string): ApiError {
  return new ApiError(409, `作業用ID ${workId} は既に登録済みです`);
}

function sessionStateConflict(message: string): ApiError {
  return new ApiError(409, message, undefined, 'ASSEMBLY_SESSION_STATE_CONFLICT');
}

function buildCheckSummary(session: AssemblyWorkSessionDetail): AssemblyCheckSummary {
  return computeAssemblyCheckSummary(session.template.checkItems, session.checkRecords);
}

function buildCheckItemsWithRecords(session: AssemblyWorkSessionDetail): AssemblyWorkSessionCheckItemView[] {
  const recordByItemId = new Map(session.checkRecords.map((record) => [record.checkItemId, record]));
  return session.template.checkItems.map((item) => {
    const record = recordByItemId.get(item.id);
    return {
      ...item,
      record: record
        ? {
            checkItemId: record.checkItemId,
            checked: record.checked,
            checkedByOperatorName: record.checkedByOperatorName,
            checkedAt: record.checked ? record.checkedAt : null
          }
        : null
    };
  });
}

export class AssemblyWorkSessionService {
  constructor(
    private readonly torqueConfirmationGate: Pick<
      AssemblyTorqueTraceabilityService,
      'listUsableConfirmations'
    > = new AssemblyTorqueTraceabilityService()
  ) {}

  buildCheckSummary(session: AssemblyWorkSessionDetail): AssemblyCheckSummary {
    return buildCheckSummary(session);
  }

  buildCheckItemsWithRecords(session: AssemblyWorkSessionDetail): AssemblyWorkSessionCheckItemView[] {
    return buildCheckItemsWithRecords(session);
  }

  async start(input: AssemblyStartInput): Promise<AssemblyWorkSessionDetail> {
    const productNo = required(normalizeAssemblyUpperIdentifier(input.productNo), '製番').slice(0, 120);
    const workId = required(normalizeAssemblyUpperIdentifier(input.workId ?? input.serialNo), '作業用ID').slice(0, 120);
    const nameplateNo = (input.nameplateNo?.trim() || workId).slice(0, 120);
    const targetUnit = required(normalizeAssemblyUpperIdentifier(input.targetUnit), '機種名').slice(0, 120);
    try {
      return await runAssemblyTransaction(async (tx) => {
        await lockAssemblyWorkId(tx, workId);
        const idempotent = await findIdempotentAssemblyOperatorAccess(tx, {
          requestId: input.requestId,
          accessType: 'START',
          operatorNfcTagUid: input.operatorNfcTagUid,
          workId
        });
        if (idempotent) {
          const torqueWrenchId =
            resolveAssemblyTraceabilityMode(idempotent.template.traceabilityMode) === 'LEGACY'
              ? required(input.torqueWrenchId ?? '', '使用トルクレンチ').slice(0, 120)
              : '';
          if (
            idempotent.templateId !== input.templateId ||
            idempotent.productNo !== productNo ||
            idempotent.workId !== workId ||
            idempotent.nameplateNo !== nameplateNo ||
            idempotent.targetUnit !== targetUnit ||
            idempotent.torqueWrenchId !== torqueWrenchId
          ) {
            throw assemblyOperatorAccessConflict(
              '同じrequestIdを異なる作業開始内容には使用できません'
            );
          }
          return idempotent;
        }

        const operator = await resolveActiveAssemblyOperatorNfcUid(
          tx,
          input.operatorNfcTagUid
        );
        const template = await tx.assemblyTemplate.findFirst({
          where: { id: input.templateId, isActive: true },
          include: assemblyTemplateDetailInclude
        });
        if (!template) throw new ApiError(404, '有効な組立テンプレートが見つかりません');
        const first = firstPosition(template);

        const workUnit = await tx.assemblyWorkUnit.findUnique({
          where: { workId },
          include: { lotSerial: true }
        });
        let workUnitId = workUnit?.id ?? null;
        if (workUnit) {
          if (workUnit.invalidatedAt) {
            throw sessionStateConflict('削除済みの作業用IDは開始できません');
          }
          const existing = await tx.assemblyWorkSession.findUnique({
            where: { workUnitId: workUnit.id },
            include: assemblyWorkSessionDetailInclude
          });
          if (existing) {
            throw sessionStateConflict('この作業用IDは既に開始されています。仕掛中から再開してください。');
          }
          if (workUnit.lotSerial) throw duplicateWorkIdError(workId);
        } else {
          const createdWorkUnit = await tx.assemblyWorkUnit.create({ data: { workId } });
          workUnitId = createdWorkUnit.id;
        }
        if (!workUnitId) throw duplicateWorkIdError(workId);

        const session = await tx.assemblyWorkSession.create({
          data: {
            templateId: template.id,
            workUnitId,
            productNo,
            workId,
            nameplateNo,
            operatorEmployeeId: operator.employeeId,
            operatorNameSnapshot: operator.displayName,
            targetUnit,
            torqueWrenchId:
              resolveAssemblyTraceabilityMode(template.traceabilityMode) === 'LEGACY'
                ? required(input.torqueWrenchId ?? '', '使用トルクレンチ').slice(0, 120)
                : '',
            clientDeviceId: input.clientDeviceId ?? null,
            clientDeviceNameSnapshot: input.clientDeviceNameSnapshot ?? null,
            currentAreaId: first.areaId,
            currentBoltId: first.boltId
          },
          include: assemblyWorkSessionDetailInclude
        });
        await appendAssemblyOperatorAccess(tx, {
          sessionId: session.id,
          accessType: 'START',
          requestId: input.requestId,
          operatorNfcTagUid: input.operatorNfcTagUid,
          actor: {
            clientDeviceId: input.clientDeviceId ?? null,
            clientDeviceNameSnapshot: input.clientDeviceNameSnapshot ?? null
          },
          operator
        });
        return session;
      });
    } catch (error) {
      if (isAssemblyUniqueConstraintError(error)) throw duplicateWorkIdError(workId);
      throw error;
    }
  }

  async startRegisteredSerial(input: AssemblyRegisteredSerialStartInput): Promise<AssemblyWorkSessionDetail> {
    try {
      return await runAssemblyTransaction(async (tx) => {
        const idempotent = await findIdempotentAssemblyOperatorAccess(tx, {
          requestId: input.requestId,
          accessType: 'START',
          operatorNfcTagUid: input.operatorNfcTagUid,
          lotSerialId: input.lotSerialId
        });
        if (idempotent) return idempotent;

        const target = await tx.assemblyLotSerial.findFirst({
          where: { id: input.lotSerialId, lotId: input.lotId },
          select: { id: true, workUnitId: true }
        });
        if (!target) throw new ApiError(404, 'ロット内シリアルが見つかりません');
        await lockAssemblyWorkUnits(tx, [target.workUnitId]);

        const idempotentAfterLock = await findIdempotentAssemblyOperatorAccess(tx, {
          requestId: input.requestId,
          accessType: 'START',
          operatorNfcTagUid: input.operatorNfcTagUid,
          lotSerialId: input.lotSerialId
        });
        if (idempotentAfterLock) return idempotentAfterLock;

        const lotSerial = await tx.assemblyLotSerial.findFirst({
          where: { id: input.lotSerialId, lotId: input.lotId },
          include: {
            workUnit: true,
            workSession: { include: assemblyWorkSessionDetailInclude },
            lot: {
              include: {
                template: {
                  include: assemblyTemplateDetailInclude
                }
              }
            }
          }
        });
        if (!lotSerial) throw new ApiError(404, 'ロット内シリアルが見つかりません');
        if (lotSerial.workUnit.invalidatedAt) {
          throw new ApiError(409, '削除済みの作業用IDは開始できません');
        }

        if (lotSerial.workSession) {
          throw sessionStateConflict('この作業用IDは既に開始されています。再読込して仕掛中から再開してください。');
        }

        const existing = await tx.assemblyWorkSession.findUnique({
          where: { workUnitId: lotSerial.workUnitId },
          include: assemblyWorkSessionDetailInclude
        });
        if (existing) {
          throw sessionStateConflict('この作業用IDは既に開始されています。再読込して仕掛中から再開してください。');
        }

        const operator = await resolveActiveAssemblyOperatorNfcUid(
          tx,
          input.operatorNfcTagUid
        );
        const first = firstPosition(lotSerial.lot.template);
        const session = await tx.assemblyWorkSession.create({
          data: {
            templateId: lotSerial.lot.templateId,
            workUnitId: lotSerial.workUnitId,
            lotSerialId: lotSerial.id,
            productNo: lotSerial.lot.productNo,
            workId: lotSerial.workUnit.workId,
            nameplateNo: lotSerial.workUnit.workId,
            operatorEmployeeId: operator.employeeId,
            operatorNameSnapshot: operator.displayName,
            targetUnit: lotSerial.lot.targetUnit,
            torqueWrenchId: lotSerial.lot.torqueWrenchId,
            clientDeviceId: input.clientDeviceId ?? lotSerial.lot.clientDeviceId,
            clientDeviceNameSnapshot: input.clientDeviceNameSnapshot ?? lotSerial.lot.clientDeviceNameSnapshot,
            currentAreaId: first.areaId,
            currentBoltId: first.boltId
          },
          include: assemblyWorkSessionDetailInclude
        });
        await appendAssemblyOperatorAccess(tx, {
          sessionId: session.id,
          accessType: 'START',
          requestId: input.requestId,
          operatorNfcTagUid: input.operatorNfcTagUid,
          actor: {
            clientDeviceId: input.clientDeviceId ?? lotSerial.lot.clientDeviceId,
            clientDeviceNameSnapshot:
              input.clientDeviceNameSnapshot ?? lotSerial.lot.clientDeviceNameSnapshot
          },
          operator
        });
        return session;
      });
    } catch (error) {
      if (isAssemblyUniqueConstraintError(error)) throw new ApiError(409, 'この作業用IDは既に作業に使用されています');
      throw error;
    }
  }

  async getDetail(id: string): Promise<AssemblyWorkSessionDetail | null> {
    return prisma.assemblyWorkSession.findUnique({
      where: { id },
      include: assemblyWorkSessionDetailInclude
    });
  }

  async listSummary(params: {
    status?: 'in_progress' | 'completed' | 'cancelled' | 'all';
    approval?: 'pending';
    limit?: number;
    productNo?: string;
    workId?: string;
    /** Legacy query parameter. */
    serialNo?: string;
  } = {}): Promise<AssemblyWorkSessionSummary[]> {
    const statusMap = {
      in_progress: 'IN_PROGRESS',
      completed: 'COMPLETED',
      cancelled: 'CANCELLED'
    } as const;
    const status = params.status && params.status !== 'all' ? statusMap[params.status] : undefined;
    const productNo = params.productNo ? normalizeAssemblyUpperIdentifier(params.productNo) : '';
    const workId = params.workId ?? params.serialNo;
    const normalizedWorkId = workId ? normalizeAssemblyUpperIdentifier(workId) : '';
    const limit = Math.min(Math.max(Math.trunc(params.limit ?? 50), 1), 100);

    const sessions = await prisma.assemblyWorkSession.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(params.approval === 'pending' ? { approval: null } : {}),
        workUnit: { invalidatedAt: null },
        ...(productNo ? { productNo: { equals: productNo, mode: 'insensitive' } } : {}),
        ...(normalizedWorkId ? { workId: { equals: normalizedWorkId, mode: 'insensitive' } } : {})
      },
      include: {
        template: {
          select: {
            id: true,
            modelCode: true,
            procedurePattern: true,
            name: true,
            version: true,
            areas: {
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                areaName: true,
                bolts: {
                  orderBy: { sortOrder: 'asc' },
                  select: {
                    id: true,
                    markerNo: true
                  }
                }
              }
            }
          }
        },
        torqueRecords: { where: { accepted: true, judgement: 'OK' }, select: { templateBoltId: true, accepted: true, judgement: true, createdAt: true } },
        restartLogs: { select: { areaId: true, createdAt: true } },
        approval: true,
        workUnit: {
          select: {
            childCompositionLinks: { where: { unlinkedAt: null }, select: { id: true }, take: 1 },
            formalIdentifierAssignments: { where: { supersededAt: null }, select: { formalId: true }, take: 1 }
          }
        }
      },
      orderBy: [{ updatedAt: 'desc' }, { startedAt: 'desc' }],
      take: limit
    });

    return sessions.map((session) => {
      const bolts = session.template.areas.flatMap((area) => area.bolts.map((bolt) => ({ area, bolt })));
      const acceptedBoltCount = new Set(acceptedOkRecords(session).map((record) => record.templateBoltId)).size;
      const current = bolts.find(({ bolt }) => bolt.id === session.currentBoltId) ?? null;
      const currentArea = session.template.areas.find((area) => area.id === session.currentAreaId) ?? current?.area ?? null;
      return {
        id: session.id,
        workUnitId: session.workUnitId,
        lotSerialId: session.lotSerialId,
        templateId: session.templateId,
        status: session.status,
        productNo: session.productNo,
        workId: session.workId,
        serialNo: session.workId,
        nameplateNo: session.nameplateNo,
        operatorNameSnapshot: session.operatorNameSnapshot,
        targetUnit: session.targetUnit,
        torqueWrenchId: session.torqueWrenchId,
        startedAt: session.startedAt,
        completedAt: session.completedAt,
        cancelledAt: session.cancelledAt,
        updatedAt: session.updatedAt,
        templateModelCode: session.template.modelCode,
        templateProcedurePattern: session.template.procedurePattern,
        templateName: session.template.name,
        templateVersion: session.template.version,
        currentAreaId: session.currentAreaId,
        currentAreaName: currentArea?.areaName ?? null,
        currentBoltId: session.currentBoltId,
        currentBoltMarkerNo: current?.bolt.markerNo ?? null,
        acceptedBoltCount,
        totalBoltCount: bolts.length,
        approval: session.approval,
        isTopLevel: session.workUnit != null && session.workUnit.childCompositionLinks.length === 0,
        formalId: session.workUnit?.formalIdentifierAssignments[0]?.formalId ?? null
      };
    });
  }

  async recordTorque(input: {
    sessionId: string;
    actorDevice?: ClientDeviceOperationActor | null;
    value: number;
    inputSource: AssemblyTorqueInputSource;
    expectedBoltId?: string;
    expectedRecordCount?: number;
    rawPayload?: unknown;
  }): Promise<{ session: AssemblyWorkSessionDetail; outcome: AssemblyTorqueRecordOutcome }> {
    if (!Number.isFinite(input.value)) throw new ApiError(400, 'トルク値が不正です');
    const now = new Date();
    const result = await runLockedAssemblyWorkSessionTransaction(input.sessionId, async (tx, session) => {
      assertClientDeviceOperationScope(input.actorDevice ?? null, session.clientDeviceId);
      if (session.status !== 'IN_PROGRESS') throw sessionStateConflict('この作業は入力できない状態です');
      // NG ではボルトが進まないため、表示時点から記録が増えた場合も再送を受け付けない。
      if ((input.expectedBoltId !== undefined && input.expectedBoltId !== session.currentBoltId) ||
          (input.expectedRecordCount !== undefined && input.expectedRecordCount !== session.torqueRecords.length)) {
        throw sessionStateConflict('締付記録が更新されました。現在の締付箇所を確認してください。');
      }
      if (!session.currentAreaId || !session.currentBoltId) {
        throw new ApiError(409, '現在のエリアは完了しています。次工程へ進むか作業完了してください。');
      }
      const current = findBoltPosition(session.template, session.currentBoltId);
      if (!current) throw new ApiError(409, '現在の締付箇所がテンプレートに存在しません');
      const attempt = nextAttempt(session, current.bolt.id);
      // 手入力の数字はボルトの単位で打つ約束。記録にはその単位と N·m の値も残す。
      const inputUnit = current.bolt.unit;
      const valueNm = toNewtonMetresOrNull(input.value, inputUnit);

      if (recentlyAcceptedDuplicate(session, now)) {
        await tx.assemblyTorqueRecord.create({
          data: {
            sessionId: session.id,
            templateBoltId: current.bolt.id,
            attempt,
            inputSource: input.inputSource,
            rawPayload: input.rawPayload as Prisma.InputJsonValue | undefined,
            value: input.value,
            inputUnit,
            valueNm,
            judgement: 'IGNORED',
            accepted: false,
            ignoredReason: 'DUPLICATE_WITHIN_1S',
            recordedAt: now
          }
        });
        return {
          outcome: {
            kind: 'ignored_duplicate' as const,
            movedToBoltId: current.bolt.id,
            areaCompleted: false,
            allBoltsCompleted: allBoltsComplete(session),
            requiresAreaRestart: false
          }
        };
      }

      // 現物確認が必須の型紙では、機器入力と同じく、今のボルトの現物確認が済むまで受け付けない。
      if (resolveAssemblyTraceabilityMode(session.template.traceabilityMode) === 'REQUIRED') {
        // 端末の付いていないセッションでは、操作した端末の現物確認で照合する(確認はその端末の ID で残るため)。
        const deviceId = session.clientDeviceId ?? input.actorDevice?.id ?? null;
        const confirmed = deviceId
          ? (await this.torqueConfirmationGate.listUsableConfirmations(tx, session, deviceId)).length > 0
          : false;
        if (!confirmed) {
          throw new ApiError(409, '先に現物確認を完了してください。', undefined, 'CONFIRMATION_REQUIRED');
        }
      }
      // 値と上下限は同じ単位なのでそのまま比べる。上下限は入れ替えない(機器入力と同じ)。
      const accepted = isTorqueWithinLimits(input.value, current.bolt.lowerLimit, current.bolt.upperLimit);
      const judgement = accepted ? 'OK' : 'NG';
      await tx.assemblyTorqueRecord.create({
        data: {
          sessionId: session.id,
          templateBoltId: current.bolt.id,
          attempt,
          inputSource: input.inputSource,
          rawPayload: input.rawPayload as Prisma.InputJsonValue | undefined,
          value: input.value,
          inputUnit,
          valueNm,
          judgement,
          accepted,
          recordedAt: now
        }
      });

      if (!accepted) {
        const requiresAreaRestart =
          countUpperLimitNgAttempts(session.torqueRecords, current.bolt.id, current.bolt, { value: input.value, inputUnit }) >=
          UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD;
        return {
          outcome: {
            kind: 'recorded_ng' as const,
            movedToBoltId: current.bolt.id,
            areaCompleted: false,
            allBoltsCompleted: false,
            requiresAreaRestart
          }
        };
      }

      const nextBoltId = nextBoltInSameArea(session.template, current.bolt.id);
      await tx.assemblyWorkSession.update({
        where: { id: session.id },
        data: {
          currentAreaId: current.area.id,
          currentBoltId: nextBoltId
        }
      });
      return {
        outcome: {
          kind: 'accepted_ok' as const,
          movedToBoltId: nextBoltId,
          areaCompleted: nextBoltId === null,
          allBoltsCompleted: false,
          requiresAreaRestart: false
        }
      };
    });

    const nextSession = await this.getDetail(input.sessionId);
    if (!nextSession) throw new ApiError(404, '作業セッションが見つかりません');
    return {
      session: nextSession,
      outcome: {
        ...result.outcome,
        allBoltsCompleted: allBoltsComplete(nextSession)
      }
    };
  }

  async advanceArea(sessionId: string, actorDevice: ClientDeviceOperationActor | null = null): Promise<AssemblyWorkSessionDetail> {
    return runLockedAssemblyWorkSessionTransaction(sessionId, async (tx, session) => {
      assertClientDeviceOperationScope(actorDevice, session.clientDeviceId);
      if (session.status !== 'IN_PROGRESS') throw sessionStateConflict('この作業は進行中ではありません');
      if (!session.currentAreaId) throw sessionStateConflict('次の工程はありません。作業完了してください。');
      if (session.currentBoltId) throw sessionStateConflict('現在のエリアに未完了の締付箇所があります');
      if (!areaIsComplete(session, session.currentAreaId)) {
        throw sessionStateConflict('現在のエリアが完了していません');
      }
      const next = nextAreaFirstBolt(session.template, session.currentAreaId);
      return tx.assemblyWorkSession.update({
        where: { id: session.id },
        data: {
          currentAreaId: next?.areaId ?? null,
          currentBoltId: next?.boltId ?? null
        },
        include: assemblyWorkSessionDetailInclude
      });
    });
  }

  async restartArea(sessionId: string, params: { areaId?: string | null; reason?: string | null }, actorDevice: ClientDeviceOperationActor | null = null): Promise<AssemblyWorkSessionDetail> {
    return runLockedAssemblyWorkSessionTransaction(sessionId, async (tx, session) => {
      assertClientDeviceOperationScope(actorDevice, session.clientDeviceId);
      if (session.status !== 'IN_PROGRESS') throw sessionStateConflict('この作業は進行中ではありません');
      const areaId = params.areaId?.trim() || session.currentAreaId;
      if (!areaId) throw new ApiError(400, 'やり直すエリアがありません');
      const area = session.template.areas.find((candidate) => candidate.id === areaId);
      if (!area) throw new ApiError(404, 'エリアが見つかりません');
      const firstBolt = sortedBoltsForArea(area)[0];
      if (!firstBolt) throw sessionStateConflict('エリアに締付箇所がありません');
      const reason = params.reason?.trim() || 'エリアやり直し';
      await tx.assemblyAreaRestartLog.create({
        data: { sessionId: session.id, areaId, reason: reason.slice(0, 500) }
      });
      return tx.assemblyWorkSession.update({
        where: { id: session.id },
        data: {
          currentAreaId: areaId,
          currentBoltId: firstBolt.id
        },
        include: assemblyWorkSessionDetailInclude
      });
    });
  }

  async recordCheck(input: {
    sessionId: string;
    actorDevice?: ClientDeviceOperationActor | null;
    checkItemId: string;
    checked: boolean;
  }): Promise<{ record: AssemblyCheckRecordResult; checkSummary: AssemblyCheckSummary }> {
    const now = new Date();
    await runLockedAssemblyWorkSessionTransaction(input.sessionId, async (tx, session) => {
      assertClientDeviceOperationScope(input.actorDevice ?? null, session.clientDeviceId);
      if (session.status !== 'IN_PROGRESS') throw sessionStateConflict('この作業は入力できない状態です');

      const checkItem = session.template.checkItems.find((item) => item.id === input.checkItemId);
      if (!checkItem) throw new ApiError(404, 'チェック項目が見つかりません');

      await tx.assemblyCheckRecord.upsert({
        where: {
          sessionId_checkItemId: {
            sessionId: session.id,
            checkItemId: checkItem.id
          }
        },
        create: {
          sessionId: session.id,
          checkItemId: checkItem.id,
          checked: input.checked,
          checkedByOperatorName: session.operatorNameSnapshot,
          checkedAt: now
        },
        update: {
          checked: input.checked,
          checkedByOperatorName: session.operatorNameSnapshot,
          ...(input.checked ? { checkedAt: now } : {})
        }
      });
    });

    const session = await this.getDetail(input.sessionId);
    if (!session) throw new ApiError(404, '作業セッションが見つかりません');
    const record = session.checkRecords.find((candidate) => candidate.checkItemId === input.checkItemId);
    if (!record) throw new ApiError(500, 'チェック記録の保存に失敗しました');
    return {
      record: {
        checkItemId: record.checkItemId,
        checked: record.checked,
        checkedByOperatorName: record.checkedByOperatorName,
        checkedAt: record.checked ? record.checkedAt : null
      },
      checkSummary: buildCheckSummary(session)
    };
  }

  async complete(sessionId: string, actorDevice: ClientDeviceOperationActor | null = null): Promise<AssemblyWorkSessionDetail> {
    return runLockedAssemblyWorkSessionTransaction(sessionId, async (tx, session) => {
      assertClientDeviceOperationScope(actorDevice, session.clientDeviceId);
      if (session.status !== 'IN_PROGRESS') throw sessionStateConflict('この作業は進行中ではありません');
      if (!allBoltsComplete(session)) throw sessionStateConflict('未完了の締付箇所があります');
      const checkSummary = buildCheckSummary(session);
      if (!checkSummary.allRequiredCompleted) {
        throw new ApiError(409, '必須チェック項目が未完了です', { checkSummary }, 'ASSEMBLY_SESSION_STATE_CONFLICT');
      }
      return tx.assemblyWorkSession.update({
        where: { id: session.id },
        data: {
          status: 'COMPLETED',
          completedAt: new Date(),
          currentAreaId: null,
          currentBoltId: null
        },
        include: assemblyWorkSessionDetailInclude
      });
    });
  }

  async cancel(sessionId: string, reason?: string | null, actorDevice: ClientDeviceOperationActor | null = null): Promise<AssemblyWorkSessionDetail> {
    return runLockedAssemblyWorkSessionTransaction(sessionId, async (tx, session) => {
      assertClientDeviceOperationScope(actorDevice, session.clientDeviceId);
      if (session.status !== 'IN_PROGRESS') throw sessionStateConflict('この作業は進行中ではありません');
      return tx.assemblyWorkSession.update({
        where: { id: session.id },
        data: {
          status: 'CANCELLED',
          cancelledAt: new Date(),
          cancelReason: reason?.trim() || null
        },
        include: assemblyWorkSessionDetailInclude
      });
    });
  }
}
