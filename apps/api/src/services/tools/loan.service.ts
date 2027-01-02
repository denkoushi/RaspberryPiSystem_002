import { runLoanEvent, loanEventFingerprint, type LoanEventInput } from '../loan/loan-event.js';
import { isUniqueConstraintViolation } from '../../lib/prisma-errors.js';
import { resolveLoanReadAt } from '../../lib/read-at-resolution.js';
import type { Loan } from '@prisma/client';
import { ItemStatus, MeasuringInstrumentStatus, RiggingStatus, TransactionAction } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { ItemService } from './item.service.js';
import { EmployeeService } from './employee.service.js';
import { CameraService } from '../camera/index.js';
import { MeasuringInstrumentLoanEventService } from '../measuring-instruments/measuring-instrument-loan-event.service.js';
import { mirrorInstrumentReturnEvent } from '../measuring-instruments/mirror-instrument-return-event.js';
import { resolveClientDeviceId } from '../clients/client-device-resolution.service.js';
import { PhotoStorage } from '../../lib/photo-storage.js';
import { preparePhotoAndThumbnailForStorage } from '../../lib/photo-loan-storage-image.js';
import { getPhotoToolLabelScheduler } from './photo-tool-label/photo-tool-label.scheduler.js';
import {
  activeLoanConflict,
  claimActiveLoanTransition,
  mapActiveLoanCreateError,
} from '../loan/loan-concurrency.js';
import {
  assertMatchingPhotoBorrowRequest,
  buildPhotoBorrowFingerprint,
  cleanupUncommittedPhoto,
} from './photo-borrow-idempotency.js';

export interface BorrowInput extends LoanEventInput {
  itemTagUid: string;
  employeeTagUid: string;
  clientId?: string;
  dueAt?: Date;
  note?: string | null;
}

export interface PhotoBorrowInput {
  employeeTagUid: string;
  photoData: string; // Base64エンコードされたJPEG画像データ
  clientId?: string;
  note?: string | null;
  idempotencyKey?: string;
}

export interface ReturnInput extends LoanEventInput {
  loanId: string;
  clientId?: string;
  performedByUserId?: string;
  note?: string | null;
}

export interface ActiveLoanQuery {
  clientId?: string;
}

interface LoanWithRelations extends Loan {
  item: { id: string; itemCode: string; name: string; nfcTagUid: string | null } | null;
  measuringInstrument?: { id: string; managementNumber: string; name: string } | null;
  riggingGear?: { id: string; managementNumber: string; name: string; idNum?: string | null } | null;
  employee: { id: string; employeeCode: string; displayName: string; nfcTagUid: string | null } | null;
  client?: { id: string; name: string; location: string | null } | null;
}

// キー付き写真は持出端末とキーの組で再送を判定する。操作端末は Transaction に記録する。
function closingLoanClientId(loan: Loan, clientId?: string) {
  return loan.photoBorrowIdempotencyKey ? loan.clientId : clientId ?? loan.clientId;
}

export class LoanService {
  private itemService: ItemService;
  private employeeService: EmployeeService;
  private cameraService: CameraService;
  private loanEventService: MeasuringInstrumentLoanEventService;

  constructor() {
    this.itemService = new ItemService();
    this.employeeService = new EmployeeService();
    this.cameraService = new CameraService();
    this.loanEventService = new MeasuringInstrumentLoanEventService();
  }

  /**
   * デバイス認証を必須にしてクライアントIDを解決（JWT認証済みの経路は任意）。
   */
  async resolveClientId(
    clientId: string | undefined,
    apiKeyHeader: string | string[] | undefined,
    requireClientKey = true
  ): Promise<string | undefined> {
    return resolveClientDeviceId(clientId, apiKeyHeader, requireClientKey);
  }

  /**
   * 持出処理
   */
  async borrow(input: BorrowInput, resolvedClientId?: string): Promise<LoanWithRelations> {
    return runLoanEvent(input, resolvedClientId, 'tool.borrow', () => this.borrowOnce(input, resolvedClientId));
  }

  private async borrowOnce(input: BorrowInput, resolvedClientId?: string): Promise<LoanWithRelations> {
    logger.info(
      {
        itemTagUid: input.itemTagUid,
        employeeTagUid: input.employeeTagUid,
        clientId: resolvedClientId,
      },
      'Borrow request started',
    );

    const item = await this.itemService.findByNfcTagUid(input.itemTagUid);
    if (!item) {
      logger.warn({ itemTagUid: input.itemTagUid }, 'Item not found for borrow');
      throw new ApiError(404, '対象アイテムが登録されていません');
    }
    if (item.status === ItemStatus.RETIRED) {
      logger.warn({ itemId: item.id, status: item.status }, 'Retired item borrow attempt');
      throw new ApiError(400, '廃棄済みアイテムは持出できません');
    }

    const employee = await this.employeeService.findByNfcTagUid(input.employeeTagUid);
    if (!employee) {
      logger.warn({ employeeTagUid: input.employeeTagUid }, 'Employee not found for borrow');
      throw new ApiError(404, '対象従業員が登録されていません');
    }

    const existingLoan = await prisma.loan.findFirst({
      where: { itemId: item.id, returnedAt: null, cancelledAt: null }
    });
    if (existingLoan) {
      logger.warn(
        {
          itemId: item.id,
          existingLoanId: existingLoan.id,
        },
        'Item already on loan',
      );
      throw activeLoanConflict('このアイテムはすでに貸出中です');
    }

    const itemSnapshot = {
      id: item.id,
      code: item.itemCode,
      name: item.name,
      nfcTagUid: item.nfcTagUid ?? null
    };
    const employeeSnapshot = {
      id: employee.id,
      code: employee.employeeCode,
      name: employee.displayName,
      nfcTagUid: employee.nfcTagUid ?? null
    };

    const timing = resolveLoanReadAt(input.readAt);
    let loan: LoanWithRelations;
    try {
      loan = await prisma.$transaction(async (tx) => {
        const createdLoan = await tx.loan.create({
          data: {
            itemId: item.id,
          borrowedAt: timing.eventAt,
          borrowReceivedAt: timing.receivedAt,
            employeeId: employee.id,
            clientId: resolvedClientId,
            dueAt: input.dueAt,
            notes: input.note ?? undefined
          },
          include: { item: true, employee: true, client: true }
        });

        await tx.item.update({ where: { id: item.id }, data: { status: ItemStatus.IN_USE } });

        await tx.transaction.create({
          data: {
            loanId: createdLoan.id,
            action: TransactionAction.BORROW,
          eventKey: input.eventKey,
          eventFingerprint: input.eventKey ? loanEventFingerprint(input, 'tool.borrow') : undefined,
            actorEmployeeId: employee.id,
            clientId: resolvedClientId,
            details: {
              note: input.note ?? null,
              itemSnapshot,
              employeeSnapshot
            }
          }
        });

        return createdLoan as LoanWithRelations;
      });
    } catch (error) {
      mapActiveLoanCreateError(error, 'このアイテムはすでに貸出中です');
    }

    logger.info(
      {
        loanId: loan.id,
        itemId: item.id,
        itemCode: item.itemCode,
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        clientId: resolvedClientId,
      },
      'Borrow completed successfully',
    );

    return loan as LoanWithRelations;
  }

  /**
   * 返却処理
   */
  async return(
    input: ReturnInput,
    resolvedClientId?: string,
    performedByUserId?: string
  ): Promise<LoanWithRelations> {
    return runLoanEvent(input, resolvedClientId, 'tool.return', () => this.returnOnce(input, resolvedClientId, performedByUserId));
  }

  private async returnOnce(input: ReturnInput, resolvedClientId?: string, performedByUserId?: string): Promise<LoanWithRelations> {
    logger.info(
      {
        loanId: input.loanId,
        clientId: resolvedClientId,
        performedByUserId,
      },
      'Return request started',
    );

    const loan = await prisma.loan.findUnique({
      where: { id: input.loanId },
      include: { item: true, employee: true, measuringInstrument: true }
    });
    if (!loan) {
      logger.warn({ loanId: input.loanId }, 'Loan not found for return');
      throw new ApiError(404, '貸出レコードが見つかりません');
    }
    if (loan.returnedAt) {
      logger.warn({ loanId: loan.id, returnedAt: loan.returnedAt }, 'Loan already returned');
      throw new ApiError(409, 'すでに返却済みです', undefined, 'LOAN_ALREADY_RETURNED');
    }
    if (loan.cancelledAt) {
      throw new ApiError(409, '取消済みの貸出記録は返却できません', undefined, 'LOAN_ALREADY_CANCELLED');
    }

    // 写真撮影持出（itemIdがnull）の場合は、アイテムチェックをスキップ
    if (loan.itemId && !loan.item) {
      throw new ApiError(400, 'この貸出記録に関連するアイテムが見つかりません');
    }
    if (!loan.employee) {
      throw new ApiError(400, 'この貸出記録に関連する従業員が見つかりません');
    }

    // 実施者は認証済みユーザーからのみ決める。本文の performedByUserId は後方互換で受理するが記録には使わない
    const finalPerformedByUserId = performedByUserId;
    const itemSnapshot = loan.item
      ? {
          id: loan.item.id,
          code: loan.item.itemCode,
          name: loan.item.name,
          nfcTagUid: loan.item.nfcTagUid ?? null
        }
      : null;
    const employeeSnapshot = {
      id: loan.employee.id,
      code: loan.employee.employeeCode,
      name: loan.employee.displayName,
      nfcTagUid: loan.employee.nfcTagUid ?? null
    };

    const timing = resolveLoanReadAt(input.readAt);
    const returnedAt = new Date(Math.max(timing.eventAt.getTime(), loan.borrowedAt.getTime()));
    if (returnedAt.getTime() !== timing.eventAt.getTime()) {
      logger.warn({ loanId: loan.id, eventAt: timing.eventAt, borrowedAt: loan.borrowedAt }, 'Return time clamped to borrow time');
    }
    const updatedLoan = await prisma.$transaction(async (tx) => {
      await claimActiveLoanTransition({
        tx,
        loanId: loan.id,
        transition: 'RETURN',
        data: {
          returnedAt,
          returnReceivedAt: timing.receivedAt,
          clientId: closingLoanClientId(loan, resolvedClientId),
          notes: input.note ?? loan.notes ?? undefined
        }
      });
      const loanResult = await tx.loan.findUniqueOrThrow({
        where: { id: loan.id },
        include: { item: true, employee: true, client: true }
      });

      // 関連付けられている資産のステータスを更新
      if (loan.itemId) {
        await tx.item.update({ where: { id: loan.itemId }, data: { status: ItemStatus.AVAILABLE } });
      }
      if (loan.riggingGearId) {
        await tx.riggingGear.update({
          where: { id: loan.riggingGearId },
          data: { status: RiggingStatus.AVAILABLE }
        });
      }
      if (loan.measuringInstrumentId) {
        await tx.measuringInstrument.update({
          where: { id: loan.measuringInstrumentId },
          data: { status: MeasuringInstrumentStatus.AVAILABLE }
        });
      }

      await tx.transaction.create({
        data: {
          loanId: loan.id,
          action: TransactionAction.RETURN,
        eventKey: input.eventKey,
        eventFingerprint: input.eventKey ? loanEventFingerprint(input, 'tool.return') : undefined,
          actorEmployeeId: loan.employeeId,
          performedByUserId: finalPerformedByUserId,
          clientId: resolvedClientId ?? loan.clientId,
          details: {
            note: input.note ?? null,
            itemSnapshot,
            employeeSnapshot
          }
        }
      });

      return loanResult;
    });

    logger.info(
      {
        loanId: updatedLoan.id,
        itemId: updatedLoan.itemId,
        employeeId: updatedLoan.employeeId,
        clientId: resolvedClientId ?? loan.clientId,
        returnedAt: updatedLoan.returnedAt,
      },
      'Return completed successfully',
    );
    // 持出一覧からの返却は計測機器もここを通る
    if (loan.measuringInstrumentId) {
      await mirrorInstrumentReturnEvent(
        this.loanEventService,
        { ...updatedLoan, measuringInstrument: loan.measuringInstrument },
        resolvedClientId
      );
    }

    return updatedLoan as LoanWithRelations;
  }

  /**
   * 写真撮影持出処理
   * 
   * 従業員タグのみスキャンで撮影＋持出を記録する。
   * Item情報は保存せず、従業員IDと写真のみを保存する。
   */
  async photoBorrow(input: PhotoBorrowInput, resolvedClientId?: string): Promise<LoanWithRelations> {
    logger.info(
      {
        employeeTagUid: input.employeeTagUid,
        clientId: resolvedClientId,
      },
      'Photo borrow request started',
    );

    // 従業員を特定
    const employee = await this.employeeService.findByNfcTagUid(input.employeeTagUid);
    if (!employee) {
      logger.warn({ employeeTagUid: input.employeeTagUid }, 'Employee not found for photo borrow');
      throw new ApiError(404, '対象従業員が登録されていません');
    }

    if (input.idempotencyKey && !resolvedClientId) {
      throw new ApiError(400, 'Idempotency-Keyを使用する場合はクライアント端末の特定が必要です');
    }

    const imageBuffer = Buffer.from(input.photoData, 'base64');
    const requestFingerprint = buildPhotoBorrowFingerprint({
      employeeTagUid: input.employeeTagUid,
      imageBuffer,
      note: input.note,
    });

    if (input.idempotencyKey && resolvedClientId) {
      const existing = await prisma.loan.findFirst({
        where: {
          clientId: resolvedClientId,
          photoBorrowIdempotencyKey: input.idempotencyKey,
        },
        include: { item: true, employee: true, client: true },
      });
      if (existing) {
        assertMatchingPhotoBorrowRequest(existing, requestFingerprint);
        return existing as LoanWithRelations;
      }
    }

    // 画像データを処理（Base64エンコードされたJPEG画像データを受け取る）
    let photoPathInfo;
    try {
      // Base64エンコードされた画像データをBufferに変換
      const { originalJpeg, thumbnailJpeg } = await preparePhotoAndThumbnailForStorage(imageBuffer);

      // 写真を保存
      photoPathInfo = await PhotoStorage.savePhoto(employee.id, originalJpeg, thumbnailJpeg);

      logger.info(
        {
          employeeId: employee.id,
          photoUrl: photoPathInfo.relativePath,
          thumbnailUrl: photoPathInfo.thumbnailRelativePath,
          photoSize: originalJpeg.length,
          thumbnailSize: thumbnailJpeg.length,
        },
        'Photo processed and saved successfully',
      );
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ err, employeeTagUid: input.employeeTagUid }, 'Photo processing failed');
      if (err instanceof ApiError) {
        throw err;
      }
      throw new ApiError(500, `写真の処理に失敗しました: ${err.message}`);
    }

    const employeeSnapshot = {
      id: employee.id,
      code: employee.employeeCode,
      name: employee.displayName,
      nfcTagUid: employee.nfcTagUid ?? null
    };

    // Loanレコードを作成（itemIdはNULL、photoUrlとphotoTakenAtを設定）
    let loan: LoanWithRelations;
    try {
      loan = await prisma.$transaction(async (tx) => {
        const createdLoan = await tx.loan.create({
        data: {
          itemId: null, // Item情報は保存しない
          employeeId: employee.id,
          clientId: resolvedClientId,
          photoUrl: photoPathInfo.relativePath,
          photoTakenAt: new Date(),
          photoToolLabelRequested: true,
          photoBorrowIdempotencyKey: input.idempotencyKey,
          photoBorrowRequestFingerprint: input.idempotencyKey ? requestFingerprint : undefined,
          notes: input.note ?? undefined
        },
        include: { item: true, employee: true, client: true }
      });

        await tx.transaction.create({
        data: {
          loanId: createdLoan.id,
          action: TransactionAction.BORROW,
          actorEmployeeId: employee.id,
          clientId: resolvedClientId,
          details: {
            note: input.note ?? null,
            employeeSnapshot,
            photoUrl: photoPathInfo.relativePath,
            photoTakenAt: createdLoan.photoTakenAt?.toISOString() ?? null
          }
        }
      });

        return createdLoan as LoanWithRelations;
      });
    } catch (error) {
      try {
        await cleanupUncommittedPhoto(photoPathInfo.relativePath);
      } catch (cleanupError) {
        logger.warn({ err: cleanupError, photoUrl: photoPathInfo.relativePath }, 'Failed to clean uncommitted photo');
      }

      if (input.idempotencyKey && resolvedClientId && isUniqueConstraintViolation(error)) {
        const existing = await prisma.loan.findFirst({
          where: { clientId: resolvedClientId, photoBorrowIdempotencyKey: input.idempotencyKey },
          include: { item: true, employee: true, client: true },
        });
        if (existing) {
          assertMatchingPhotoBorrowRequest(existing, requestFingerprint);
          return existing as LoanWithRelations;
        }
      }
      throw error;
    }

    logger.info(
      {
        loanId: loan.id,
        employeeId: employee.id,
        employeeCode: employee.employeeCode,
        photoUrl: photoPathInfo.relativePath,
        clientId: resolvedClientId,
      },
      'Photo borrow completed successfully',
    );

    void getPhotoToolLabelScheduler()
      .runOnce()
      .catch((err) => {
        logger.warn({ err, loanId: loan.id }, 'Photo tool label scheduler kick after borrow failed');
      });

    return loan as LoanWithRelations;
  }

  /**
   * アクティブな貸出一覧を取得
   * 返却済み・取消済みのLoanは除外する
   */
  async findActive(query: ActiveLoanQuery): Promise<LoanWithRelations[]> {
    const where = {
      returnedAt: null,
      cancelledAt: null, // 取消済みも除外（マイグレーション適用後に有効）
      ...(query.clientId ? { clientId: query.clientId } : {})
    };

    const loans = await prisma.loan.findMany({
      where,
      include: { item: true, measuringInstrument: true, riggingGear: true, employee: true, client: true },
      orderBy: { borrowedAt: 'desc' }
    });

    return loans as LoanWithRelations[];
  }

  /**
   * Loanを取消する（誤スキャン時の対処）
   * データは削除せず、cancelledAtフラグを設定してダッシュボードで除外可能にする
   */
  async cancel(
    loanId: string,
    resolvedClientId?: string,
    performedByUserId?: string
  ): Promise<LoanWithRelations> {
    logger.info(
      {
        loanId,
        clientId: resolvedClientId,
        performedByUserId,
      },
      'Loan cancel request started',
    );

    const loan = await prisma.loan.findUnique({
      where: { id: loanId },
      include: { item: true, employee: true }
    });

    if (!loan) {
      logger.warn({ loanId }, 'Loan not found for cancel');
      throw new ApiError(404, '貸出レコードが見つかりません');
    }

    // 既に返却済みの場合は取消できない
    if (loan.returnedAt) {
      logger.warn({ loanId, returnedAt: loan.returnedAt }, 'Cannot cancel returned loan');
      throw new ApiError(409, '返却済みの貸出記録は取消できません', undefined, 'LOAN_ALREADY_RETURNED');
    }

    // 既に取消済みの場合はエラー
    if (loan.cancelledAt) {
      logger.warn({ loanId, cancelledAt: loan.cancelledAt }, 'Loan already cancelled');
      throw new ApiError(409, 'すでに取消済みです', undefined, 'LOAN_ALREADY_CANCELLED');
    }

    if (!loan.employee) {
      throw new ApiError(400, 'この貸出記録に関連する従業員が見つかりません');
    }

    const itemSnapshot = loan.item
      ? {
          id: loan.item.id,
          code: loan.item.itemCode,
          name: loan.item.name,
          nfcTagUid: loan.item.nfcTagUid ?? null
        }
      : null;
    const employeeSnapshot = {
      id: loan.employee.id,
      code: loan.employee.employeeCode,
      name: loan.employee.displayName,
      nfcTagUid: loan.employee.nfcTagUid ?? null
    };

    const updatedLoan = await prisma.$transaction(async (tx) => {
      await claimActiveLoanTransition({
        tx,
        loanId: loan.id,
        transition: 'CANCEL',
        data: {
          cancelledAt: new Date(),
          clientId: closingLoanClientId(loan, resolvedClientId),
        }
      });
      const loanResult = await tx.loan.findUniqueOrThrow({
        where: { id: loan.id },
        include: { item: true, employee: true, client: true }
      });

      // 関連付けられている資産のステータスをAVAILABLEに戻す
      if (loan.itemId) {
        await tx.item.update({ where: { id: loan.itemId }, data: { status: ItemStatus.AVAILABLE } });
      }
      if (loan.riggingGearId) {
        await tx.riggingGear.update({
          where: { id: loan.riggingGearId },
          data: { status: RiggingStatus.AVAILABLE }
        });
      }
      if (loan.measuringInstrumentId) {
        await tx.measuringInstrument.update({
          where: { id: loan.measuringInstrumentId },
          data: { status: MeasuringInstrumentStatus.AVAILABLE }
        });
      }

      // Transactionレコードを作成（取消履歴を記録）
      await tx.transaction.create({
        data: {
          loanId: loan.id,
          action: TransactionAction.CANCEL,
          actorEmployeeId: loan.employeeId,
          performedByUserId: performedByUserId,
          clientId: resolvedClientId ?? loan.clientId,
          details: {
            itemSnapshot,
            employeeSnapshot,
            reason: '誤スキャンによる取消'
          }
        }
      });

      return loanResult;
    });

    logger.info(
      {
        loanId: updatedLoan.id,
        itemId: updatedLoan.itemId,
        employeeId: updatedLoan.employeeId,
        clientId: resolvedClientId ?? loan.clientId,
        cancelledAt: updatedLoan.cancelledAt,
      },
      'Loan cancelled successfully',
    );

    return updatedLoan as LoanWithRelations;
  }

  /**
   * Loanを削除する
   * 写真が関連付けられている場合は、写真ファイルも削除する
   */
  async delete(loanId: string): Promise<void> {
    logger.info({ loanId }, 'Loan delete request started');

    const loan = await prisma.loan.findUnique({
      where: { id: loanId },
      include: { item: true, employee: true }
    });

    if (!loan) {
      logger.warn({ loanId }, 'Loan not found for delete');
      throw new ApiError(404, '貸出レコードが見つかりません');
    }

    // 返却済みでない場合は削除できない
    if (!loan.returnedAt) {
      logger.warn({ loanId, returnedAt: loan.returnedAt }, 'Cannot delete active loan');
      throw new ApiError(400, '未返却の貸出記録は削除できません。先に返却してください。');
    }

    // 写真が関連付けられている場合は、写真ファイルも削除
    if (loan.photoUrl) {
      try {
        await PhotoStorage.deletePhoto(loan.photoUrl);
        logger.info({ loanId, photoUrl: loan.photoUrl }, 'Photo deleted successfully');
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        logger.error({ err, loanId, photoUrl: loan.photoUrl }, 'Photo deletion failed');
        // 写真の削除に失敗してもLoanの削除は続行する（ログに記録）
      }
    }

    // Loanを削除（Transactionも自動的に削除される）
    await prisma.loan.delete({
      where: { id: loanId }
    });

    logger.info({ loanId }, 'Loan deleted successfully');
  }

  private countActiveLoans(where: {
    itemId?: string;
    employeeId?: string;
    measuringInstrumentId?: string;
    riggingGearId?: string;
  }): Promise<number> {
    return prisma.loan.count({ where: { ...where, returnedAt: null, cancelledAt: null } });
  }

  /** 未返却かつ未取消の貸出記録件数（削除前チェック用） */
  countActiveLoansForItem(itemId: string): Promise<number> { return this.countActiveLoans({ itemId }); }
  countActiveLoansForEmployee(employeeId: string): Promise<number> { return this.countActiveLoans({ employeeId }); }
  countActiveLoansForMeasuringInstrument(measuringInstrumentId: string): Promise<number> { return this.countActiveLoans({ measuringInstrumentId }); }
  countActiveLoansForRiggingGear(riggingGearId: string): Promise<number> { return this.countActiveLoans({ riggingGearId }); }
}
