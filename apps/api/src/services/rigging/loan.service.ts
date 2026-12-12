import { runLoanEvent, loanEventFingerprint, type LoanEventInput } from '../loan/loan-event.js';
import { resolveLoanReadAt } from '../../lib/read-at-resolution.js';
import type { Loan } from '@prisma/client';
import { RiggingStatus, TransactionAction } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { RiggingGearService } from './rigging-gear.service.js';
import { EmployeeService } from '../tools/employee.service.js';
import { RiggingBorrowInspectionOrchestrator } from './inspection/rigging-borrow-inspection.orchestrator.js';
import {
  executeAssetBorrowTransaction,
  executeAssetReturnTransaction,
  findActiveLoanForAsset,
} from '../loan/loan-transaction.helpers.js';
import { activeLoanConflict } from '../loan/loan-concurrency.js';

export interface RiggingBorrowInput extends LoanEventInput {
  riggingTagUid?: string;
  riggingGearId?: string;
  employeeTagUid: string;
  clientId?: string;
  dueAt?: Date;
  note?: string | null;
}

export interface RiggingReturnInput extends LoanEventInput {
  loanId: string;
  clientId?: string;
  performedByUserId?: string;
  note?: string | null;
}

interface LoanWithRelations extends Loan {
  riggingGear: {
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

export class RiggingLoanService {
  private gearService: RiggingGearService;
  private employeeService: EmployeeService;
  private borrowInspectionOrchestrator: RiggingBorrowInspectionOrchestrator;

  constructor() {
    this.gearService = new RiggingGearService();
    this.employeeService = new EmployeeService();
    this.borrowInspectionOrchestrator = new RiggingBorrowInspectionOrchestrator();
  }

  async borrow(input: RiggingBorrowInput): Promise<LoanWithRelations> {
    return runLoanEvent(input, input.clientId, 'rigging.borrow', () => this.borrowOnce(input));
  }

  private async borrowOnce(input: RiggingBorrowInput): Promise<LoanWithRelations> {
    logger.info({ input }, 'Rigging borrow request started');

    if (!input.riggingTagUid && !input.riggingGearId) {
      throw new ApiError(400, '吊具が選択されていません');
    }

    const gear = input.riggingTagUid
      ? await this.gearService.findByTagUid(input.riggingTagUid)
      : await this.gearService.findById(input.riggingGearId!);
    if (!gear) {
      throw new ApiError(404, '吊具が登録されていません');
    }
    if (gear.status === RiggingStatus.RETIRED) {
      throw new ApiError(400, '廃棄済みの吊具は持出できません');
    }

    const employee = await this.employeeService.findByNfcTagUid(input.employeeTagUid);
    if (!employee) {
      throw new ApiError(404, '従業員が登録されていません');
    }

    const existingLoan = await findActiveLoanForAsset({
      assetFkField: 'riggingGearId',
      assetId: gear.id,
    });
    if (existingLoan) {
      throw activeLoanConflict('この吊具はすでに貸出中です');
    }

    const gearSnapshot = {
      id: gear.id,
      managementNumber: gear.managementNumber,
      name: gear.name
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
          riggingGearId: gear.id,
          borrowedAt: timing.eventAt,
          borrowReceivedAt: timing.receivedAt,
          employeeId: employee.id,
          clientId: input.clientId,
          dueAt: input.dueAt,
          notes: input.note ?? undefined
        },
        include: { riggingGear: true, employee: true, client: true }
      },
      setAssetInUse: (tx) =>
        tx.riggingGear.update({
          where: { id: gear.id },
          data: { status: RiggingStatus.IN_USE }
        }),
      buildTransactionCreateData: (createdLoan) => ({
        loanId: createdLoan.id,
        action: TransactionAction.BORROW,
          eventKey: input.eventKey,
          eventFingerprint: input.eventKey ? loanEventFingerprint(input, 'rigging.borrow') : undefined,
        actorEmployeeId: employee.id,
        clientId: input.clientId,
        details: {
          note: input.note ?? null,
          riggingSnapshot: gearSnapshot,
          employeeSnapshot
        }
      })
    });

    logger.info({ loanId: loan.id, riggingGearId: gear.id, employeeId: employee.id }, 'Rigging borrow completed');
    try {
      await this.borrowInspectionOrchestrator.recordIfNotDuplicate({
        riggingGearId: gear.id,
        employeeId: employee.id,
        loanId: loan.id,
        managementNumber: gear.managementNumber,
        inspectorName: employee.displayName,
        inspectedAt: loan.borrowedAt,
        notes: JSON.stringify({ source: 'kiosk' }),
      });
    } catch (error) {
      logger.warn({ err: error, loanId: loan.id }, 'Failed to record rigging inspection after borrow');
    }
    return loan as LoanWithRelations;
  }

  async return(input: RiggingReturnInput): Promise<LoanWithRelations> {
    return runLoanEvent(input, input.clientId, 'rigging.return', () => this.returnOnce(input));
  }

  private async returnOnce(input: RiggingReturnInput): Promise<LoanWithRelations> {
    logger.info({ loanId: input.loanId, clientId: input.clientId }, 'Rigging return request started');

    const loan = await prisma.loan.findUnique({ where: { id: input.loanId }, include: { riggingGear: true } });
    if (!loan || !loan.riggingGearId) {
      throw new ApiError(404, '吊具の貸出が見つかりません');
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
        include: { riggingGear: true, employee: true, client: true }
      },
      assetId: loan.riggingGearId,
      setAssetAvailable: (tx, assetId) =>
        tx.riggingGear.update({
          where: { id: assetId },
          data: { status: RiggingStatus.AVAILABLE }
        }),
      transactionCreate: {
        loanId: loan.id,
        action: TransactionAction.RETURN,
        eventKey: input.eventKey,
        eventFingerprint: input.eventKey ? loanEventFingerprint(input, 'rigging.return') : undefined,
        actorEmployeeId: loan.employeeId ?? undefined,
        clientId: input.clientId ?? loan.clientId ?? undefined,
        details: {
          note: input.note ?? null
        }
      }
    });

    logger.info({ loanId: updatedLoan.id }, 'Rigging return completed');
    return updatedLoan as LoanWithRelations;
  }
}
