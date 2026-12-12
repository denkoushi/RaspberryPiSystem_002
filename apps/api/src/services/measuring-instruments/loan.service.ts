import { runLoanEvent, loanEventFingerprint, type LoanEventInput } from '../loan/loan-event.js';
import { resolveLoanReadAt } from '../../lib/read-at-resolution.js';
import type { Loan } from '@prisma/client';
import { MeasuringInstrumentStatus, TransactionAction } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { MeasuringInstrumentService } from './measuring-instrument.service.js';
import { EmployeeService } from '../tools/employee.service.js';
import { MeasuringInstrumentLoanEventService } from './measuring-instrument-loan-event.service.js';
import {
  executeAssetBorrowTransaction,
  executeAssetReturnTransaction,
  findActiveLoanForAsset,
} from '../loan/loan-transaction.helpers.js';
import { activeLoanConflict } from '../loan/loan-concurrency.js';

export interface InstrumentBorrowInput extends LoanEventInput {
  inspectionItemIds?: string[];
  instrumentTagUid?: string;
  instrumentId?: string;
  employeeTagUid: string;
  clientId?: string;
  dueAt?: Date;
  note?: string | null;
}

export interface InstrumentReturnInput extends LoanEventInput {
  loanId: string;
  clientId?: string;
  performedByUserId?: string;
  note?: string | null;
}

interface LoanWithRelations extends Loan {
  measuringInstrument: {
    id: string;
    managementNumber: string;
    name: string;
  } | null;
  employee: {
    id: string;
    employeeCode: string;
    displayName: string;
  } | null;
  client?: { id: string; name: string; location: string | null } | null;
}

export class MeasuringInstrumentLoanService {
  private instrumentService: MeasuringInstrumentService;
  private employeeService: EmployeeService;
  private loanEventService: MeasuringInstrumentLoanEventService;

  constructor() {
    this.instrumentService = new MeasuringInstrumentService();
    this.employeeService = new EmployeeService();
    this.loanEventService = new MeasuringInstrumentLoanEventService();
  }

  async borrow(input: InstrumentBorrowInput): Promise<LoanWithRelations> {
    return runLoanEvent(input, input.clientId, 'instrument.borrow', () => this.borrowOnce(input));
  }

  private async borrowOnce(input: InstrumentBorrowInput): Promise<LoanWithRelations> {
    logger.info(
      {
        instrumentTagUid: input.instrumentTagUid,
        instrumentId: input.instrumentId,
        employeeTagUid: input.employeeTagUid,
        clientId: input.clientId
      },
      'Instrument borrow request started'
    );

    if (!input.instrumentTagUid && !input.instrumentId) {
      throw new ApiError(400, '計測機器が選択されていません');
    }

    const instrument = input.instrumentTagUid
      ? await this.instrumentService.findByTagUid(input.instrumentTagUid)
      : await this.instrumentService.findById(input.instrumentId!);
    if (!instrument) {
      throw new ApiError(404, '計測機器が登録されていません');
    }
    if (instrument.status === MeasuringInstrumentStatus.RETIRED) {
      throw new ApiError(400, '廃棄済みの計測機器は持出できません');
    }

    const employee = await this.employeeService.findByNfcTagUid(input.employeeTagUid);
    if (!employee) {
      throw new ApiError(404, '従業員が登録されていません');
    }

    const existingLoan = await findActiveLoanForAsset({
      assetFkField: 'measuringInstrumentId',
      assetId: instrument.id,
    });
    if (existingLoan) {
      throw activeLoanConflict('この計測機器はすでに貸出中です');
    }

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

    const timing = resolveLoanReadAt(input.readAt);
    const loan = await executeAssetBorrowTransaction<LoanWithRelations>({
      loanCreate: {
        data: {
          measuringInstrumentId: instrument.id,
          borrowedAt: timing.eventAt,
          borrowReceivedAt: timing.receivedAt,
          employeeId: employee.id,
          clientId: input.clientId,
          dueAt: input.dueAt,
          notes: input.note ?? undefined
        },
        include: { measuringInstrument: true, employee: true, client: true }
      },
      afterCreate: input.inspectionItemIds?.length ? async (tx, createdLoan) => {
        const ids = [...new Set(input.inspectionItemIds)];
        const validCount = await tx.inspectionItem.count({
          where: { id: { in: ids }, genreId: instrument.genreId ?? '' },
        });
        if (validCount !== ids.length) throw new ApiError(400, '計測機器の点検項目が一致しません');
        await tx.inspectionRecord.createMany({ data: ids.map(inspectionItemId => ({
          measuringInstrumentId: instrument.id,
          loanId: createdLoan.id,
          employeeId: employee.id,
          inspectionItemId,
          result: 'PASS',
          inspectedAt: timing.eventAt,
        })) });
      } : undefined,
      setAssetInUse: (tx) =>
        tx.measuringInstrument.update({
          where: { id: instrument.id },
          data: { status: MeasuringInstrumentStatus.IN_USE }
        }),
      buildTransactionCreateData: (createdLoan) => ({
        loanId: createdLoan.id,
        action: TransactionAction.BORROW,
          eventKey: input.eventKey,
          eventFingerprint: input.eventKey ? loanEventFingerprint(input, 'instrument.borrow') : undefined,
        actorEmployeeId: employee.id,
        clientId: input.clientId,
        details: {
          note: input.note ?? null,
          instrumentSnapshot,
          employeeSnapshot
        }
      })
    });

    logger.info({ loanId: loan.id, instrumentId: instrument.id, employeeId: employee.id }, 'Instrument borrow completed');
    try {
      await this.loanEventService.recordNfcEvent({
        managementNumber: instrument.managementNumber,
        action: '持ち出し',
        eventAt: loan.borrowedAt,
        borrowerName: employee.displayName,
        employeeCode: employee.employeeCode,
        instrumentName: instrument.name,
        expectedReturnAt: loan.dueAt ?? null,
        loanId: loan.id,
        clientId: input.clientId ?? null,
      });
    } catch (error) {
      logger.warn({ err: error, loanId: loan.id }, 'Failed to mirror NFC borrow event for analytics');
    }
    return loan as LoanWithRelations;
  }

  async return(input: InstrumentReturnInput): Promise<LoanWithRelations> {
    return runLoanEvent(input, input.clientId, 'instrument.return', () => this.returnOnce(input));
  }

  private async returnOnce(input: InstrumentReturnInput): Promise<LoanWithRelations> {
    logger.info({ loanId: input.loanId, clientId: input.clientId }, 'Instrument return request started');

    const loan = await prisma.loan.findUnique({ where: { id: input.loanId }, include: { measuringInstrument: true } });
    if (!loan || !loan.measuringInstrumentId) {
      throw new ApiError(404, '計測機器の貸出が見つかりません');
    }
    if (loan.returnedAt) {
      throw new ApiError(409, 'すでに返却済みです', undefined, 'LOAN_ALREADY_RETURNED');
    }
    if (loan.cancelledAt) {
      throw new ApiError(409, '取消済みの貸出記録は返却できません', undefined, 'LOAN_ALREADY_CANCELLED');
    }

    const timing = resolveLoanReadAt(input.readAt);
    const returnedAt = new Date(Math.max(timing.eventAt.getTime(), loan.borrowedAt.getTime()));
    if (returnedAt.getTime() !== timing.eventAt.getTime()) {
      logger.warn({ loanId: loan.id, eventAt: timing.eventAt, borrowedAt: loan.borrowedAt }, 'Return time clamped to borrow time');
    }
    const updatedLoan = await executeAssetReturnTransaction<LoanWithRelations>({
      loanId: input.loanId,
      loanUpdate: {
        data: { returnedAt, returnReceivedAt: timing.receivedAt, notes: input.note ?? undefined },
        include: { measuringInstrument: true, employee: true, client: true }
      },
      assetId: loan.measuringInstrumentId,
      setAssetAvailable: (tx, assetId) =>
        tx.measuringInstrument.update({
          where: { id: assetId },
          data: { status: MeasuringInstrumentStatus.AVAILABLE }
        }),
      transactionCreate: {
        loanId: loan.id,
        action: TransactionAction.RETURN,
        eventKey: input.eventKey,
        eventFingerprint: input.eventKey ? loanEventFingerprint(input, 'instrument.return') : undefined,
        actorEmployeeId: loan.employeeId ?? undefined,
        clientId: input.clientId ?? loan.clientId ?? undefined,
        details: {
          note: input.note ?? null
        }
      }
    });

    logger.info({ loanId: updatedLoan.id }, 'Instrument return completed');
    try {
      await this.loanEventService.recordNfcEvent({
        managementNumber: updatedLoan.measuringInstrument?.managementNumber ?? '',
        action: '返却',
        eventAt: updatedLoan.returnedAt ?? new Date(),
        borrowerName: updatedLoan.employee?.displayName ?? null,
        employeeCode: updatedLoan.employee?.employeeCode ?? null,
        instrumentName: updatedLoan.measuringInstrument?.name ?? null,
        loanId: updatedLoan.id,
        clientId: input.clientId ?? updatedLoan.clientId ?? null,
      });
    } catch (error) {
      logger.warn({ err: error, loanId: updatedLoan.id }, 'Failed to mirror NFC return event for analytics');
    }
    return updatedLoan as LoanWithRelations;
  }
}
