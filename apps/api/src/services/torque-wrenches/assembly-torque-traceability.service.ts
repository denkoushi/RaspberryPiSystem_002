import { assertClientDeviceOperationScope, type ClientDeviceOperationActor } from '../clients/client-device-resolution.service.js';
import type { TorqueWrenchRejectionReason } from '@raspi-system/shared-types';
import { Prisma, type AssemblyTemplateBolt } from '@prisma/client';
import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import {
  runAssemblyTransaction
} from '../assembly/assembly-transaction.js';
import { lockAssemblyWorkSession } from '../assembly/assembly-work-session-lock.repository.js';
import { resolveAssemblyTraceabilityMode } from '../assembly/assembly-template.service.js';
import {
  assemblyWorkSessionDetailInclude,
  type AssemblyWorkSessionDetail
} from '../assembly/assembly-work-session-detail.js';
import { TorqueUnitConverter, UnsupportedTorqueUnitError } from './torque-unit-converter.js';
import { isTorqueWithinLimits } from './torque-limit-judgement.policy.js';
import {
  countUpperLimitNgAttempts,
  recordRequiresAreaRestart,
  UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD
} from './torque-upper-limit-ng.policy.js';
import {
  TorqueWrenchEligibilityPolicy,
  torqueConditionFingerprint
} from './torque-wrench-eligibility.policy.js';
import { normalizeTorqueWrenchKey } from './torque-wrench-normalization.js';
import {
  normalizeTorqueWrenchSettingVerificationMode,
  nullableSettingHistoryId,
  usesRegisteredTorqueWrenchSetting,
  type TorqueWrenchSettingVerificationMode
} from './torque-wrench-setting-mode.policy.js';
import { torqueWrenchSettingEvidenceSnapshot } from './torque-wrench-setting-evidence.policy.js';
import {
  serializeTorqueWrenchConditionTarget as boltTarget,
  serializeTorqueWrenchConfirmation,
  serializeTorqueWrenchProfile
} from './torque-wrench-serialization.js';
import { TorqueWrenchConfirmationStateRepository } from './torque-wrench-confirmation-state.repository.js';
import {
  TorqueWrenchConfirmationUsePolicy,
  type TorqueWrenchConfirmationEvidence,
  type TorqueWrenchLeaseEvidence
} from './torque-wrench-confirmation-use.policy.js';
import { evaluateAgentConnectionLease } from './torque-wrench-connection-lease.service.js';
import { lockTorqueWrenchProfile } from './torque-wrench-lock.repository.js';
import {
  candidateFromProfile,
  capabilityGroupEligibilityInclude,
  conditionFromBolt,
  type EligibilityCapabilityGroup,
  type EligibilityProfile,
  profileEligibilityInclude
} from './torque-wrench-use-context.js';

export type TraceabilityOutcome = {
  kind: 'accepted_ok' | 'recorded_ng' | 'rejected';
  torqueRecordId: string;
  movedToBoltId: string | null;
  areaCompleted: boolean;
  allBoltsCompleted: boolean;
  requiresAreaRestart: boolean;
  rejectionReason?: TorqueWrenchRejectionReason;
};

export type AgentTorqueRecordInput = {
  actorDevice?: ClientDeviceOperationActor | null;
  sessionId: string;
  clientDeviceId: string;
  sourceEventKey: string;
  expectedTemplateBoltId: string;
  confirmationId: string;
  serialNumber: string;
  value: number;
  unit: string;
  rawPayload?: unknown;
  deviceRecordedAt?: Date | null;
  deviceMemoryCounter?: string | null;
  deviceJudgement?: string | null;
  connectionLeaseId?: string | null;
  connectionLeaseGeneration?: number | null;
};

function settingVerificationMode(profile: { model: { settingVerificationMode?: string | null } }): TorqueWrenchSettingVerificationMode {
  return normalizeTorqueWrenchSettingVerificationMode(profile.model.settingVerificationMode);
}

function findCurrentBolt(session: AssemblyWorkSessionDetail): AssemblyTemplateBolt {
  if (resolveAssemblyTraceabilityMode(session.template.traceabilityMode) !== 'REQUIRED') {
    throw new ApiError(409, 'この作業は従来方式のテンプレートです', undefined, 'LEGACY_TRACEABILITY_MODE');
  }
  if (!session.currentBoltId) throw new ApiError(409, '現在の締付箇所がありません');
  const bolt = session.template.areas.flatMap((area) => area.bolts).find((candidate) => candidate.id === session.currentBoltId);
  if (!bolt) throw new ApiError(409, '現在の締付箇所がテンプレートに存在しません');
  return bolt;
}

function nextAttempt(session: AssemblyWorkSessionDetail, boltId: string): number {
  return session.torqueRecords.filter((record) => record.templateBoltId === boltId).length + 1;
}

function nextBoltInArea(session: AssemblyWorkSessionDetail, boltId: string): { areaId: string; nextBoltId: string | null } {
  for (const area of [...session.template.areas].sort((a, b) => a.sortOrder - b.sortOrder)) {
    const bolts = [...area.bolts].sort((a, b) => a.sortOrder - b.sortOrder);
    const index = bolts.findIndex((bolt) => bolt.id === boltId);
    if (index >= 0) return { areaId: area.id, nextBoltId: bolts[index + 1]?.id ?? null };
  }
  throw new ApiError(409, '現在の締付箇所が工程内に存在しません');
}

function isAllCompleteAfter(session: AssemblyWorkSessionDetail, newlyAcceptedBoltId?: string): boolean {
  const accepted = new Set(
    session.torqueRecords
      .filter((record) => record.accepted && record.judgement === 'OK')
      .map((record) => record.templateBoltId)
  );
  if (newlyAcceptedBoltId) accepted.add(newlyAcceptedBoltId);
  return session.template.areas.flatMap((area) => area.bolts).every((bolt) => accepted.has(bolt.id));
}

function isUniqueConstraintError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error as { code?: string }).code === 'P2002');
}

type UsableConfirmationDb = Pick<Prisma.TransactionClient, 'torqueWrenchProfile' | 'torqueWrenchCapabilityGroup'
  | 'assemblyTorqueWrenchConfirmation' | 'torqueTrainingWrenchConfirmation' | 'torqueWrenchUsageLease'>;
export class AssemblyTorqueTraceabilityService {
  constructor(
    private readonly eligibilityPolicy = new TorqueWrenchEligibilityPolicy(),
    private readonly confirmationPolicy = new TorqueWrenchConfirmationUsePolicy(),
    private readonly confirmationRepository = new TorqueWrenchConfirmationStateRepository()
  ) {}

  private async loadCapabilityGroup(capabilityGroupId: string, db: UsableConfirmationDb = prisma): Promise<EligibilityCapabilityGroup> {
    const group = await db.torqueWrenchCapabilityGroup.findUnique({
      where: { id: capabilityGroupId },
      include: capabilityGroupEligibilityInclude
    });
    if (!group) throw new ApiError(409, '適合グループが見つかりません', undefined, 'WRONG_CAPABILITY_GROUP');
    return group;
  }

  async listCompatible(sessionId: string) {
    const session = await prisma.assemblyWorkSession.findUnique({
      where: { id: sessionId },
      include: assemblyWorkSessionDetailInclude
    });
    if (!session) throw new ApiError(404, '作業セッションが見つかりません');
    const bolt = findCurrentBolt(session);
    if (!bolt.capabilityGroupId) throw new ApiError(409, '現在の締付箇所に適合グループがありません');
    const capabilityGroup = await this.loadCapabilityGroup(bolt.capabilityGroupId);
    const profiles = await prisma.torqueWrenchProfile.findMany({
      where: { modelId: { in: capabilityGroup.models.map((link) => link.modelId) } },
      include: profileEligibilityInclude,
      orderBy: { serialNumberKey: 'asc' }
    });
    const condition = conditionFromBolt(bolt);
    return profiles.flatMap((profile) => {
      const decision = this.eligibilityPolicy.evaluate(
        condition,
        candidateFromProfile(profile, capabilityGroup)
      );
      const mode = settingVerificationMode(profile);
      return decision.eligible
        ? [
            {
              profile: serializeTorqueWrenchProfile(profile),
              currentSetting: usesRegisteredTorqueWrenchSetting(mode)
                ? profile.settingHistories[0] ?? null
                : null,
              settingVerificationMode: mode,
              target: boltTarget(bolt),
              conditionFingerprint: decision.conditionFingerprint
            }
          ]
        : [];
    });
  }

  async confirm(input: {
    actorDevice?: ClientDeviceOperationActor | null;
    sessionId: string;
    clientDeviceId: string;
    clientDeviceName: string;
    expectedTemplateBoltId: string;
    torqueWrenchProfileId: string;
    physicalDisplayConfirmed: boolean;
  }) {
    if (!input.physicalDisplayConfirmed) {
      throw new ApiError(400, '現物の製造番号と設定表示の確認が必要です');
    }
    return runAssemblyTransaction(async (tx) => {
      await lockTorqueWrenchProfile(tx, input.torqueWrenchProfileId);
      const session = await lockAssemblyWorkSession(tx, input.sessionId);
      assertClientDeviceOperationScope(
        input.actorDevice === undefined ? { id: input.clientDeviceId, canProxyOtherDevices: false } : input.actorDevice,
        session.clientDeviceId
      );
      if (session.workUnit?.invalidatedAt) {
        throw new ApiError(409, '削除済みの作業用IDは変更できません', undefined, 'ASSEMBLY_WORK_UNIT_INVALIDATED');
      }
      const bolt = findCurrentBolt(session);
      if (bolt.id !== input.expectedTemplateBoltId) {
        throw new ApiError(409, '表示中の丸数字が更新されています', undefined, 'STALE_TEMPLATE_BOLT');
      }
      const profile = await tx.torqueWrenchProfile.findUnique({
        where: { id: input.torqueWrenchProfileId },
        include: profileEligibilityInclude
      });
      if (!profile || !bolt.capabilityGroupId) throw new ApiError(404, '物理トルクレンチが見つかりません');
      const capabilityGroup = await tx.torqueWrenchCapabilityGroup.findUnique({
        where: { id: bolt.capabilityGroupId },
        include: capabilityGroupEligibilityInclude
      });
      if (!capabilityGroup) throw new ApiError(409, '適合グループが見つかりません', undefined, 'WRONG_CAPABILITY_GROUP');
      const decision = this.eligibilityPolicy.evaluate(
        conditionFromBolt(bolt),
        candidateFromProfile(profile, capabilityGroup)
      );
      if (!decision.eligible) {
        throw new ApiError(409, 'このトルクレンチは現在の締付条件に適合しません', { reason: decision.reason }, decision.reason);
      }
      const mode = settingVerificationMode(profile);
      const setting = profile.settingHistories[0] ?? null;
      if (usesRegisteredTorqueWrenchSetting(mode) && !setting) {
        throw new ApiError(409, '現在設定が登録されていません', undefined, 'SETTING_HISTORY_MISSING');
      }
      const lease = await this.confirmationRepository.findLease(tx, profile.id);
      const confirmationData = {
          sessionId: session.id,
          templateBoltId: bolt.id,
          torqueWrenchProfileId: profile.id,
          settingHistoryId: nullableSettingHistoryId(mode, setting?.id),
          settingVerificationMode: mode,
          observedLeaseGeneration: lease?.generation ?? 0,
          observedAdoptedConfirmationId: lease?.adoptedConfirmationId ?? null,
          conditionFingerprint: decision.conditionFingerprint,
          operatorEmployeeId: session.operatorEmployeeId,
          operatorNameSnapshot: session.operatorNameSnapshot,
          clientDeviceId: input.clientDeviceId,
          clientDeviceNameSnapshot: input.clientDeviceName
      };
      const confirmation = await tx.assemblyTorqueWrenchConfirmation.create({ data: confirmationData });
      return serializeTorqueWrenchConfirmation(
        confirmation,
        mode,
        boltTarget(bolt)
      );
    });
  }

  async listCurrentConfirmations(sessionId: string, clientDeviceId?: string) {
    const session = await prisma.assemblyWorkSession.findUnique({
      where: { id: sessionId },
      include: assemblyWorkSessionDetailInclude
    });
    if (!session) throw new ApiError(404, '作業セッションが見つかりません');
    return this.listUsableConfirmations(prisma, session, clientDeviceId);
  }

  /** 今のボルトに使える現物確認(キオスクの「確認済み」と同じ判定)。手入力の受付にもロック中の tx で使う。 */
  async listUsableConfirmations(db: UsableConfirmationDb, session: AssemblyWorkSessionDetail, clientDeviceId?: string) {
    const sessionId = session.id;
    const bolt = findCurrentBolt(session);
    if (!bolt.capabilityGroupId) return [];
    const capabilityGroup = await this.loadCapabilityGroup(bolt.capabilityGroupId, db);
    const fingerprint = torqueConditionFingerprint(conditionFromBolt(bolt));
    const profiles = await db.torqueWrenchProfile.findMany({
      where: { modelId: { in: capabilityGroup.models.map((link) => link.modelId) } },
      include: profileEligibilityInclude,
      orderBy: { serialNumberKey: 'asc' }
    });
    const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
    const sessionConfirmations = await this.confirmationRepository.listCurrentSession(
      db,
      {
        sessionId,
        ...(clientDeviceId ? { clientDeviceId } : {}),
        conditionFingerprint: fingerprint
      }
    );
    const leaseRows = await this.confirmationRepository.listLeases(
      db,
      profiles.map((profile) => profile.id)
    );
    const leaseByProfileId = new Map(
      leaseRows.map(({ torqueWrenchProfileId, lease }) => [torqueWrenchProfileId, lease])
    );
    const adoptedConfirmations = clientDeviceId
      ? await this.confirmationRepository.listAdoptedForClient(db, {
          clientDeviceId,
          torqueWrenchProfileIds: profiles.map((profile) => profile.id)
        })
      : [];
    const now = new Date();
    const candidates: Array<{
      confirmation: TorqueWrenchConfirmationEvidence;
      lease: TorqueWrenchLeaseEvidence | null;
      source: 'session' | 'adopted';
    }> = [
      ...sessionConfirmations.map((confirmation) => ({
        confirmation,
        lease: leaseByProfileId.get(confirmation.torqueWrenchProfileId) ?? null,
        source: 'session' as const
      })),
      ...adoptedConfirmations.map(({ confirmation, lease }) => ({
        confirmation,
        lease,
        source: 'adopted' as const
      }))
    ];
    const seenProfiles = new Set<string>();
    return candidates.flatMap(({ confirmation, lease, source }) => {
      const profile = profileById.get(confirmation.torqueWrenchProfileId);
      if (!profile) return [];
      const mode = settingVerificationMode(profile);
      const latestSetting = profile.settingHistories[0] ?? null;
      if (seenProfiles.has(profile.id)) return [];
      if (usesRegisteredTorqueWrenchSetting(mode) && !latestSetting) return [];
      const eligibility = this.eligibilityPolicy.evaluate(
        conditionFromBolt(bolt),
        candidateFromProfile(profile, capabilityGroup)
      );
      if (!eligibility.eligible) return [];
      if (clientDeviceId) {
        const expected = {
          sessionId,
          clientDeviceId,
          torqueWrenchProfileId: profile.id,
          settingHistoryId: nullableSettingHistoryId(mode, latestSetting?.id),
          settingVerificationMode: mode,
          ownerKind: 'ASSEMBLY' as const,
          conditionFingerprint: eligibility.conditionFingerprint
        };
        const useDecision = source === 'session'
          ? this.confirmationPolicy.evaluateLeaseAdoption({
              confirmation,
              lease,
              expected,
              now
            })
          : usesRegisteredTorqueWrenchSetting(mode)
            ? this.confirmationPolicy.evaluateAdoptedReuse(confirmation, lease, expected)
            : this.confirmationPolicy.evaluateLeaseAdoption({ confirmation, lease, expected, now });
        if (!useDecision.allowed) return [];
      } else if (mode === 'BOLT_CONDITION_ONLY') {
        if (!confirmation.clientDeviceId) return [];
        const useDecision = this.confirmationPolicy.evaluateLeaseAdoption({
          confirmation,
          lease: leaseByProfileId.get(profile.id) ?? null,
          expected: {
            sessionId,
            clientDeviceId: confirmation.clientDeviceId,
            torqueWrenchProfileId: profile.id,
            settingHistoryId: null,
            settingVerificationMode: mode,
            ownerKind: 'ASSEMBLY',
            conditionFingerprint: eligibility.conditionFingerprint
          },
          now
        });
        if (!useDecision.allowed) return [];
      } else if (
        confirmation.sessionId !== sessionId ||
        normalizeTorqueWrenchSettingVerificationMode(confirmation.settingVerificationMode) !== mode ||
        confirmation.settingHistoryId !== latestSetting?.id ||
        confirmation.conditionFingerprint !== eligibility.conditionFingerprint
      ) {
        return [];
      }
      seenProfiles.add(profile.id);
      return [{
        id: confirmation.id,
        confirmedAt: confirmation.confirmedAt,
        templateBoltId: bolt.id,
        markerNo: bolt.markerNo,
        torqueWrenchProfileId: profile.id,
        settingHistoryId: nullableSettingHistoryId(mode, confirmation.settingHistoryId),
        settingVerificationMode: mode,
        serialNumber: profile.serialNumber,
        manufacturer: profile.model.manufacturer,
        modelNumber: profile.model.modelNumber,
        setting: usesRegisteredTorqueWrenchSetting(mode) && latestSetting
          ? {
              lowerLimit: latestSetting.lowerLimit,
              nominalTorque: latestSetting.nominalTorque,
              upperLimit: latestSetting.upperLimit,
              unit: latestSetting.unit
            }
          : null,
        currentSetting: usesRegisteredTorqueWrenchSetting(mode) ? latestSetting : null,
        target: boltTarget(bolt)
      }];
    });
  }

  private async ignored(
    tx: Prisma.TransactionClient,
    session: AssemblyWorkSessionDetail,
    bolt: AssemblyTemplateBolt,
    input: AgentTorqueRecordInput,
    reason: TorqueWrenchRejectionReason,
    profile?: EligibilityProfile | null,
    valueNm?: Prisma.Decimal | null
  ): Promise<TraceabilityOutcome> {
    const record = await tx.assemblyTorqueRecord.create({
      data: {
        sessionId: session.id,
        templateBoltId: bolt.id,
        attempt: nextAttempt(session, bolt.id),
        inputSource: 'AGENT',
        rawPayload: input.rawPayload as Prisma.InputJsonValue,
        value: Number.isFinite(input.value) ? new Prisma.Decimal(input.value) : null,
        inputUnit: input.unit,
        valueNm: valueNm ?? null,
        judgement: 'IGNORED',
        accepted: false,
        ignoredReason: reason,
        torqueWrenchProfileId: profile?.id ?? null,
        settingVerificationMode: profile ? settingVerificationMode(profile) : null,
        serialNumberSnapshot: input.serialNumber.slice(0, 120),
        manufacturerSnapshot: profile?.model.manufacturer ?? null,
        modelNumberSnapshot: profile?.model.modelNumber ?? null,
        sourceClientDeviceId: input.clientDeviceId,
        sourceEventKey: input.sourceEventKey,
        expectedTemplateBoltId: input.expectedTemplateBoltId,
        deviceRecordedAt: input.deviceRecordedAt ?? null,
        deviceMemoryCounter: input.deviceMemoryCounter?.slice(0, 120) ?? null,
        deviceJudgement: input.deviceJudgement?.slice(0, 80) ?? null,
        connectionLeaseId: input.connectionLeaseId ?? null,
        connectionLeaseGeneration: input.connectionLeaseGeneration ?? null
      }
    });
    await tx.assemblyTorqueAgentEvent.create({
      data: {
        sourceClientDeviceId: input.clientDeviceId,
        sourceEventKey: input.sourceEventKey,
        torqueRecordId: record.id
      }
    });
    return {
      kind: 'rejected',
      torqueRecordId: record.id,
      movedToBoltId: bolt.id,
      areaCompleted: false,
      allBoltsCompleted: isAllCompleteAfter(session),
      requiresAreaRestart: false,
      rejectionReason: reason
    };
  }

  async recordAgent(input: AgentTorqueRecordInput): Promise<{ session: AssemblyWorkSessionDetail; outcome: TraceabilityOutcome }> {
    const existingEvent = await prisma.assemblyTorqueAgentEvent.findUnique({
      where: {
        sourceClientDeviceId_sourceEventKey: {
          sourceClientDeviceId: input.clientDeviceId,
          sourceEventKey: input.sourceEventKey
        }
      },
      include: { torqueRecord: true }
    });
    if (existingEvent) return this.resultForExisting(input.sessionId, existingEvent.torqueRecord);

    const profileIdentity = await prisma.torqueWrenchProfile.findUnique({
      where: { serialNumberKey: normalizeTorqueWrenchKey(input.serialNumber) },
      select: { id: true }
    });

    try {
      const outcome = await runAssemblyTransaction(async (tx) => {
        if (profileIdentity) await lockTorqueWrenchProfile(tx, profileIdentity.id);
        const session = await lockAssemblyWorkSession(tx, input.sessionId);
        assertClientDeviceOperationScope(
          input.actorDevice === undefined ? { id: input.clientDeviceId, canProxyOtherDevices: false } : input.actorDevice,
          session.clientDeviceId
        );
        if (session.status !== 'IN_PROGRESS') throw new ApiError(409, 'この作業は入力できない状態です');
        if (session.workUnit?.invalidatedAt) {
          throw new ApiError(409, '削除済みの作業用IDは入力できません', undefined, 'ASSEMBLY_WORK_UNIT_INVALIDATED');
        }
        const hasConnectionLeaseToken =
          typeof input.connectionLeaseId === 'string' &&
          input.connectionLeaseId.length > 0 &&
          Number.isInteger(input.connectionLeaseGeneration) &&
          Number(input.connectionLeaseGeneration) > 0;
        const bolt = findCurrentBolt(session);
        if (bolt.id !== input.expectedTemplateBoltId) {
          return this.ignored(tx, session, bolt, input, 'STALE_TEMPLATE_BOLT');
        }
        const profile = profileIdentity
          ? await tx.torqueWrenchProfile.findUnique({
              where: { id: profileIdentity.id },
              include: profileEligibilityInclude
            })
          : null;
        if (!profile) return this.ignored(tx, session, bolt, input, 'UNKNOWN_SERIAL_NUMBER');
        if (profile.serialNumberKey !== normalizeTorqueWrenchKey(input.serialNumber)) {
          return this.ignored(tx, session, bolt, input, 'UNKNOWN_SERIAL_NUMBER');
        }
        const connectionLeaseRejection = await evaluateAgentConnectionLease(tx, profile, {
          leaseId: input.connectionLeaseId,
          generation: input.connectionLeaseGeneration,
          confirmationId: input.confirmationId,
          clientDeviceId: input.clientDeviceId,
          sessionId: input.sessionId
        }, this.confirmationPolicy, this.confirmationRepository);
        if (connectionLeaseRejection) {
          return this.ignored(tx, session, bolt, input, connectionLeaseRejection, profile);
        }
        let valueNm: Prisma.Decimal;
        try {
          valueNm = TorqueUnitConverter.toNewtonMetres(input.value, input.unit);
        } catch (error) {
          if (error instanceof UnsupportedTorqueUnitError) {
            return this.ignored(tx, session, bolt, input, 'UNSUPPORTED_TORQUE_UNIT', profile);
          }
          throw error;
        }
        const confirmation = await tx.assemblyTorqueWrenchConfirmation.findUnique({ where: { id: input.confirmationId } });
        if (
          !confirmation ||
          confirmation.clientDeviceId !== input.clientDeviceId ||
          (!hasConnectionLeaseToken && confirmation.sessionId !== session.id)
        ) {
          return this.ignored(tx, session, bolt, input, 'CONFIRMATION_REQUIRED', profile, valueNm);
        }
        if (confirmation.torqueWrenchProfileId !== profile.id) {
          return this.ignored(tx, session, bolt, input, 'WRONG_PHYSICAL_WRENCH', profile, valueNm);
        }
        const mode = settingVerificationMode(profile);
        const latestSetting = profile.settingHistories[0] ?? null;
        const fingerprint = torqueConditionFingerprint(conditionFromBolt(bolt));
        if (
          confirmation.conditionFingerprint !== fingerprint ||
          normalizeTorqueWrenchSettingVerificationMode(confirmation.settingVerificationMode) !== mode ||
          (usesRegisteredTorqueWrenchSetting(mode) &&
            (!latestSetting || confirmation.settingHistoryId !== latestSetting.id))
        ) {
          return this.ignored(tx, session, bolt, input, 'CONFIRMATION_STALE', profile, valueNm);
        }
        if (!bolt.capabilityGroupId) return this.ignored(tx, session, bolt, input, 'WRONG_CAPABILITY_GROUP', profile, valueNm);
        const capabilityGroup = await tx.torqueWrenchCapabilityGroup.findUnique({
          where: { id: bolt.capabilityGroupId },
          include: capabilityGroupEligibilityInclude
        });
        if (!capabilityGroup) return this.ignored(tx, session, bolt, input, 'WRONG_CAPABILITY_GROUP', profile, valueNm);
        const decision = this.eligibilityPolicy.evaluate(
          conditionFromBolt(bolt),
          candidateFromProfile(profile, capabilityGroup)
        );
        if (!decision.eligible) return this.ignored(tx, session, bolt, input, decision.reason, profile, valueNm);

        const lowerNm = TorqueUnitConverter.toNewtonMetres(bolt.lowerLimit, bolt.unit);
        const upperNm = TorqueUnitConverter.toNewtonMetres(bolt.upperLimit, bolt.unit);
        const accepted = isTorqueWithinLimits(valueNm, lowerNm, upperNm);
        const settingHistoryId = nullableSettingHistoryId(mode, latestSetting?.id);
        const snapshot = torqueWrenchSettingEvidenceSnapshot(mode, latestSetting);
        const deviceMemoryCounter = input.deviceMemoryCounter?.trim().slice(0, 120) || null;
        const memoryReplay = deviceMemoryCounter
          ? await tx.assemblyTorqueRecord.findFirst({
              where: {
                torqueWrenchProfileId: profile.id,
                deviceMemoryCounter
              },
              select: { id: true }
            })
          : null;
        const record = await tx.assemblyTorqueRecord.create({
          data: {
            sessionId: session.id,
            templateBoltId: bolt.id,
            attempt: nextAttempt(session, bolt.id),
            inputSource: 'AGENT',
            rawPayload: input.rawPayload as Prisma.InputJsonValue,
            value: new Prisma.Decimal(input.value),
            inputUnit: input.unit,
            valueNm,
            judgement: accepted ? 'OK' : 'NG',
            accepted,
            ignoredReason: memoryReplay ? 'DEVICE_MEMORY_REPLAY' : null,
            torqueWrenchProfileId: profile.id,
            confirmationId: confirmation.id,
            settingHistoryId,
            settingVerificationMode: mode,
            serialNumberSnapshot: profile.serialNumber,
            manufacturerSnapshot: profile.model.manufacturer,
            modelNumberSnapshot: profile.model.modelNumber,
            settingLowerLimitSnapshot: snapshot.lowerLimit,
            settingNominalTorqueSnapshot: snapshot.nominalTorque,
            settingUpperLimitSnapshot: snapshot.upperLimit,
            settingUnitSnapshot: snapshot.unit,
            sourceClientDeviceId: input.clientDeviceId,
            sourceEventKey: input.sourceEventKey,
            expectedTemplateBoltId: input.expectedTemplateBoltId,
            deviceRecordedAt: input.deviceRecordedAt ?? null,
            deviceMemoryCounter,
            deviceJudgement: input.deviceJudgement?.slice(0, 80) ?? null,
            connectionLeaseId: input.connectionLeaseId ?? null,
            connectionLeaseGeneration: input.connectionLeaseGeneration ?? null
          }
        });
        await tx.assemblyTorqueAgentEvent.create({
          data: {
            sourceClientDeviceId: input.clientDeviceId,
            sourceEventKey: input.sourceEventKey,
            torqueRecordId: record.id
          }
        });
        if (!accepted) {
          // 手入力と同じく、同じ箇所で上限超えの NG が3回でエリアやり直し。取り込み直しの行は数えず、やり直しも返さない。
          const requiresAreaRestart =
            !memoryReplay &&
            countUpperLimitNgAttempts(session.torqueRecords, bolt.id, bolt, { value: input.value, inputUnit: input.unit }) >=
              UPPER_LIMIT_NG_AREA_RESTART_THRESHOLD;
          return {
            kind: 'recorded_ng',
            torqueRecordId: record.id,
            movedToBoltId: bolt.id,
            areaCompleted: false,
            allBoltsCompleted: false,
            requiresAreaRestart
          } satisfies TraceabilityOutcome;
        }
        const next = nextBoltInArea(session, bolt.id);
        await tx.assemblyWorkSession.update({
          where: { id: session.id },
          data: { currentAreaId: next.areaId, currentBoltId: next.nextBoltId }
        });
        return {
          kind: 'accepted_ok',
          torqueRecordId: record.id,
          movedToBoltId: next.nextBoltId,
          areaCompleted: next.nextBoltId === null,
          allBoltsCompleted: isAllCompleteAfter(session, bolt.id),
          requiresAreaRestart: false
        } satisfies TraceabilityOutcome;
      });
      const session = await prisma.assemblyWorkSession.findUnique({
        where: { id: input.sessionId },
        include: assemblyWorkSessionDetailInclude
      });
      if (!session) throw new ApiError(404, '作業セッションが見つかりません');
      return { session, outcome };
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        const racedEvent = await prisma.assemblyTorqueAgentEvent.findUnique({
          where: {
            sourceClientDeviceId_sourceEventKey: {
              sourceClientDeviceId: input.clientDeviceId,
              sourceEventKey: input.sourceEventKey
            }
          },
          include: { torqueRecord: true }
        });
        if (racedEvent) return this.resultForExisting(input.sessionId, racedEvent.torqueRecord);
      }
      throw error;
    }
  }

  async recordOverride(input: {
    sessionId: string;
    confirmationId: string;
    value: number;
    unit: string;
    reason: string;
    actorUserId: string;
    actorUsername: string;
  }): Promise<{ session: AssemblyWorkSessionDetail; outcome: TraceabilityOutcome }> {
    const reason = input.reason.trim();
    if (!reason) throw new ApiError(400, '管理者例外入力の理由が必要です');
    const outcome = await runAssemblyTransaction(async (tx) => {
      // Resolve the confirmation's profile before taking either row lock, then
      // use the same profile→session order as connection acquisition. This
      // keeps the BOLT freshness read atomic without introducing a
      // session→profile deadlock against the lease coordinator.
      const confirmationIdentity = await tx.assemblyTorqueWrenchConfirmation.findUnique({
        where: { id: input.confirmationId },
        select: { torqueWrenchProfileId: true }
      });
      if (confirmationIdentity) {
        await lockTorqueWrenchProfile(tx, confirmationIdentity.torqueWrenchProfileId);
      }
      const session = await lockAssemblyWorkSession(tx, input.sessionId);
      if (session.workUnit?.invalidatedAt) {
        throw new ApiError(
          409,
          '削除済みの作業用IDは変更できません',
          undefined,
          'ASSEMBLY_WORK_UNIT_INVALIDATED'
        );
      }
      if (session.status !== 'IN_PROGRESS') throw new ApiError(409, 'この作業は入力できない状態です');
      const bolt = findCurrentBolt(session);
      const confirmation = await tx.assemblyTorqueWrenchConfirmation.findUnique({
        where: { id: input.confirmationId },
        include: {
          torqueWrenchProfile: { include: profileEligibilityInclude },
          settingHistory: true
        }
      });
      if (!confirmation || confirmation.sessionId !== session.id) {
        throw new ApiError(409, '現在の丸数字に有効なレンチ確認がありません', undefined, 'CONFIRMATION_REQUIRED');
      }
      const profile = confirmation.torqueWrenchProfile;
      const mode = settingVerificationMode(profile);
      const latestSetting = profile.settingHistories[0] ?? null;
      if (
        normalizeTorqueWrenchSettingVerificationMode(confirmation.settingVerificationMode) !== mode ||
        (usesRegisteredTorqueWrenchSetting(mode) &&
          (!latestSetting || confirmation.settingHistoryId !== latestSetting.id)) ||
        confirmation.conditionFingerprint !== torqueConditionFingerprint(conditionFromBolt(bolt))
      ) {
        throw new ApiError(409, 'レンチ確認後に条件または設定が変更されています', undefined, 'CONFIRMATION_STALE');
      }
      if (mode === 'BOLT_CONDITION_ONLY') {
        if (!confirmation.clientDeviceId) {
          throw new ApiError(409, '現物確認の端末情報がありません', undefined, 'CONFIRMATION_STALE');
        }
        const lease = await this.confirmationRepository.findLease(tx, profile.id);
        const decision = this.confirmationPolicy.evaluateLeaseAdoption({
          confirmation: {
            id: confirmation.id,
            sessionId: confirmation.sessionId,
            torqueWrenchProfileId: confirmation.torqueWrenchProfileId,
            settingHistoryId: confirmation.settingHistoryId,
            settingVerificationMode: confirmation.settingVerificationMode,
            observedLeaseGeneration: confirmation.observedLeaseGeneration,
            observedAdoptedConfirmationId: confirmation.observedAdoptedConfirmationId,
            conditionFingerprint: confirmation.conditionFingerprint,
            clientDeviceId: confirmation.clientDeviceId,
            confirmedAt: confirmation.confirmedAt
          },
          lease,
          expected: {
            sessionId: session.id,
            clientDeviceId: confirmation.clientDeviceId,
            torqueWrenchProfileId: profile.id,
            settingHistoryId: null,
            settingVerificationMode: mode,
            ownerKind: 'ASSEMBLY',
            conditionFingerprint: torqueConditionFingerprint(conditionFromBolt(bolt))
          },
          now: new Date()
        });
        if (!decision.allowed) {
          throw new ApiError(409, '現物確認の有効期限または接続所有権が変わりました', undefined, 'CONFIRMATION_STALE');
        }
      }
      if (!bolt.capabilityGroupId) {
        throw new ApiError(409, '適合グループがありません', undefined, 'WRONG_CAPABILITY_GROUP');
      }
      const capabilityGroup = await tx.torqueWrenchCapabilityGroup.findUnique({
        where: { id: bolt.capabilityGroupId },
        include: capabilityGroupEligibilityInclude
      });
      if (!capabilityGroup) {
        throw new ApiError(409, '適合グループが見つかりません', undefined, 'WRONG_CAPABILITY_GROUP');
      }
      const decision = this.eligibilityPolicy.evaluate(
        conditionFromBolt(bolt),
        candidateFromProfile(profile, capabilityGroup)
      );
      if (!decision.eligible) {
        throw new ApiError(409, '安全条件を満たさないため例外入力できません', { reason: decision.reason }, decision.reason);
      }
      const valueNm = TorqueUnitConverter.toNewtonMetres(input.value, input.unit);
      const lowerNm = TorqueUnitConverter.toNewtonMetres(bolt.lowerLimit, bolt.unit);
      const upperNm = TorqueUnitConverter.toNewtonMetres(bolt.upperLimit, bolt.unit);
      const accepted = isTorqueWithinLimits(valueNm, lowerNm, upperNm);
      const settingHistoryId = nullableSettingHistoryId(mode, latestSetting?.id);
      const settingSnapshot = torqueWrenchSettingEvidenceSnapshot(mode, latestSetting);
      const record = await tx.assemblyTorqueRecord.create({
        data: {
          sessionId: session.id,
          templateBoltId: bolt.id,
          attempt: nextAttempt(session, bolt.id),
          inputSource: 'MANUAL',
          rawPayload: { source: 'admin_override', value: input.value, unit: input.unit, reason },
          value: new Prisma.Decimal(input.value),
          inputUnit: input.unit,
          valueNm,
          judgement: accepted ? 'OK' : 'NG',
          accepted,
          torqueWrenchProfileId: profile.id,
          confirmationId: confirmation.id,
          settingHistoryId,
          settingVerificationMode: mode,
          serialNumberSnapshot: profile.serialNumber,
          manufacturerSnapshot: profile.model.manufacturer,
          modelNumberSnapshot: profile.model.modelNumber,
          settingLowerLimitSnapshot: settingSnapshot.lowerLimit,
          settingNominalTorqueSnapshot: settingSnapshot.nominalTorque,
          settingUpperLimitSnapshot: settingSnapshot.upperLimit,
          settingUnitSnapshot: settingSnapshot.unit,
          overrideActorUserId: input.actorUserId,
          overrideActorUsername: input.actorUsername,
          overrideReason: reason.slice(0, 500)
        }
      });
      if (!accepted) {
        return {
          kind: 'recorded_ng',
          torqueRecordId: record.id,
          movedToBoltId: bolt.id,
          areaCompleted: false,
          allBoltsCompleted: false,
          requiresAreaRestart: false
        } satisfies TraceabilityOutcome;
      }
      const next = nextBoltInArea(session, bolt.id);
      await tx.assemblyWorkSession.update({
        where: { id: session.id },
        data: { currentAreaId: next.areaId, currentBoltId: next.nextBoltId }
      });
      return {
        kind: 'accepted_ok',
        torqueRecordId: record.id,
        movedToBoltId: next.nextBoltId,
        areaCompleted: next.nextBoltId === null,
        allBoltsCompleted: isAllCompleteAfter(session, bolt.id),
        requiresAreaRestart: false
      } satisfies TraceabilityOutcome;
    });
    const session = await prisma.assemblyWorkSession.findUnique({
      where: { id: input.sessionId },
      include: assemblyWorkSessionDetailInclude
    });
    if (!session) throw new ApiError(404, '作業セッションが見つかりません');
    return { session, outcome };
  }

  private async resultForExisting(
    sessionId: string,
    record: { id: string; sessionId: string; templateBoltId: string; accepted: boolean; judgement: string }
      & { ignoredReason: string | null; recordedAt: Date }
  ): Promise<{ session: AssemblyWorkSessionDetail; outcome: TraceabilityOutcome }> {
    if (record.sessionId !== sessionId) {
      throw new ApiError(409, '同じ端末イベントIDが別の作業セッションで既に使用されています', undefined, 'EVENT_SESSION_MISMATCH');
    }
    const session = await prisma.assemblyWorkSession.findUnique({ where: { id: sessionId }, include: assemblyWorkSessionDetailInclude });
    if (!session) throw new ApiError(404, '作業セッションが見つかりません');
    const rejected = record.judgement === 'IGNORED';
    // 再送でも、最初の応答と同じくやり直しが要るかを返す(最初の応答が届かなかったときのため)。その記録までの行で数える。
    const bolt = session.template.areas.flatMap((area) => area.bolts).find((candidate) => candidate.id === record.templateBoltId);
    const stored = session.torqueRecords.find((candidate) => candidate.id === record.id);
    // 取り下げ(IGNORED)・受け付け済み・取り込み直し・管理者の例外入力は、recordRequiresAreaRestart が false を返す。
    const requiresAreaRestart = bolt !== undefined && stored !== undefined && recordRequiresAreaRestart(session.torqueRecords, stored, bolt);
    return {
      session,
      outcome: {
        kind: rejected ? 'rejected' : record.accepted ? 'accepted_ok' : 'recorded_ng',
        torqueRecordId: record.id,
        movedToBoltId: session.currentBoltId,
        areaCompleted: session.currentBoltId === null,
        allBoltsCompleted: isAllCompleteAfter(session),
        requiresAreaRestart,
        ...(rejected && record.ignoredReason
          ? { rejectionReason: record.ignoredReason as TorqueWrenchRejectionReason }
          : {})
      }
    };
  }
}
