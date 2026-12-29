import { MeasuringInstrumentStatus, TransactionAction, type Prisma } from '@prisma/client';

import { ApiError } from '../../../lib/errors.js';
import { logger } from '../../../lib/logger.js';
import { prisma } from '../../../lib/prisma.js';
import { createActiveLoan } from '../../loan/loan-concurrency.js';
import { assertEntryIndexAllowed, inferEntrySlotKindForIndex } from '../self-inspection-config.js';
import { resetSelfInspectionMachineBoardScheduleRowCaches } from '../self-inspection-machine-board-cache-invalidation.js';
import { assertMeasuringInstrumentAvailableForSelfInspection } from '../self-inspection-measuring-instrument-eligibility.js';
import { assertSelfInspectionEntryRegistrationTagUids } from '../self-inspection-registration-tag-validation.js';
import { SELF_INSPECTION_ENTRY_PERSISTENCE_DRAFT } from './entry-persistence-status.js';
import { resolveInspectorEmployeeRequired } from './entry-registration.js';
import { assertOperatorEntryConfirmedForInspector } from './inspector-entry-eligibility.js';
import { appendMeasurementOperation } from './measurement-actor-authentication.js';
import { assertSessionEntryCountWritable, loadSessionForMutation, lockSessionRow } from './mutation-guards.js';
import { assertOperatorEntryNotLockedByInspector } from './operator-entry-inspector-lock.js';
import { assertInspectorIsNotOperator } from './operator-side-employee.js';
import {
  loadInspectorEntryForSerialization,
  loadLotEntryForSerialization,
  serializeInspectorEntry,
  serializeInstrumentUsage,
  serializeLotEntry
} from './serialization.js';
import { templateConfigFromTemplate } from './shared.js';

import type { MeasuringInstrumentLoanEventService } from '../../measuring-instruments/measuring-instrument-loan-event.service.js';

async function resolvePreUseInspectionItemIds(
  tx: Prisma.TransactionClient,
  genreId: string | null,
  submittedItemIds: string[] = []
) {
  if (!genreId) {
    throw new ApiError(409, '計測機器ジャンルが未設定のため使用前点検できません');
  }
  const items = await tx.inspectionItem.findMany({ where: { genreId }, select: { id: true } });
  if (items.length === 0) return [];
  const submittedIds = new Set(submittedItemIds);
  if (submittedIds.size !== items.length || items.some(({ id }) => !submittedIds.has(id))) {
    throw new ApiError(400, '使用前点検の全項目を送信してください');
  }
  return [...submittedIds];
}

/** 機器の有効な貸出。別の社員が持出中なら 409 */
async function findActiveLoanForEmployee(tx: Prisma.TransactionClient, instrumentId: string, employeeId: string) {
  const loan = await tx.loan.findFirst({
    where: {
      measuringInstrumentId: instrumentId,
      returnedAt: null,
      cancelledAt: null
    },
    include: {
      measuringInstrument: true,
      employee: true,
      client: true
    }
  });
  if (loan && loan.employeeId !== employeeId) {
    throw new ApiError(409, 'この計測機器は別の社員が貸出中です');
  }
  return loan;
}

function buildBorrowLoanEvent(
  loan: { id: string; borrowedAt: Date; dueAt: Date | null; clientId: string | null },
  instrument: { managementNumber: string; name: string },
  employee: { displayName: string; employeeCode: string }
) {
  return {
    managementNumber: instrument.managementNumber,
    eventAt: loan.borrowedAt,
    borrowerName: employee.displayName,
    employeeCode: employee.employeeCode,
    instrumentName: instrument.name,
    loanId: loan.id,
    clientId: loan.clientId,
    expectedReturnAt: loan.dueAt
  };
}

/** この貸出の持出記録が無ければ、その中身。貸出中に管理番号が変わっても二重にしないよう、貸出IDで見る */
async function buildMissingBorrowLoanEvent(tx: Prisma.TransactionClient, ...args: Parameters<typeof buildBorrowLoanEvent>) {
  const event = buildBorrowLoanEvent(...args);
  const recorded = await tx.measuringInstrumentLoanEvent.findFirst({
    where: { eventAt: event.eventAt, action: '持ち出し', raw: { path: ['loanId'], equals: event.loanId } },
    select: { id: true }
  });
  return recorded ? null : event;
}

export async function recordInspectorInstrumentPreUseInspection(
  loanEventService: MeasuringInstrumentLoanEventService,
  sessionId: string,
  entryIndexInput: number,
  input: {
    instrumentTagUid: string;
    employeeTagUid: string;
    inspectionItemIds?: string[];
    measurementActorAuthenticationId: string;
    clientDeviceId?: string | null;
  }
) {
  const entryIndex = Math.floor(entryIndexInput);
  const instrumentTagUid = input.instrumentTagUid.trim();
  const employeeTagUid = input.employeeTagUid.trim();
  if (!instrumentTagUid) {
    throw new ApiError(400, '計測機器タグが必要です');
  }
  if (!employeeTagUid) {
    throw new ApiError(400, '氏名タグが必要です');
  }
  await assertSelfInspectionEntryRegistrationTagUids({
    employeeTagUid,
    measuringInstrumentTagUid: instrumentTagUid
  });

  const result = await prisma.$transaction(async (tx) => {
    await lockSessionRow(tx, sessionId);
    const session = await loadSessionForMutation(tx, sessionId);
    assertSessionEntryCountWritable(session);
    if (!session.recordApprovalRequiredAt || !session.inspectorRemeasurementRequiredAt) {
      throw new ApiError(409, 'オペレータの自主検査記録保存後に検査員再測定を開始してください');
    }
    const existingApproval = await tx.selfInspectionRecordApproval.findUnique({
      where: { sessionId },
      select: { id: true }
    });
    if (existingApproval) {
      throw new ApiError(409, '承認済みの検査記録は検査員再測定を変更できません');
    }
    const templateConfig = templateConfigFromTemplate(session.template);
    assertEntryIndexAllowed(templateConfig, session.plannedQuantity, entryIndex);
    const slotKind = inferEntrySlotKindForIndex(
      templateConfig,
      session.plannedQuantity,
      entryIndex
    );

    const operatorEntry = await tx.selfInspectionLotEntry.findUnique({
      where: {
        sessionId_entryIndex: {
          sessionId,
          entryIndex
        }
      },
      select: {
        id: true,
        entryIndex: true,
        persistenceStatus: true,
        createdByEmployeeId: true,
        createdByEmployeeNameSnapshot: true
      }
    });
    assertOperatorEntryConfirmedForInspector(operatorEntry);
    if (!operatorEntry.createdByEmployeeId) {
      throw new ApiError(409, 'オペレータの測定者が未登録のため検査員再測定できません');
    }

    const [instrumentTag, employee] = await Promise.all([
      tx.measuringInstrumentTag.findUnique({
        where: { rfidTagUid: instrumentTagUid },
        include: { measuringInstrument: true }
      }),
      resolveInspectorEmployeeRequired(tx, employeeTagUid)
    ]);
    if (!instrumentTag?.measuringInstrument) {
      throw new ApiError(404, '計測機器が登録されていません');
    }
    await assertInspectorIsNotOperator(
      tx,
      { sessionId, entryIndex, createdByEmployeeId: operatorEntry.createdByEmployeeId },
      employee.id
    );
    const instrument = instrumentTag.measuringInstrument;
    assertMeasuringInstrumentAvailableForSelfInspection(instrument);

    let entry = await tx.selfInspectionInspectorEntry.findUnique({
      where: {
        sessionId_entryIndex: {
          sessionId,
          entryIndex
        }
      },
      include: {
        instrumentUsages: true,
        values: true
      }
    });
    if (entry?.inspectorEmployeeId && entry.inspectorEmployeeId !== employee.id) {
      throw new ApiError(409, 'この入力件の検査員と氏名タグが一致しません');
    }
    if (!entry) {
      entry = await tx.selfInspectionInspectorEntry.create({
        data: {
          sessionId,
          entryIndex,
          entrySlotKind: slotKind,
          inspectorEmployeeId: employee.id,
          inspectorEmployeeCodeSnapshot: employee.employeeCode,
          inspectorEmployeeNameSnapshot: employee.displayName,
          inspectorEmployeeNfcTagUidSnapshot: employee.nfcTagUid,
          clientDeviceId: input.clientDeviceId ?? null
        },
        include: {
          instrumentUsages: true,
          values: true
        }
      });
    } else if (!entry.inspectorEmployeeId) {
      entry = await tx.selfInspectionInspectorEntry.update({
        where: { id: entry.id },
        data: {
          inspectorEmployeeId: employee.id,
          inspectorEmployeeCodeSnapshot: employee.employeeCode,
          inspectorEmployeeNameSnapshot: employee.displayName,
          inspectorEmployeeNfcTagUidSnapshot: employee.nfcTagUid,
          clientDeviceId: input.clientDeviceId ?? null
        },
        include: {
          instrumentUsages: true,
          values: true
        }
      });
    }

    const existingUsage = entry.instrumentUsages.find(
      (usage) => usage.measuringInstrumentId === instrument.id
    );
    if (existingUsage) {
      // 1回目で持出記録の書き込みだけ失敗していた場合に備え、本人の貸出は持出時刻のまま送り直す
      const ownLoan = await findActiveLoanForEmployee(tx, instrument.id, employee.id);
      const serializedEntry = await loadInspectorEntryForSerialization(tx, entry.id);
      await appendMeasurementOperation(tx, {
        sessionId,
        authenticationId: input.measurementActorAuthenticationId,
        mode: 'INSPECTOR',
        entryIndex,
        operationKind: 'INSTRUMENT_PRE_USE'
      });
      return {
        entry: serializeInspectorEntry(serializedEntry),
        usage: serializeInstrumentUsage(existingUsage),
        loan: null,
        loanEvent: ownLoan ? await buildMissingBorrowLoanEvent(tx, ownLoan, instrument, employee) : null,
        reusedExistingUsage: true
      };
    }
    // 同じトランザクション内なので、ここで 400 になれば上で作った件も巻き戻る
    const inspectionItemIds = await resolvePreUseInspectionItemIds(tx, instrument.genreId, input.inspectionItemIds);

    const existingLoan = await findActiveLoanForEmployee(tx, instrument.id, employee.id);

    const instrumentSnapshot = {
      id: instrument.id,
      managementNumber: instrument.managementNumber,
      name: instrument.name
    };
    const employeeSnapshot = {
      id: employee.id,
      code: employee.employeeCode,
      name: employee.displayName
    };
    const inspectedAt = new Date();
    const loan = existingLoan
      ? existingLoan
      : await createActiveLoan(tx, {
          data: {
            measuringInstrumentId: instrument.id,
            employeeId: employee.id,
            clientId: input.clientDeviceId ?? undefined
          },
          include: {
            measuringInstrument: true,
            employee: true,
            client: true
          }
        }, 'この計測機器はすでに貸出中です');

    if (!existingLoan) {
      await tx.measuringInstrument.update({
        where: { id: instrument.id },
        data: { status: MeasuringInstrumentStatus.IN_USE }
      });
      await tx.transaction.create({
        data: {
          loanId: loan.id,
          action: TransactionAction.BORROW,
          actorEmployeeId: employee.id,
          clientId: input.clientDeviceId ?? undefined,
          details: {
            note: null,
            instrumentSnapshot,
            employeeSnapshot,
            source: 'self_inspection_inspector_pre_use_inspection'
          }
        }
      });
    }

    if (inspectionItemIds.length > 0) {
      await tx.inspectionRecord.createMany({
        data: inspectionItemIds.map((inspectionItemId) => ({
          measuringInstrumentId: instrument.id,
          loanId: loan.id,
          employeeId: employee.id,
          inspectionItemId,
          result: 'PASS',
          inspectedAt
        }))
      });
    }

    const usage = await tx.selfInspectionInspectorEntryInstrumentUsage.create({
      data: {
        entryId: entry.id,
        measuringInstrumentId: instrument.id,
        loanId: loan.id,
        measuringInstrumentManagementNumberSnapshot: instrument.managementNumber,
        measuringInstrumentNameSnapshot: instrument.name,
        measuringInstrumentTagUidSnapshot: instrumentTagUid,
        preUseInspectedAt: inspectedAt
      }
    });

    if (!entry.measuringInstrumentId) {
      await tx.selfInspectionInspectorEntry.update({
        where: { id: entry.id },
        data: {
          measuringInstrumentId: instrument.id,
          measuringInstrumentManagementNumberSnapshot: instrument.managementNumber,
          measuringInstrumentNameSnapshot: instrument.name,
          measuringInstrumentTagUidSnapshot: instrumentTagUid
        }
      });
    }
    await tx.selfInspectionSession.update({
      where: { id: sessionId },
      data: { updatedAt: new Date() }
    });

    const serializedEntry = await loadInspectorEntryForSerialization(tx, entry.id);
    await appendMeasurementOperation(tx, {
      sessionId,
      authenticationId: input.measurementActorAuthenticationId,
      mode: 'INSPECTOR',
      entryIndex,
      operationKind: 'INSTRUMENT_PRE_USE'
    });
    return {
      entry: serializeInspectorEntry(serializedEntry),
      usage: serializeInstrumentUsage(usage),
      loan: {
        id: loan.id,
        reused: Boolean(existingLoan)
      },
      loanEvent: existingLoan ? null : buildBorrowLoanEvent(loan, instrument, employee),
      reusedExistingUsage: false
    };
  });

  if (result.loanEvent) {
    try {
      await loanEventService.recordNfcEvent({
        managementNumber: result.loanEvent.managementNumber,
        action: '持ち出し',
        eventAt: result.loanEvent.eventAt,
        borrowerName: result.loanEvent.borrowerName,
        employeeCode: result.loanEvent.employeeCode,
        instrumentName: result.loanEvent.instrumentName,
        loanId: result.loanEvent.loanId,
        clientId: result.loanEvent.clientId,
        expectedReturnAt: result.loanEvent.expectedReturnAt
      });
    } catch (error) {
      logger.warn({ err: error, loanId: result.loanEvent.loanId }, 'Failed to mirror inspector self-inspection instrument loan event');
    }
  }
  resetSelfInspectionMachineBoardScheduleRowCaches();
  return result;
}

export async function recordInstrumentPreUseInspection(
  loanEventService: MeasuringInstrumentLoanEventService,
  sessionId: string,
  entryIndexInput: number,
  input: {
    instrumentTagUid: string;
    employeeTagUid: string;
    inspectionItemIds?: string[];
    measurementActorAuthenticationId: string;
    clientDeviceId?: string | null;
  }
) {
  const entryIndex = Math.floor(entryIndexInput);
  const instrumentTagUid = input.instrumentTagUid.trim();
  const employeeTagUid = input.employeeTagUid.trim();
  if (!instrumentTagUid) {
    throw new ApiError(400, '計測機器タグが必要です');
  }
  if (!employeeTagUid) {
    throw new ApiError(400, '氏名タグが必要です');
  }
  await assertSelfInspectionEntryRegistrationTagUids({
    employeeTagUid,
    measuringInstrumentTagUid: instrumentTagUid
  });

  const result = await prisma.$transaction(async (tx) => {
    await lockSessionRow(tx, sessionId);
    const session = await loadSessionForMutation(tx, sessionId);
    assertSessionEntryCountWritable(session);
    const templateConfig = templateConfigFromTemplate(session.template);
    assertEntryIndexAllowed(templateConfig, session.plannedQuantity, entryIndex);
    const slotKind = inferEntrySlotKindForIndex(
      templateConfig,
      session.plannedQuantity,
      entryIndex
    );
    await assertOperatorEntryNotLockedByInspector(tx, sessionId, entryIndex);

    const [instrumentTag, employee] = await Promise.all([
      tx.measuringInstrumentTag.findUnique({
        where: { rfidTagUid: instrumentTagUid },
        include: { measuringInstrument: true }
      }),
      tx.employee.findFirst({
        where: { nfcTagUid: employeeTagUid },
        select: { id: true, employeeCode: true, displayName: true, nfcTagUid: true }
      })
    ]);
    if (!instrumentTag?.measuringInstrument) {
      throw new ApiError(404, '計測機器が登録されていません');
    }
    if (!employee?.nfcTagUid) {
      throw new ApiError(404, '従業員が登録されていません');
    }
    const instrument = instrumentTag.measuringInstrument;
    assertMeasuringInstrumentAvailableForSelfInspection(instrument);

    let entry = await tx.selfInspectionLotEntry.findUnique({
      where: {
        sessionId_entryIndex: {
          sessionId,
          entryIndex
        }
      },
      include: {
        instrumentUsages: true,
        values: true
      }
    });
    if (entry?.createdByEmployeeId && entry.createdByEmployeeId !== employee.id) {
      throw new ApiError(409, 'この入力件の測定者と氏名タグが一致しません');
    }
    if (!entry) {
      entry = await tx.selfInspectionLotEntry.create({
        data: {
          sessionId,
          entryIndex,
          entrySlotKind: slotKind,
          persistenceStatus: SELF_INSPECTION_ENTRY_PERSISTENCE_DRAFT,
          createdByEmployeeId: employee.id,
          createdByEmployeeNameSnapshot: employee.displayName
        },
        include: {
          instrumentUsages: true,
          values: true
        }
      });
    } else if (!entry.createdByEmployeeId) {
      entry = await tx.selfInspectionLotEntry.update({
        where: { id: entry.id },
        data: {
          createdByEmployeeId: employee.id,
          createdByEmployeeNameSnapshot: employee.displayName
        },
        include: {
          instrumentUsages: true,
          values: true
        }
      });
    }

    const existingUsage = entry.instrumentUsages.find(
      (usage) => usage.measuringInstrumentId === instrument.id
    );
    if (existingUsage) {
      // 1回目で持出記録の書き込みだけ失敗していた場合に備え、本人の貸出は持出時刻のまま送り直す
      const ownLoan = await findActiveLoanForEmployee(tx, instrument.id, employee.id);
      const serializedEntry = await loadLotEntryForSerialization(tx, entry.id);
      await appendMeasurementOperation(tx, {
        sessionId,
        authenticationId: input.measurementActorAuthenticationId,
        mode: 'OPERATOR',
        entryIndex,
        operationKind: 'INSTRUMENT_PRE_USE'
      });
      return {
        entry: serializeLotEntry(serializedEntry),
        usage: serializeInstrumentUsage(existingUsage),
        loan: null,
        loanEvent: ownLoan ? await buildMissingBorrowLoanEvent(tx, ownLoan, instrument, employee) : null,
        reusedExistingUsage: true
      };
    }
    // 同じトランザクション内なので、ここで 400 になれば上で作った件も巻き戻る
    const inspectionItemIds = await resolvePreUseInspectionItemIds(tx, instrument.genreId, input.inspectionItemIds);

    const existingLoan = await findActiveLoanForEmployee(tx, instrument.id, employee.id);

    const instrumentSnapshot = {
      id: instrument.id,
      managementNumber: instrument.managementNumber,
      name: instrument.name
    };
    const employeeSnapshot = {
      id: employee.id,
      code: employee.employeeCode,
      name: employee.displayName
    };
    const inspectedAt = new Date();
    const loan = existingLoan
      ? existingLoan
      : await createActiveLoan(tx, {
          data: {
            measuringInstrumentId: instrument.id,
            employeeId: employee.id,
            clientId: input.clientDeviceId ?? undefined
          },
          include: {
            measuringInstrument: true,
            employee: true,
            client: true
          }
        }, 'この計測機器はすでに貸出中です');

    if (!existingLoan) {
      await tx.measuringInstrument.update({
        where: { id: instrument.id },
        data: { status: MeasuringInstrumentStatus.IN_USE }
      });
      await tx.transaction.create({
        data: {
          loanId: loan.id,
          action: TransactionAction.BORROW,
          actorEmployeeId: employee.id,
          clientId: input.clientDeviceId ?? undefined,
          details: {
            note: null,
            instrumentSnapshot,
            employeeSnapshot,
            source: 'self_inspection_pre_use_inspection'
          }
        }
      });
    }

    if (inspectionItemIds.length > 0) {
      await tx.inspectionRecord.createMany({
        data: inspectionItemIds.map((inspectionItemId) => ({
          measuringInstrumentId: instrument.id,
          loanId: loan.id,
          employeeId: employee.id,
          inspectionItemId,
          result: 'PASS',
          inspectedAt
        }))
      });
    }

    const usage = await tx.selfInspectionLotEntryInstrumentUsage.create({
      data: {
        entryId: entry.id,
        measuringInstrumentId: instrument.id,
        loanId: loan.id,
        measuringInstrumentManagementNumberSnapshot: instrument.managementNumber,
        measuringInstrumentNameSnapshot: instrument.name,
        measuringInstrumentTagUidSnapshot: instrumentTagUid,
        preUseInspectedAt: inspectedAt
      }
    });

    if (!entry.measuringInstrumentId) {
      await tx.selfInspectionLotEntry.update({
        where: { id: entry.id },
        data: {
          measuringInstrumentId: instrument.id,
          measuringInstrumentManagementNumberSnapshot: instrument.managementNumber,
          measuringInstrumentNameSnapshot: instrument.name,
          measuringInstrumentTagUidSnapshot: instrumentTagUid
        }
      });
    }

    const serializedEntry = await loadLotEntryForSerialization(tx, entry.id);
    await appendMeasurementOperation(tx, {
      sessionId,
      authenticationId: input.measurementActorAuthenticationId,
      mode: 'OPERATOR',
      entryIndex,
      operationKind: 'INSTRUMENT_PRE_USE'
    });
    return {
      entry: serializeLotEntry(serializedEntry),
      usage: serializeInstrumentUsage(usage),
      loan: {
        id: loan.id,
        reused: Boolean(existingLoan)
      },
      loanEvent: existingLoan ? null : buildBorrowLoanEvent(loan, instrument, employee),
      reusedExistingUsage: false
    };
  });

  if (result.loanEvent) {
    try {
      await loanEventService.recordNfcEvent({
        managementNumber: result.loanEvent.managementNumber,
        action: '持ち出し',
        eventAt: result.loanEvent.eventAt,
        borrowerName: result.loanEvent.borrowerName,
        employeeCode: result.loanEvent.employeeCode,
        instrumentName: result.loanEvent.instrumentName,
        loanId: result.loanEvent.loanId,
        clientId: result.loanEvent.clientId,
        expectedReturnAt: result.loanEvent.expectedReturnAt
      });
    } catch (error) {
      logger.warn({ err: error, loanId: result.loanEvent.loanId }, 'Failed to mirror self-inspection instrument loan event');
    }
  }
  resetSelfInspectionMachineBoardScheduleRowCaches();
  return result;
}
