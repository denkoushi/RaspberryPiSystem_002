import type { Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import { assertActiveEmployee } from '../active-employee.js';
import { assertMeasuringInstrumentAvailableForSelfInspection } from '../self-inspection-measuring-instrument-eligibility.js';
import { assertSelfInspectionEntryRegistrationTagUids } from '../self-inspection-registration-tag-validation.js';
import { normalizeText } from './shared.js';

import { hasSelfInspectionEntryMeasuringInstrument } from '../self-inspection-registration-policy.service.js';
import type { SelfInspectionRegistrationRequirementPolicy } from '../self-inspection-registration-policy.service.js';

function assertMeasuringInstrumentInspected(
  registrationPolicy: SelfInspectionRegistrationRequirementPolicy,
  existingEntry: Parameters<typeof hasSelfInspectionEntryMeasuringInstrument>[0] | null | undefined
): void {
  if (
    registrationPolicy.requireMeasuringInstrumentTag &&
    !(existingEntry && hasSelfInspectionEntryMeasuringInstrument(existingEntry))
  ) {
    throw new ApiError(400, '計測機器の使用前点検が必要です');
  }
}

export async function resolveEntryActor(employeeTagUid?: string | null): Promise<{
  createdByEmployeeId: string | null;
  createdByEmployeeNameSnapshot: string | null;
}> {
  const tag = (employeeTagUid ?? '').trim();
  if (!tag) {
    return { createdByEmployeeId: null, createdByEmployeeNameSnapshot: null };
  }
  const employee = await prisma.employee.findFirst({
    where: { nfcTagUid: tag }
  });
  if (!employee) {
    throw new ApiError(404, '従業員が登録されていません');
  }
  return {
    createdByEmployeeId: employee.id,
    createdByEmployeeNameSnapshot: employee.displayName
  };
}

export async function resolveEntryActorRequired(employeeTagUid?: string | null): Promise<{
  createdByEmployeeId: string;
  createdByEmployeeNameSnapshot: string;
}> {
  const tag = (employeeTagUid ?? '').trim();
  if (!tag) {
    throw new ApiError(400, '測定者のNFCタグが必要です');
  }
  const resolved = await resolveEntryActor(tag);
  return {
    createdByEmployeeId: resolved.createdByEmployeeId!,
    createdByEmployeeNameSnapshot: resolved.createdByEmployeeNameSnapshot!
  };
}

export async function resolveMeasuringInstrumentByTag(measuringInstrumentTagUid?: string | null): Promise<{
  measuringInstrumentId: string;
  measuringInstrumentManagementNumberSnapshot: string;
  measuringInstrumentNameSnapshot: string;
  measuringInstrumentTagUidSnapshot: string;
}> {
  const tag = (measuringInstrumentTagUid ?? '').trim();
  if (!tag) {
    throw new ApiError(400, '計測機器のNFCタグが必要です');
  }
  const instrumentTag = await prisma.measuringInstrumentTag.findUnique({
    where: { rfidTagUid: tag },
    include: { measuringInstrument: true }
  });
  if (!instrumentTag?.measuringInstrument) {
    throw new ApiError(404, '計測機器が登録されていません');
  }
  assertMeasuringInstrumentAvailableForSelfInspection(instrumentTag.measuringInstrument);
  return {
    measuringInstrumentId: instrumentTag.measuringInstrument.id,
    measuringInstrumentManagementNumberSnapshot: instrumentTag.measuringInstrument.managementNumber,
    measuringInstrumentNameSnapshot: instrumentTag.measuringInstrument.name,
    measuringInstrumentTagUidSnapshot: tag
  };
}

export function entryRegistrationFromRow(entry: {
  createdByEmployeeId: string | null;
  createdByEmployeeNameSnapshot: string | null;
  measuringInstrumentId: string | null;
  measuringInstrumentManagementNumberSnapshot: string | null;
  measuringInstrumentNameSnapshot: string | null;
  measuringInstrumentTagUidSnapshot: string | null;
  instrumentUsages: readonly unknown[];
}) {
  return {
    instrumentUsages: entry.instrumentUsages,
    createdByEmployeeId: entry.createdByEmployeeId,
    createdByEmployeeNameSnapshot: entry.createdByEmployeeNameSnapshot,
    measuringInstrumentId: entry.measuringInstrumentId,
    measuringInstrumentManagementNumberSnapshot: entry.measuringInstrumentManagementNumberSnapshot,
    measuringInstrumentNameSnapshot: entry.measuringInstrumentNameSnapshot,
    measuringInstrumentTagUidSnapshot: entry.measuringInstrumentTagUidSnapshot
  };
}

export async function resolveRegistrationForCreateEntry(
  existingEntry: {
    createdByEmployeeId: string | null;
    createdByEmployeeNameSnapshot: string | null;
    measuringInstrumentId: string | null;
    measuringInstrumentManagementNumberSnapshot: string | null;
    measuringInstrumentNameSnapshot: string | null;
    measuringInstrumentTagUidSnapshot: string | null;
    instrumentUsages: readonly unknown[];
  } | null,
  input: {
    employeeTagUid?: string | null;
    measuringInstrumentTagUid?: string | null;
    createdByEmployeeId?: string | null;
    createdByEmployeeNameSnapshot?: string | null;
  },
  registrationPolicy: SelfInspectionRegistrationRequirementPolicy
) {
  const isNew = !existingEntry;
  let createdByEmployeeId = existingEntry?.createdByEmployeeId ?? null;
  let createdByEmployeeNameSnapshot = existingEntry?.createdByEmployeeNameSnapshot ?? null;
  const measuringInstrumentId = existingEntry?.measuringInstrumentId ?? null;
  const measuringInstrumentManagementNumberSnapshot =
    existingEntry?.measuringInstrumentManagementNumberSnapshot ?? null;
  const measuringInstrumentNameSnapshot = existingEntry?.measuringInstrumentNameSnapshot ?? null;
  const measuringInstrumentTagUidSnapshot = existingEntry?.measuringInstrumentTagUidSnapshot ?? null;

  const pendingEmployeeTag = !createdByEmployeeId ? (input.employeeTagUid ?? '').trim() : '';
  const pendingInstrumentTag = !measuringInstrumentId ? (input.measuringInstrumentTagUid ?? '').trim() : '';
  await assertSelfInspectionEntryRegistrationTagUids({
    employeeTagUid: pendingEmployeeTag || null,
    measuringInstrumentTagUid: pendingInstrumentTag || null
  });

  if (!createdByEmployeeId) {
    if (input.createdByEmployeeId != null || input.createdByEmployeeNameSnapshot != null) {
      createdByEmployeeId = input.createdByEmployeeId ?? null;
      createdByEmployeeNameSnapshot = normalizeText(input.createdByEmployeeNameSnapshot) || null;
    } else if ((input.employeeTagUid ?? '').trim()) {
      const actor = await resolveEntryActorRequired(input.employeeTagUid);
      createdByEmployeeId = actor.createdByEmployeeId;
      createdByEmployeeNameSnapshot = actor.createdByEmployeeNameSnapshot;
    } else if (isNew) {
      throw new ApiError(400, '測定者のNFCタグが必要です');
    }
  }

  assertMeasuringInstrumentInspected(registrationPolicy, existingEntry);

  return {
    createdByEmployeeId,
    createdByEmployeeNameSnapshot,
    measuringInstrumentId,
    measuringInstrumentManagementNumberSnapshot,
    measuringInstrumentNameSnapshot,
    measuringInstrumentTagUidSnapshot
  };
}

export function buildRegistrationBackfillData(
  existingEntry: { createdByEmployeeId: string | null },
  resolved: {
    createdByEmployeeId: string | null;
    createdByEmployeeNameSnapshot: string | null;
  }
) {
  if (existingEntry.createdByEmployeeId || !resolved.createdByEmployeeId) return null;
  return {
    createdByEmployeeId: resolved.createdByEmployeeId,
    createdByEmployeeNameSnapshot: resolved.createdByEmployeeNameSnapshot ?? undefined
  };
}

export async function resolveRegistrationPatchForUpdate(
  existingEntry: {
    createdByEmployeeId: string | null;
    createdByEmployeeNameSnapshot: string | null;
    measuringInstrumentId: string | null;
    measuringInstrumentManagementNumberSnapshot: string | null;
    measuringInstrumentNameSnapshot: string | null;
    measuringInstrumentTagUidSnapshot: string | null;
    instrumentUsages: readonly unknown[];
  },
  input: {
    employeeTagUid?: string | null;
    measuringInstrumentTagUid?: string | null;
    createdByEmployeeId?: string | null;
    createdByEmployeeNameSnapshot?: string | null;
  },
  registrationPolicy: SelfInspectionRegistrationRequirementPolicy
) {
  const patch: {
    createdByEmployeeId?: string;
    createdByEmployeeNameSnapshot?: string;
  } = {};

  const pendingEmployeeTag = !existingEntry.createdByEmployeeId ? (input.employeeTagUid ?? '').trim() : '';
  const pendingInstrumentTag = !existingEntry.measuringInstrumentId
    ? (input.measuringInstrumentTagUid ?? '').trim()
    : '';
  await assertSelfInspectionEntryRegistrationTagUids({
    employeeTagUid: pendingEmployeeTag || null,
    measuringInstrumentTagUid: pendingInstrumentTag || null
  });

  if (!existingEntry.createdByEmployeeId) {
    if (input.createdByEmployeeId) {
      patch.createdByEmployeeId = input.createdByEmployeeId;
      patch.createdByEmployeeNameSnapshot = normalizeText(input.createdByEmployeeNameSnapshot) || undefined;
    } else {
      const actor = await resolveEntryActorRequired(input.employeeTagUid);
      patch.createdByEmployeeId = actor.createdByEmployeeId;
      patch.createdByEmployeeNameSnapshot = actor.createdByEmployeeNameSnapshot;
    }
  }

  assertMeasuringInstrumentInspected(registrationPolicy, existingEntry);

  return patch;
}

export async function resolveInspectorEmployeeRequired(
  db: Prisma.TransactionClient,
  employeeTagUid?: string | null
) {
  const tag = (employeeTagUid ?? '').trim();
  if (!tag) {
    throw new ApiError(400, '検査員の社員NFCタグが必要です');
  }
  const employee = await db.employee.findFirst({
    where: { nfcTagUid: tag },
    select: {
      id: true,
      employeeCode: true,
      displayName: true,
      nfcTagUid: true,
      status: true
    }
  });
  if (!employee?.nfcTagUid) {
    throw new ApiError(404, '検査員の社員NFCタグが登録されていません');
  }
  assertActiveEmployee(employee, '有効な社員のみ検査員として測定できます');
  return employee;
}

export async function resolveInspectorRegistrationForSave(
  existingEntry: {
    inspectorEmployeeId: string | null;
    inspectorEmployeeCodeSnapshot: string | null;
    inspectorEmployeeNameSnapshot: string | null;
    inspectorEmployeeNfcTagUidSnapshot: string | null;
    measuringInstrumentId: string | null;
    measuringInstrumentManagementNumberSnapshot: string | null;
    measuringInstrumentNameSnapshot: string | null;
    measuringInstrumentTagUidSnapshot: string | null;
    instrumentUsages: readonly unknown[];
  } | null,
  actor: {
    employeeId: string;
    employeeCodeSnapshot: string;
    employeeNameSnapshot: string;
    employeeNfcTagUidSnapshot: string | null;
  },
  input: {
    measuringInstrumentTagUid?: string | null;
  },
  registrationPolicy: SelfInspectionRegistrationRequirementPolicy
) {
  let inspectorEmployeeId = existingEntry?.inspectorEmployeeId ?? null;
  let inspectorEmployeeCodeSnapshot = existingEntry?.inspectorEmployeeCodeSnapshot ?? null;
  let inspectorEmployeeNameSnapshot = existingEntry?.inspectorEmployeeNameSnapshot ?? null;
  let inspectorEmployeeNfcTagUidSnapshot = existingEntry?.inspectorEmployeeNfcTagUidSnapshot ?? null;
  const measuringInstrumentId = existingEntry?.measuringInstrumentId ?? null;
  const measuringInstrumentManagementNumberSnapshot =
    existingEntry?.measuringInstrumentManagementNumberSnapshot ?? null;
  const measuringInstrumentNameSnapshot = existingEntry?.measuringInstrumentNameSnapshot ?? null;
  const measuringInstrumentTagUidSnapshot = existingEntry?.measuringInstrumentTagUidSnapshot ?? null;

  const pendingInstrumentTag = !measuringInstrumentId ? (input.measuringInstrumentTagUid ?? '').trim() : '';
  await assertSelfInspectionEntryRegistrationTagUids({
    employeeTagUid: null,
    measuringInstrumentTagUid: pendingInstrumentTag || null
  });

  if (!inspectorEmployeeId) {
    if (!actor.employeeCodeSnapshot || !actor.employeeNameSnapshot) {
      throw new ApiError(403, '有効な検査員の確認が必要です');
    }
    inspectorEmployeeId = actor.employeeId;
    inspectorEmployeeCodeSnapshot = actor.employeeCodeSnapshot;
    inspectorEmployeeNameSnapshot = actor.employeeNameSnapshot;
    inspectorEmployeeNfcTagUidSnapshot = actor.employeeNfcTagUidSnapshot;
  } else if (inspectorEmployeeId !== actor.employeeId) {
    const message = inspectorEmployeeNameSnapshot
      ? `この件の検査員は${inspectorEmployeeNameSnapshot}さんです`
      : 'この件を登録した検査員の社員タグを使用してください';
    throw new ApiError(409, message);
  }

  assertMeasuringInstrumentInspected(registrationPolicy, existingEntry);

  return {
    inspectorEmployeeId,
    inspectorEmployeeCodeSnapshot,
    inspectorEmployeeNameSnapshot,
    inspectorEmployeeNfcTagUidSnapshot,
    measuringInstrumentId,
    measuringInstrumentManagementNumberSnapshot,
    measuringInstrumentNameSnapshot,
    measuringInstrumentTagUidSnapshot
  };
}
