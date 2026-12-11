import type { ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';
import { copyProcedurePagesWithPhotoBadges, procedurePhotoConfirmationSelect, saveProcedureOverlayPhotoBadges } from './assembly-procedure-photo-badges.js';
import { AssemblyProcedureDocumentEditLeaseService, type AssemblyProcedureEditActor } from './assembly-procedure-document-edit-lease.service.js';
import { procedureVideoLinksInclude } from './procedure-video.service.js';
import { procedureManualApprovalInclude } from './assembly-procedure-document-revision.serializer.js';

import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import {
  getAssemblyProcedureAssetGcService,
  type AssemblyProcedureAssetGcService
} from '../assembly-procedure-assets/index.js';
import {
  collectAssemblyProcedureAssetIds,
  findConflictingAssemblyProcedureAssetLease,
  type AssemblyProcedureAssetLease
} from './assembly-procedure-document-asset-lifecycle.js';
import {
  assemblyProcedureAssetUrl,
  serializeAssemblyProcedureDocumentRevision,
  serializeAssemblyProcedureOverlayElement,
  type AssemblyProcedureDocumentRevisionDto
} from './assembly-procedure-document-revision.serializer.js';
import {
  elementToCreateData,
  normalizeElement,
  overlayToCreateDataFromRow,
  type AssemblyProcedureOverlayElementInput
} from './assembly-procedure-overlay.persistence.js';
import { AssemblyTemplateAccessService } from './assembly-template-access.service.js';
import { resolveProcedureTextFeedback } from './procedure-text-feedback.js';
import { resolveProcedureCaptionFeedback } from './procedure-caption-feedback.js';
import { runAssemblyTransaction } from './assembly-transaction.js';
import { saveBlankProcedurePage } from './assembly-procedure-document-blank.service.js';
import { deleteProcedurePageRows } from './assembly-procedure-document-page-delete.js';
import { moveProcedurePageRows } from './assembly-procedure-document-page-move.js';
import { prepareReorientedProcedurePage, procedureEditConflict, updateReorientedProcedurePage } from './assembly-procedure-document-page-orientation.js';
import { AssemblyProcedureDocumentService } from './assembly-procedure-document.service.js';
import { copyProcedurePages, shiftProcedurePages } from './assembly-procedure-document-page-copy.js';

const revisionDocumentInclude = {
  pages: {
    orderBy: { pageIndex: 'asc' as const }
  },
  overlayElements: {
    orderBy: [
      { pageIndex: 'asc' as const },
      { zIndex: 'asc' as const },
      { createdAt: 'asc' as const }
    ],
    include: { asset: { include: { derivedFromAsset: true } }, photoProcessConfirmation: { select: procedurePhotoConfirmationSelect } }
  },
  ownedAssets: { include: { derivedFromAsset: true } },
  procedureVideoLinks: procedureVideoLinksInclude,
  procedureManualApprovals: procedureManualApprovalInclude,
  revisionMetadata: true
} satisfies Prisma.AssemblyProcedureDocumentInclude;

export type AssemblyProcedureDocumentRevisionRecord = Prisma.AssemblyProcedureDocumentGetPayload<{
  include: typeof revisionDocumentInclude;
}>;

export {
  assemblyProcedureAssetUrl,
  serializeAssemblyProcedureDocumentRevision,
  serializeAssemblyProcedureOverlayElement
};
export type { AssemblyProcedureDocumentRevisionDto };
export {
  elementToCreateData,
  normalizeElement,
  overlayToCreateDataFromRow
};
export type { AssemblyProcedureOverlayElementInput };

type RevisionDocumentLockRow = {
  id: string;
  status: 'DRAFT' | 'PUBLISHED';
  isActive: boolean;
  revisionRootId: string | null;
  revisionNumber: number | null;
  supersedesDocumentId: string | null;
  isRevisionHead: boolean | null;
  editVersion: number | null;
  sourceAssetId: string | null;
};

type PageInsertParams = AssemblyProcedureEditActor & {
  documentId: string;
  expectedEditVersion: number;
  accessPassword?: string;
  afterPageIndex?: number;
};

export class AssemblyProcedureDocumentRevisionService {
  constructor(
    private readonly accessService = new AssemblyTemplateAccessService(),
    private readonly assetGc: AssemblyProcedureAssetGcService = getAssemblyProcedureAssetGcService()
  ) {}

  private async collectAssets(candidateAssetIds: readonly string[]): Promise<void> {
    if (candidateAssetIds.length === 0) return;
    try {
      // These candidates were detached by the just-committed save/discard.
      // The GC still rechecks references and active-DRAFT ownership in SQL,
      // so an exact post-transaction candidate set can be collected now.
      await this.assetGc.collect({ candidateAssetIds, minAgeMs: 0 });
    } catch (error) {
      // Asset cleanup is deliberately best-effort. Overlay persistence has
      // already committed and must not become unavailable because a storage
      // or maintenance connection is temporarily down.
      logger.warn(
        { err: error, candidateAssetIds },
        'assembly_procedure_asset_gc_after_overlay_save_failed'
      );
    }
  }

  async getById(id: string): Promise<AssemblyProcedureDocumentRevisionRecord | null> {
    return prisma.assemblyProcedureDocument.findUnique({
      where: { id },
      include: revisionDocumentInclude
    });
  }

  async listHistory(sourceId: string): Promise<AssemblyProcedureDocumentRevisionRecord[]> {
    const source = await prisma.assemblyProcedureDocument.findUnique({
      where: { id: sourceId },
      select: { id: true, revisionMetadata: true }
    });
    if (!source) throw new ApiError(404, '手順書が見つかりません');
    const rootId = source.revisionMetadata?.revisionRootId ?? source.id;
    return prisma.assemblyProcedureDocument.findMany({
      where: {
        OR: [
          { id: rootId },
          { revisionMetadata: { is: { revisionRootId: rootId } } }
        ]
      },
      include: revisionDocumentInclude,
      orderBy: [{ createdAt: 'asc' }]
    });
  }

  async createRevision(sourceId: string): Promise<AssemblyProcedureDocumentRevisionRecord> {
    return runAssemblyTransaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<RevisionDocumentLockRow>>`
        SELECT d."id", d."status", d."isActive", r."revisionRootId", r."revisionNumber",
               r."supersedesDocumentId", r."isRevisionHead", r."editVersion", r."sourceAssetId"
        FROM "AssemblyProcedureDocument" d
        LEFT JOIN "AssemblyProcedureDocumentRevision" r ON r."documentId" = d."id"
        WHERE d."id" = ${sourceId}
        FOR UPDATE OF d
      `;
      const source = locked[0];
      if (!source) throw new ApiError(404, '手順書が見つかりません');
      const hasMetadata = source.revisionRootId !== null;
      const isRevisionHead = source.isRevisionHead ?? true;
      const revisionNumber = source.revisionNumber ?? 1;
      if (!source.isActive || !isRevisionHead) {
        throw new ApiError(409, '最新版ではない手順書からは改版できません');
      }
      const sourceRecord = await tx.assemblyProcedureDocument.findUnique({
        where: { id: source.id },
        include: revisionDocumentInclude
      });
      if (!sourceRecord) throw new ApiError(404, '手順書が見つかりません');
      const rootId = source.revisionRootId ?? source.id;
      if (source.status === 'DRAFT') {
        // A draft is already the editable head. Legacy rows receive their
        // sidecar lazily so subsequent overlay edits have stable metadata.
        if (!hasMetadata) {
          await tx.assemblyProcedureDocumentRevision.create({
            data: {
              documentId: source.id,
              revisionRootId: rootId,
              revisionNumber: 1,
              isRevisionHead: true,
              editVersion: 0
            }
          });
        }
        const result = await tx.assemblyProcedureDocument.findUnique({
          where: { id: source.id },
          include: revisionDocumentInclude
        });
        if (!result) throw new ApiError(500, '改版手順書を取得できませんでした');
        return result;
      }
      if (!hasMetadata) {
        // Legacy published rows are represented as the superseded baseline.
        await tx.assemblyProcedureDocumentRevision.create({
          data: {
            documentId: source.id,
            revisionRootId: rootId,
            revisionNumber: 1,
            isRevisionHead: false,
            editVersion: 0
          }
        });
      }
      if (hasMetadata) {
        // The partial unique head index is checked per statement, so vacate
        // the old head before inserting the replacement revision.
        await tx.assemblyProcedureDocumentRevision.update({
          where: { documentId: source.id },
          data: { isRevisionHead: false }
        });
      }
      const max = await tx.assemblyProcedureDocumentRevision.aggregate({
        where: { revisionRootId: rootId },
        _max: { revisionNumber: true }
      });
      const nextRevisionNumber = Math.max(revisionNumber, max._max.revisionNumber ?? 1) + 1;
      const created = await tx.assemblyProcedureDocument.create({
        data: {
          name: sourceRecord.name,
          photoProcessShootingTarget: sourceRecord.photoProcessShootingTarget,
          imageRelativePath: sourceRecord.imageRelativePath,
          status: 'DRAFT',
          publishedAt: null,
          isActive: true
        }
      });
      await tx.assemblyProcedureDocumentRevision.create({
        data: {
          documentId: created.id,
          revisionRootId: rootId,
          revisionNumber: nextRevisionNumber,
          supersedesDocumentId: source.id,
          isRevisionHead: true,
          editVersion: 0,
          sourceAssetId: source.sourceAssetId
        }
      });
      await copyProcedurePages(tx, created.id, sourceRecord);
      const result = await tx.assemblyProcedureDocument.findUnique({
        where: { id: created.id },
        include: revisionDocumentInclude
      });
      if (!result) throw new ApiError(500, '改版手順書を取得できませんでした');
      return result;
    });
  }

  async addBlankPage(params: PageInsertParams) {
    if (!Number.isInteger(params.expectedEditVersion) || params.expectedEditVersion < 0) {
      throw new ApiError(400, 'expectedEditVersionが不正です');
    }
    if (params.afterPageIndex !== undefined && (!Number.isInteger(params.afterPageIndex) || params.afterPageIndex < 0)) {
      throw new ApiError(400, '挿入先のページが不正です');
    }
    let imageRelativePath: string | undefined;
    try {
      return await runAssemblyTransaction(async (tx) => {
        const doc = await this.lockEditableDocument(tx, params);
        const last = await tx.assemblyProcedureDocumentPage.aggregate({ where: { documentId: doc.id }, _max: { pageIndex: true } });
        let referenceImagePath: string | undefined;
        if (params.afterPageIndex !== undefined) {
          const afterPageIndex = params.afterPageIndex;
          const target = await tx.assemblyProcedureDocumentPage.findUnique({ where: { documentId_pageIndex: { documentId: doc.id, pageIndex: afterPageIndex } } });
          if (!target) throw new ApiError(400, '挿入先のページが存在しません');
          referenceImagePath = target.imageRelativePath;
          await shiftProcedurePages(tx, doc.id, afterPageIndex, 1, '後ろのページがテンプレートで使われているため、ページを分けられません');
        }
        const page = await saveBlankProcedurePage(referenceImagePath);
        imageRelativePath = page.relativeUrl;
        await tx.assemblyProcedureDocumentPage.create({ data: { documentId: doc.id, pageIndex: (params.afterPageIndex ?? last._max.pageIndex ?? -1) + 1, imageRelativePath } });
        await tx.assemblyProcedureDocumentRevision.update({ where: { documentId: doc.id }, data: { editVersion: { increment: 1 } } });
        const result = await tx.assemblyProcedureDocument.findUnique({ where: { id: doc.id }, include: revisionDocumentInclude });
        if (!result) throw new ApiError(500, 'ページ追加後の手順書を取得できませんでした');
        return result;
      });
    } catch (error) {
      if (imageRelativePath) await AssemblyProcedureImageStorage.deleteImage(imageRelativePath);
      throw error;
    }
  }

  private async lockEditableDocument(tx: Prisma.TransactionClient, params: PageInsertParams, sourceDocumentId = params.documentId) {
    // Lock both documents in the same order for reciprocal imports. Holding the
    // source row keeps page edits and image cleanup from racing the copy.
    const locked = await tx.$queryRaw<Array<Pick<RevisionDocumentLockRow, 'id' | 'status' | 'isActive'>>>`
      SELECT d."id", d."status", d."isActive"
      FROM "AssemblyProcedureDocument" d
      WHERE d."id" IN (${params.documentId}, ${sourceDocumentId})
      ORDER BY d."id"
      FOR UPDATE OF d
    `;
    const doc = await this.assertEditableRevision(tx, params, locked.find(row => row.id === params.documentId));
    if (!locked.some(row => row.id === sourceDocumentId)) throw new ApiError(404, 'コピー元の手順書が見つかりません');
    return doc;
  }

  private async assertEditableRevision(tx: Prisma.TransactionClient, params: PageInsertParams, doc: Pick<RevisionDocumentLockRow, 'id' | 'status' | 'isActive'> | null | undefined) {
    if (!doc) throw new ApiError(404, '手順書が見つかりません');
    await new AssemblyProcedureDocumentEditLeaseService().assertCanWrite(params.documentId, params.holderKey ?? null, tx, params.holderToken ?? null);
    // Read the sidecar after obtaining the row lock so waiting mutations see
    // the committed editVersion even when the document row did not change.
    const revision = await tx.assemblyProcedureDocumentRevision.findUnique({
      where: { documentId: doc.id }, select: { isRevisionHead: true, editVersion: true }
    });
    if (!revision || !revision.isRevisionHead || !doc.isActive || doc.status !== 'DRAFT') {
      throw new ApiError(409, '公開済みまたは旧版の手順書はoverlay編集できません');
    }
    if (revision.editVersion !== params.expectedEditVersion) throw procedureEditConflict(revision.editVersion);
    return doc;
  }

  async importPages(params: PageInsertParams & { sourceDocumentId: string; sourcePageIndexes: number[] }) {
    if (!Number.isInteger(params.expectedEditVersion) || params.expectedEditVersion < 0) {
      throw new ApiError(400, 'expectedEditVersionが不正です');
    }
    if (params.sourceDocumentId === params.documentId) throw new ApiError(400, '同じ手順書からはページを取り込めません');
    const { sourcePageIndexes } = params;
    if (!sourcePageIndexes.length || sourcePageIndexes.some(index => !Number.isInteger(index) || index < 0)
      || new Set(sourcePageIndexes).size !== sourcePageIndexes.length) {
      throw new ApiError(400, '取り込むページが不正です');
    }
    const afterPageIndex = params.afterPageIndex ?? -1;
    if (!Number.isInteger(afterPageIndex) || afterPageIndex < -1) throw new ApiError(400, '挿入先のページが不正です');

    return runAssemblyTransaction(async tx => {
      const doc = await this.lockEditableDocument(tx, params, params.sourceDocumentId);
      if (afterPageIndex >= 0 && !await tx.assemblyProcedureDocumentPage.findUnique({
        where: { documentId_pageIndex: { documentId: doc.id, pageIndex: afterPageIndex } }
      })) throw new ApiError(400, '挿入先のページが存在しません');

      const source = await tx.assemblyProcedureDocument.findUnique({
        where: { id: params.sourceDocumentId },
        include: revisionDocumentInclude
      });
      if (!source) throw new ApiError(404, 'コピー元の手順書が見つかりません');
      const sourcePages = new Map(source.pages.map(page => [page.pageIndex, page]));
      if (sourcePageIndexes.some(index => !sourcePages.has(index))) throw new ApiError(400, '取り込むページが存在しません');

      await shiftProcedurePages(tx, doc.id, afterPageIndex, sourcePageIndexes.length, '後ろのページがテンプレートで使われているため、ページを差し込めません');
      const pageIndexes = new Map(sourcePageIndexes.map((index, offset) => [index, afterPageIndex + 1 + offset]));
      await copyProcedurePagesWithPhotoBadges(tx, doc.id, source, pageIndexes);
      if (afterPageIndex === -1) {
        await tx.assemblyProcedureDocument.update({
          where: { id: doc.id }, data: { imageRelativePath: sourcePages.get(sourcePageIndexes[0])!.imageRelativePath }
        });
      }
      await tx.assemblyProcedureDocumentRevision.update({ where: { documentId: doc.id }, data: { editVersion: { increment: 1 } } });
      const result = await tx.assemblyProcedureDocument.findUnique({ where: { id: doc.id }, include: revisionDocumentInclude });
      if (!result) throw new ApiError(500, 'ページ取り込み後の手順書を取得できませんでした');
      return result;
    });
  }

  async deletePage(params: AssemblyProcedureEditActor & { documentId: string; pageIndex: number; expectedEditVersion: number; accessPassword?: string }): Promise<AssemblyProcedureDocumentRevisionRecord> {
    if (!Number.isInteger(params.expectedEditVersion) || params.expectedEditVersion < 0) {
      throw new ApiError(400, 'expectedEditVersionが不正です');
    }
    if (!Number.isInteger(params.pageIndex) || params.pageIndex < 0) {
      throw new ApiError(400, '削除するページが不正です');
    }
    let removedAssetIds: string[] = [];
    const result = await runAssemblyTransaction(async (tx) => {
      const doc = await this.lockEditableDocument(tx, params);
      removedAssetIds = await deleteProcedurePageRows(tx, doc.id, params.pageIndex);
      await tx.assemblyProcedureDocumentRevision.update({ where: { documentId: doc.id }, data: { editVersion: { increment: 1 } } });
      const result = await tx.assemblyProcedureDocument.findUnique({ where: { id: doc.id }, include: revisionDocumentInclude });
      if (!result) throw new ApiError(500, 'ページ削除後の手順書を取得できませんでした');
      return result;
    });
    await this.collectAssets(removedAssetIds);
    return result;
  }

  async movePage(params: PageInsertParams & { pageIndex: number; toPageIndex: number }): Promise<AssemblyProcedureDocumentRevisionRecord> {
    if (!Number.isInteger(params.expectedEditVersion) || params.expectedEditVersion < 0) {
      throw new ApiError(400, 'expectedEditVersionが不正です');
    }
    const { pageIndex, toPageIndex } = params;
    if ([pageIndex, toPageIndex].some(index => !Number.isInteger(index) || index < 0)) {
      throw new ApiError(400, '並べ替えるページが不正です');
    }
    return runAssemblyTransaction(async tx => {
      const doc = await this.lockEditableDocument(tx, params);
      if (await moveProcedurePageRows(tx, doc.id, pageIndex, toPageIndex)) {
        await tx.assemblyProcedureDocumentRevision.update({ where: { documentId: doc.id }, data: { editVersion: { increment: 1 } } });
      }
      const result = await tx.assemblyProcedureDocument.findUnique({ where: { id: doc.id }, include: revisionDocumentInclude });
      if (!result) throw new ApiError(500, 'ページ並べ替え後の手順書を取得できませんでした');
      return result;
    });
  }

  async togglePageOrientation(params: PageInsertParams & { pageIndex: number }) {
    const { documentId, pageIndex, expectedEditVersion } = params;
    if (![expectedEditVersion, pageIndex].every(n => Number.isInteger(n) && n >= 0)) throw new ApiError(400, '切り替えるページが不正です');
    await this.assertEditableRevision(prisma, params, await prisma.assemblyProcedureDocument.findUnique({
      where: { id: documentId }, select: { id: true, status: true, isActive: true }
    }));
    const nextPage = await prepareReorientedProcedurePage(documentId, pageIndex, expectedEditVersion);
    const documents = new AssemblyProcedureDocumentService(this.assetGc);
    const cleanup = (imageRelativePath: string) => documents.deleteImageIfUnused(imageRelativePath).catch(err => logger.warn({ err, documentId, imageRelativePath }, 'assembly_procedure_document_image_delete_failed'));
    const result = await runAssemblyTransaction(async tx => {
      await this.lockEditableDocument(tx, params);
      await updateReorientedProcedurePage(tx, documentId, pageIndex, nextPage, expectedEditVersion);
      await tx.assemblyProcedureDocumentRevision.update({ where: { documentId }, data: { editVersion: { increment: 1 } } });
      const document = await tx.assemblyProcedureDocument.findUnique({ where: { id: documentId }, include: revisionDocumentInclude });
      if (!document) throw new ApiError(500, '台紙切替後の手順書を取得できませんでした');
      return { document, from: nextPage.from, to: nextPage.to };
    }).catch(async error => {
      await cleanup(nextPage.imageRelativePath);
      throw error;
    });
    await cleanup(nextPage.oldPath);
    return result;
  }

  async saveOverlays(params: AssemblyProcedureEditActor & {
    documentId: string;
    expectedEditVersion: number;
    elements: AssemblyProcedureOverlayElementInput[];
    shootingTarget?: ProcedurePhotoShootingTarget;
    appliedCaptionElementIds?: string[];
    accessPassword?: string;
  }): Promise<AssemblyProcedureDocumentRevisionRecord> {
    if (!Number.isInteger(params.expectedEditVersion) || params.expectedEditVersion < 0) {
      throw new ApiError(400, 'expectedEditVersionが不正です');
    }
    const normalized = params.elements.map((element, index) => normalizeElement(element, index));
    const ids = new Set<string>();
    for (const element of normalized) {
      if (ids.has(element.id)) throw new ApiError(400, 'overlay IDが重複しています');
      ids.add(element.id);
    }
    let replacedAssetIds: string[] = [];
    const result = await runAssemblyTransaction(async (tx) => {
      const doc = await this.lockEditableDocument(tx, params);
      const pages = await tx.assemblyProcedureDocumentPage.findMany({
        where: { documentId: doc.id },
        select: { pageIndex: true }
      });
      const pageIndexes = new Set(pages.map((page) => page.pageIndex));
      for (const element of normalized) {
        if (!pageIndexes.has(element.pageIndex)) {
          throw new ApiError(400, `overlay ${element.id}のページが存在しません`);
        }
      }
      const imageAssetIds = normalized
        .filter((element): element is Extract<typeof element, { kind: 'IMAGE' }> => element.kind === 'IMAGE')
        .map((element) => element.assetId);
      const originalAssetIds: string[] = [];
      const assets = imageAssetIds.length ? await tx.assemblyProcedureAsset.findMany({
        where: { id: { in: [...new Set(imageAssetIds)] }, kind: 'OVERLAY_IMAGE' },
        select: { id: true, sha256: true, contentType: true, derivedFromAsset: { select: { sha256: true } }, derivedFromAssetId: true,
          ownerDocumentId: true, ownerDocument: { select: { id: true, status: true, isActive: true } } }
      }) : [];
      if (imageAssetIds.length > 0) {
        if (assets.length !== new Set(imageAssetIds).size) {
          throw new ApiError(400, 'overlay画像assetが存在しません');
        }
        for (const { derivedFromAssetId } of assets) {
          if (derivedFromAssetId) originalAssetIds.push(derivedFromAssetId);
        }
        const conflictingLease = findConflictingAssemblyProcedureAssetLease(
          doc.id,
          assets as AssemblyProcedureAssetLease[]
        );
        if (conflictingLease) {
          throw new ApiError(
            409,
            '別のアクティブな改版下書きが保持しているoverlay画像は使用できません',
            { assetId: conflictingLease.id },
            'ASSEMBLY_PROCEDURE_ASSET_LEASE_CONFLICT'
          );
        }
      }
      const { previousElements, confirmations } = await saveProcedureOverlayPhotoBadges(tx, {
        documentId: doc.id, elements: normalized, assets, shootingTarget: params.shootingTarget,
        clientDeviceId: params.clientDeviceId ?? params.holderKey ?? 'procedure-editor',
      });
      replacedAssetIds = [...new Set(
        previousElements
          // Leave the detached variant to scheduled GC so it remains available to editor history.
          .filter(({ asset }) => !asset?.derivedFromAssetId || !imageAssetIds.includes(asset.derivedFromAssetId))
          .map((element) => element.assetId)
          .filter((assetId): assetId is string => assetId != null)
      )];
      await tx.assemblyProcedureOverlayElement.deleteMany({ where: { documentId: doc.id } });
      if (normalized.length > 0) {
        await tx.assemblyProcedureOverlayElement.createMany({
          data: normalized.map(element => ({
            ...elementToCreateData(doc.id, element), photoProcessConfirmationId: confirmations.get(element.id),
          }))
        });
      }
      if (imageAssetIds.length > 0) {
        await tx.assemblyProcedureAsset.updateMany({
          where: { id: { in: [...new Set(imageAssetIds)] }, kind: 'OVERLAY_IMAGE' },
          data: { ownerDocumentId: null }
        });
      }
      if (originalAssetIds.length > 0) {
        // A photo sharpened before its first save also becomes shareable through its derivative.
        await tx.assemblyProcedureAsset.updateMany({
          where: { id: { in: originalAssetIds }, ownerDocumentId: doc.id },
          data: { ownerDocumentId: null }
        });
      }
      await tx.assemblyProcedureDocumentRevision.update({
        where: { documentId: doc.id },
        data: { editVersion: { increment: 1 } }
      });
      const result = await tx.assemblyProcedureDocument.findUnique({
        where: { id: doc.id },
        include: revisionDocumentInclude
      });
      if (!result) throw new ApiError(500, 'overlay保存後の手順書を取得できませんでした');
      return result;
    });
    // Outside the overlay transaction: feedback failure must never roll back a save.
    try {
      const feedback = await prisma.assemblyProcedureCaptionFeedback.findMany({ where: { documentId: params.documentId } });
      const byId = new Map(normalized.map(element => [element.id, element]));
      const applied = new Set(params.appliedCaptionElementIds ?? []);
      for (const row of feedback) {
        const change = resolveProcedureCaptionFeedback(row, byId.get(row.elementId), applied.has(row.elementId));
        if (change) await prisma.assemblyProcedureCaptionFeedback.update({ where: { id: row.id }, data: { ...change, resolvedAt: new Date() } });
      }
    } catch (error) {
      logger.warn({ err: error, documentId: params.documentId }, 'assembly_procedure_caption_feedback_save_failed');
    }
    try {
      const feedback = await prisma.assemblyProcedureTextFeedback.findMany({
        where: { documentId: params.documentId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }]
      });
      const byId = new Map(normalized.map(element => [element.id, element]));
      const seen = new Set<string>();
      for (const row of feedback) {
        // Resolve the latest proposal per element and source, so a later dictation does not strand an earlier layout row.
        const key = `${row.source}:${row.elementId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const change = resolveProcedureTextFeedback(row, byId.get(row.elementId));
        if (change) await prisma.assemblyProcedureTextFeedback.update({ where: { id: row.id }, data: { ...change, resolvedAt: new Date() } });
      }
    } catch (error) {
      logger.warn({ err: error, documentId: params.documentId }, 'assembly_procedure_text_feedback_save_failed');
    }
    await this.collectAssets(replacedAssetIds);
    return result;
  }

  async discardRevision(params: AssemblyProcedureEditActor & {
    documentId: string;
    accessPassword?: string;
    expectedEditVersion?: number;
  }): Promise<AssemblyProcedureDocumentRevisionRecord> {
    let discardedPagePaths: string[] = [];
    let discardedAssetIds: string[] = [];
    const result = await runAssemblyTransaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<RevisionDocumentLockRow>>`
        SELECT d."id", d."status", d."isActive", r."revisionRootId", r."revisionNumber",
               r."supersedesDocumentId", r."isRevisionHead", r."editVersion", r."sourceAssetId"
        FROM "AssemblyProcedureDocument" d
        LEFT JOIN "AssemblyProcedureDocumentRevision" r ON r."documentId" = d."id"
        WHERE d."id" = ${params.documentId}
        FOR UPDATE OF d
      `;
      const doc = locked[0];
      if (!doc) throw new ApiError(404, '手順書が見つかりません');
      await new AssemblyProcedureDocumentEditLeaseService().assertCanWrite(params.documentId, params.holderKey ?? null, tx, params.holderToken ?? null);
      if (!doc.revisionRootId || !doc.isRevisionHead || doc.status !== 'DRAFT') {
        throw new ApiError(409, '最新版の改版下書きだけ破棄できます');
      }
      if (!doc.supersedesDocumentId) {
        throw new ApiError(409, 'ルート文書は破棄できません');
      }
      const previousDocumentId = doc.supersedesDocumentId;
      if (params.expectedEditVersion != null && params.expectedEditVersion !== doc.editVersion) {
        throw new ApiError(409, '手順書overlayが他の編集で更新されています', { currentEditVersion: doc.editVersion }, 'ASSEMBLY_PROCEDURE_EDIT_CONFLICT');
      }
      const discarded = await tx.assemblyProcedureDocument.findUnique({
        where: { id: doc.id },
        select: {
          pages: { select: { imageRelativePath: true } },
          overlayElements: { where: { kind: 'IMAGE' }, select: { assetId: true } },
          ownedAssets: { select: { id: true } }
        }
      });
      discardedPagePaths = [...new Set(discarded?.pages.map((page) => page.imageRelativePath) ?? [])];
      discardedAssetIds = collectAssemblyProcedureAssetIds({
        sourceAssetId: doc.sourceAssetId,
        overlayAssetIds: discarded?.overlayElements.map((element) => element.assetId),
        ownedAssetIds: discarded?.ownedAssets.map((asset) => asset.id)
      });
      await tx.assemblyProcedureDocumentRevision.update({
        where: { documentId: doc.id },
        data: { isRevisionHead: false }
      });
      await tx.assemblyProcedureDocumentRevision.update({
        where: { documentId: previousDocumentId },
        data: { isRevisionHead: true }
      });
      // Explicitly discard the draft attachments; published-version links remain.
      await tx.procedureVideoLink.deleteMany({ where: { assemblyProcedureDocumentId: doc.id } });
      try {
        // A discarded DRAFT is not a published history node. Removing it
        // clears its overlay/page references and makes abandoned assets
        // eligible for the bounded GC without touching the previous version.
        await tx.assemblyProcedureDocument.delete({ where: { id: doc.id } });
      } catch (error) {
        logger.warn({ err: error, documentId: doc.id }, 'assembly_procedure_revision_discard_delete_failed');
        throw new ApiError(
          409,
          '参照中の改版下書きは破棄できません',
          undefined,
          'ASSEMBLY_PROCEDURE_REVISION_IN_USE'
        );
      }
      const previous = await tx.assemblyProcedureDocument.findUnique({
        where: { id: previousDocumentId },
        include: revisionDocumentInclude
      });
      if (!previous) throw new ApiError(500, '改版破棄後の直前版を取得できませんでした');
      return previous;
    });
    await this.collectAssets(discardedAssetIds);
    for (const imageRelativePath of discardedPagePaths) {
      try {
        const [documentCount, pageCount] = await Promise.all([
          prisma.assemblyProcedureDocument.count({ where: { imageRelativePath } }),
          prisma.assemblyProcedureDocumentPage.count({ where: { imageRelativePath } })
        ]);
        if (documentCount === 0 && pageCount === 0) {
          await AssemblyProcedureImageStorage.deleteImage(imageRelativePath);
        }
      } catch (error) {
        logger.warn({ err: error, imageRelativePath }, 'assembly_procedure_revision_discard_image_cleanup_failed');
      }
    }
    return result;
  }
}
