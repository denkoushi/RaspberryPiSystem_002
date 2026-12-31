import type { Prisma, SelfInspectionMeasurementActorMode } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { assertSelfInspectionSessionActive } from '../self-inspection-invalidation-errors.js';
import { assertActiveEmployee } from '../active-employee.js';
import type { SelfInspectionRegistrationRequirementPolicy } from '../self-inspection-registration-policy.service.js';

export type MeasurementActorAuthenticationInput = (
  | { employeeTagUid: string; measurementMode: 'operator' | 'inspector' }
  | { employeeId: string; measurementMode: 'operator' | 'inspector' }
) & { clientDeviceId?: string | null };

export type MeasurementActorAuthenticationContext = {
  id: string;
  employeeId: string;
  employeeCodeSnapshot: string;
  employeeNameSnapshot: string;
  employeeNfcTagUidSnapshot: string | null;
  mode: SelfInspectionMeasurementActorMode;
};

function toActorMode(mode: MeasurementActorAuthenticationInput['measurementMode']): SelfInspectionMeasurementActorMode {
  return mode === 'inspector' ? 'INSPECTOR' : 'OPERATOR';
}

function serializeActorMode(mode: SelfInspectionMeasurementActorMode): 'operator' | 'inspector' {
  return mode === 'INSPECTOR' ? 'inspector' : 'operator';
}

async function isNameAuthDevice(db: Prisma.TransactionClient, clientDeviceId: string) {
  const device = await db.clientDevice.findUnique({
    where: { id: clientDeviceId },
    select: { selfInspectionNameAuthEnabled: true }
  });
  return device?.selfInspectionNameAuthEnabled === true;
}

export async function requireNameAuthDevice(db: Prisma.TransactionClient, clientDeviceId?: string | null) {
  if (!clientDeviceId) throw new ApiError(401, '端末の識別が必要です');
  if (!(await isNameAuthDevice(db, clientDeviceId))) {
    throw new ApiError(403, 'この端末では自主検査の名前確認は許可されていません');
  }
}

/**
 * 名前確認を許可した端末(aiwa タブレット)には測定器の NFC タグが無いので、
 * その端末の入力だけは「計測機器の使用前点検」を求めない。キオスクの扱いは変えない。
 */
export async function registrationPolicyForDevice(
  db: Prisma.TransactionClient,
  policy: SelfInspectionRegistrationRequirementPolicy,
  clientDeviceId?: string | null
): Promise<SelfInspectionRegistrationRequirementPolicy> {
  if (!policy.requireMeasuringInstrumentTag || !clientDeviceId) return policy;
  return (await isNameAuthDevice(db, clientDeviceId)) ? { ...policy, requireMeasuringInstrumentTag: false } : policy;
}

/** 測定の確定履歴の読み方。registrationPolicyForLastMeasurement は新しい順を前提にする。 */
export const measurementConfirmationQuery = {
  where: { operationKind: 'ENTRY_CONFIRMED', entryIndex: { not: null } },
  orderBy: { occurredAt: 'desc' },
  select: {
    mode: true,
    entryIndex: true,
    occurredAt: true,
    authentication: { select: { employeeId: true, employeeNfcTagUidSnapshot: true } }
  }
} as const;

type MeasurementConfirmation = Prisma.SelfInspectionMeasurementOperationGetPayload<{ select: typeof measurementConfirmationQuery.select }>;

/** 確定履歴を役割と件ごとに分ける。並びは受け取った順のまま。 */
export function groupMeasurementConfirmations(confirmations: MeasurementConfirmation[]) {
  const groups = new Map<string, MeasurementConfirmation[]>();
  for (const confirmation of confirmations) {
    const key = `${confirmation.mode}:${confirmation.entryIndex}`;
    const history = groups.get(key);
    if (history) history.push(confirmation);
    else groups.set(key, [confirmation]);
  }
  return (mode: SelfInspectionMeasurementActorMode, entryIndex: number) => groups.get(`${mode}:${entryIndex}`) ?? [];
}

/**
 * 最後に測定を確定した人が名前確認なら「計測機器の使用前点検」を求めない。同じ件・役割の確定履歴を新しい順に受け取る。
 * 作業者は最後に確定した人で決める(件に残る測定者は最初の人のままなので照合しない)。
 */
export function registrationPolicyForLastMeasurement(
  policy: SelfInspectionRegistrationRequirementPolicy,
  mode: SelfInspectionMeasurementActorMode,
  history: MeasurementConfirmation[],
  employeeId: string | null,
  judged = false
) {
  if (!policy.requireMeasuringInstrumentTag) return policy;
  // 最終判定は一度だけで、判定後は再測定できない。判定分を除いて測定者と照合する。
  const index = judged ? 1 : 0;
  const measurement = history[index];
  if (!employeeId || !measurement || measurement.authentication.employeeNfcTagUidSnapshot !== null) return policy;
  if (mode === 'INSPECTOR' && measurement.authentication.employeeId !== employeeId) return policy;
  // 確定の順序が分からないときは免除しない。
  if (history[index + 1]?.occurredAt.getTime() === measurement.occurredAt.getTime() ||
      (judged && history[0]?.occurredAt.getTime() === measurement.occurredAt.getTime())) return policy;
  return { requireMeasuringInstrumentTag: false };
}

/** 確認時点の社員・端末・モードを不変に記録する。 */
export async function createMeasurementActorAuthentication(
  db: Prisma.TransactionClient,
  sessionId: string,
  input: MeasurementActorAuthenticationInput
) {
  const byName = 'employeeId' in input;
  const uid = byName ? null : input.employeeTagUid.trim();
  if (!byName && !uid) {
    throw new ApiError(400, '測定者のNFCタグが必要です');
  }
  const session = await db.selfInspectionSession.findUnique({
    where: { id: sessionId },
    select: { id: true, completedAt: true, invalidatedAt: true, supersededAt: true }
  });
  if (!session) throw new ApiError(404, '自主検査セッションが見つかりません');
  assertSelfInspectionSessionActive(session);
  if (session.completedAt) throw new ApiError(409, '完了済みの自主検査は認証できません');

  const employee = await db.employee.findFirst({
    where: byName ? { id: input.employeeId } : { nfcTagUid: uid },
    select: { id: true, employeeCode: true, displayName: true, nfcTagUid: true, status: true }
  });
  if (!employee || (!byName && !employee.nfcTagUid)) {
    if (byName) throw new ApiError(404, '従業員が登録されていません');
    throw new ApiError(404, '従業員のNFCタグが登録されていません');
  }
  assertActiveEmployee(employee, '有効な社員のみ自主検査を入力できます');

  if (!input.clientDeviceId) {
    throw new ApiError(401, 'キオスク端末の識別が必要です');
  }
  const clientDevice = await db.clientDevice.findUnique({
    where: { id: input.clientDeviceId },
    select: { id: true, name: true }
  });
  if (!clientDevice) {
    throw new ApiError(401, 'キオスク端末を確認できません');
  }

  const authentication = await db.selfInspectionMeasurementActorAuthentication.create({
    data: {
      sessionId,
      mode: toActorMode(input.measurementMode),
      employeeId: employee.id,
      employeeCodeSnapshot: employee.employeeCode,
      employeeNameSnapshot: employee.displayName,
      employeeNfcTagUidSnapshot: byName ? null : employee.nfcTagUid,
      clientDeviceId: clientDevice.id,
      clientDeviceNameSnapshot: clientDevice.name
    }
  });
  return {
    id: authentication.id,
    measurementMode: serializeActorMode(authentication.mode),
    employee: {
      id: employee.id,
      employeeCode: employee.employeeCode,
      displayName: employee.displayName
    },
    authenticatedAt: authentication.authenticatedAt.toISOString()
  };
}

/** 変更系APIの境界。別セッション・別モード・別端末の認証IDをfail-closedで拒否する。 */
export async function requireMeasurementActorAuthentication(
  db: Prisma.TransactionClient,
  input: {
    sessionId: string;
    authenticationId: string | null | undefined;
    mode: SelfInspectionMeasurementActorMode;
    clientDeviceId?: string | null;
  }
): Promise<MeasurementActorAuthenticationContext> {
  const session = await db.selfInspectionSession.findUnique({
    where: { id: input.sessionId },
    select: { id: true, invalidatedAt: true, supersededAt: true }
  });
  if (!session) {
    throw new ApiError(404, '自主検査セッションが見つかりません');
  }
  assertSelfInspectionSessionActive(session);

  const authenticationId = input.authenticationId?.trim();
  if (!authenticationId) {
    throw new ApiError(401, 'この画面で測定者NFCタグをスキャンしてください');
  }
  const authentication = await db.selfInspectionMeasurementActorAuthentication.findUnique({
    where: { id: authenticationId },
    include: { employee: { select: { status: true } } }
  });
  if (!authentication || authentication.sessionId !== input.sessionId || authentication.mode !== input.mode) {
    throw new ApiError(403, 'この自主検査画面のNFC認証が必要です');
  }
  if ((authentication.clientDeviceId ?? null) !== (input.clientDeviceId ?? null)) {
    throw new ApiError(403, '別のキオスク端末で認証されたNFCタグは使用できません');
  }
  if (authentication.employeeNfcTagUidSnapshot === null) {
    await requireNameAuthDevice(db, input.clientDeviceId);
  }
  if (!authentication.employeeId) {
    throw new ApiError(403, '有効な社員のNFC認証が必要です');
  }
  assertActiveEmployee(authentication.employee, '有効な社員のNFC認証が必要です');
  return {
    id: authentication.id,
    employeeId: authentication.employeeId,
    employeeCodeSnapshot: authentication.employeeCodeSnapshot,
    employeeNameSnapshot: authentication.employeeNameSnapshot,
    employeeNfcTagUidSnapshot: authentication.employeeNfcTagUidSnapshot,
    mode: authentication.mode
  };
}

export async function appendMeasurementOperation(
  db: Prisma.TransactionClient,
  input: {
    sessionId: string;
    authenticationId: string;
    mode: SelfInspectionMeasurementActorMode;
    entryIndex: number | null;
    operationKind: 'DRAFT_AUTOSAVED' | 'ENTRY_CONFIRMED' | 'INSTRUMENT_PRE_USE';
  }
): Promise<void> {
  await db.selfInspectionMeasurementOperation.create({ data: input });
}
