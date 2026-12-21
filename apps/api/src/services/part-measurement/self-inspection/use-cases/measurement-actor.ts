import { ApiError } from '../../../../lib/errors.js';
import { prisma } from '../../../../lib/prisma.js';
import type { MeasuringInstrumentLoanEventService } from '../../../measuring-instruments/measuring-instrument-loan-event.service.js';
import { saveInspectorEntry, saveInspectorJudgements } from '../inspector-entry.js';
import {
  recordInspectorInstrumentPreUseInspection as recordInspectorInstrumentPreUseInspectionOp,
  recordInstrumentPreUseInspection as recordInstrumentPreUseInspectionOp
} from '../instrument-pre-use-inspection.js';
import {
  type MeasurementActorAuthenticationInput,
  createMeasurementActorAuthentication,
  requireNameAuthDevice,
  requireMeasurementActorAuthentication
} from '../measurement-actor-authentication.js';
import { lockSessionRow } from '../mutation-guards.js';
import type { SelfInspectionMeasurementPayloadValue } from '../shared.js';

export async function createInspectorEntry(
  sessionId: string,
  input: {
    entryIndex: number;
    values: SelfInspectionMeasurementPayloadValue[];
    measurementActorAuthenticationId: string;
    measuringInstrumentTagUid?: string | null;
    clientDeviceId?: string | null;
  }
) {
  return saveInspectorEntry(sessionId, input);
}

export async function updateInspectorEntry(
  sessionId: string,
  entryId: string,
  input: {
    entryIndex: number;
    ifUnmodifiedSince: string;
    values: SelfInspectionMeasurementPayloadValue[];
    measurementActorAuthenticationId: string;
    measuringInstrumentTagUid?: string | null;
    clientDeviceId?: string | null;
  }
) {
  return saveInspectorEntry(sessionId, input, {
    entryId,
    ifUnmodifiedSince: input.ifUnmodifiedSince
  });
}

export async function saveInspectorEntryJudgements(
  sessionId: string,
  entryId: string,
  input: Parameters<typeof saveInspectorJudgements>[2]
) {
  return saveInspectorJudgements(sessionId, entryId, input);
}

function assertPreUseEmployeeTagMatches(
  scannedUid: string | null | undefined,
  authenticatedUid: string | null
): asserts authenticatedUid is string {
  if (!authenticatedUid) throw new ApiError(403, '使用前点検には社員NFCタグが必要です');
  const uid = scannedUid?.trim();
  if (uid && uid !== authenticatedUid) {
    throw new ApiError(409, '認証した人と異なる社員NFCタグです');
  }
}

export async function recordInspectorInstrumentPreUseInspection(
  loanEventService: MeasuringInstrumentLoanEventService,
  sessionId: string,
  entryIndexInput: number,
  input: {
    instrumentTagUid: string;
    employeeTagUid?: string | null;
    measurementActorAuthenticationId: string;
    clientDeviceId?: string | null;
  }
) {
  const actor = await prisma.$transaction((tx) =>
    requireMeasurementActorAuthentication(tx, {
      sessionId,
      authenticationId: input.measurementActorAuthenticationId,
      mode: 'INSPECTOR',
      clientDeviceId: input.clientDeviceId
    })
  );
  assertPreUseEmployeeTagMatches(input.employeeTagUid, actor.employeeNfcTagUidSnapshot);
  return recordInspectorInstrumentPreUseInspectionOp(
    loanEventService,
    sessionId,
    entryIndexInput,
    {
      ...input,
      employeeTagUid: actor.employeeNfcTagUidSnapshot,
      measurementActorAuthenticationId: actor.id
    }
  );
}

export async function recordInstrumentPreUseInspection(
  loanEventService: MeasuringInstrumentLoanEventService,
  sessionId: string,
  entryIndexInput: number,
  input: {
    instrumentTagUid: string;
    employeeTagUid?: string | null;
    measurementActorAuthenticationId: string;
    clientDeviceId?: string | null;
  }
) {
  const actor = await prisma.$transaction((tx) =>
    requireMeasurementActorAuthentication(tx, {
      sessionId,
      authenticationId: input.measurementActorAuthenticationId,
      mode: 'OPERATOR',
      clientDeviceId: input.clientDeviceId
    })
  );
  assertPreUseEmployeeTagMatches(input.employeeTagUid, actor.employeeNfcTagUidSnapshot);
  return recordInstrumentPreUseInspectionOp(loanEventService, sessionId, entryIndexInput, {
    ...input,
    employeeTagUid: actor.employeeNfcTagUidSnapshot,
    measurementActorAuthenticationId: actor.id
  });
}

export async function authenticateMeasurementActor(
  sessionId: string,
  input: MeasurementActorAuthenticationInput
) {
  return prisma.$transaction(async (tx) => {
    if ('employeeId' in input) await requireNameAuthDevice(tx, input.clientDeviceId);
    await lockSessionRow(tx, sessionId);
    return createMeasurementActorAuthentication(tx, sessionId, input);
  });
}
