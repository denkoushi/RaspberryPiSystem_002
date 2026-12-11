import { Prisma } from '@prisma/client';

import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import { ApiError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { prisma } from '../../lib/prisma.js';
import { normalizeWorkInstructionGroupKey, type WorkInstructionGroupKey } from '../work-instructions/domain/normalization.js';

import { AssemblyProcedureDocumentAssetsService } from './assembly-procedure-document-assets.service.js';
import { saveBlankProcedurePage } from './assembly-procedure-document-blank.service.js';
import { AssemblyProcedureDocumentEditLeaseService } from './assembly-procedure-document-edit-lease.service.js';
import { AssemblyProcedureDocumentRevisionService } from './assembly-procedure-document-revision.service.js';
import { AssemblyProcedureDocumentService } from './assembly-procedure-document.service.js';
import type { AssemblyProcedureOverlayElementInput } from './assembly-procedure-overlay.persistence.js';
import { PhotoProcessAnnotationService } from './photo-process-annotation.service.js';
import { PhotoProcessBadgeService } from './photo-process-badge.service.js';
import { assemblePhotoProcessProcedure, photoProcessProcedureCaption } from './photo-process-procedure.js';

const pendingDrafts = new Map<string, Promise<{ documentId: string }>>();

export class PhotoProcessProcedureService {
  constructor(private readonly annotations = new PhotoProcessAnnotationService()) {}

  async createDraftDocument(rawPartNumber: string, rawShootingTarget: string, actor: { holderKey: string; holderLabel: string }) {
    const group = normalizeWorkInstructionGroupKey(rawPartNumber, rawShootingTarget);
    if (!group) throw new ApiError(400, '品番と撮影対象が必要です');
    const key = JSON.stringify([group.partNumber, group.shootingTarget]);
    const pending = pendingDrafts.get(key);
    if (pending) return pending;
    const job = this.findOrCreateDraftDocument(group, actor).finally(() => {
      pendingDrafts.delete(key);
    });
    pendingDrafts.set(key, job);
    return job;
  }

  private async findOrCreateDraftDocument(group: WorkInstructionGroupKey, actor: { holderKey: string; holderLabel: string }) {
    const { partNumber, shootingTarget } = group;
    // Deleting a document cascades to its draft record.
    const lookup = { where: { partNumber_shootingTarget: group }, select: { documentId: true } } as const;
    const existing = await prisma.photoProcessProcedureDraft.findUnique(lookup);
    if (existing) return existing;

    const [draft, badges] = await Promise.all([
      this.annotations.readDraft(partNumber, shootingTarget), new PhotoProcessBadgeService().list(),
    ]);
    const { steps, pages } = assemblePhotoProcessProcedure(draft.photos, badges);
    if (!steps.length) throw new ApiError(409, '確定済みの写真がありません');

    const mimeTypes = new Map(draft.photos.map(({ sha256, mimeType }) => [sha256, mimeType]));
    const documents = new AssemblyProcedureDocumentService();
    const assets = new AssemblyProcedureDocumentAssetsService();
    const leases = new AssemblyProcedureDocumentEditLeaseService();
    const blankPages: Array<{ imageRelativePath: string }> = [];
    let documentId: string | undefined;
    let holderToken: string | undefined;
    try {
      for (let page = 0; page < pages.length; page++) {
        const blank = await saveBlankProcedurePage();
        blankPages.push({ imageRelativePath: blank.relativeUrl });
      }
      const document = await documents.create({ name: `${partNumber} ${shootingTarget} 写真の工程(下書き)`, pages: blankPages });
      documentId = document.id;
      ({ holderToken } = await leases.acquire(documentId, actor));
      const editor = { documentId, holderKey: actor.holderKey, holderToken };
      const elements: AssemblyProcedureOverlayElementInput[] = [];
      for (const [pageIndex, page] of pages.entries()) {
        for (const [index, step] of page.entries()) {
          const bytes = await this.annotations.readRetainedImage(step.sha256);
          const contentType = mimeTypes.get(step.sha256);
          if (!bytes || !contentType) throw new ApiError(409, '確定済みの写真を取得できません');
          const { assetId } = await assets.uploadOverlayImage({ ...editor, bytes, contentType });

          // Coordinates are fractions of the blank A4 page, with one caption per cell.
          const xRatio = index % 2 === 0 ? 0.05 : 0.52;
          const yRatio = index < 2 ? 0.05 : 0.52;
          const widthRatio = 0.43;
          elements.push({
            kind: 'IMAGE', assetId, pageIndex, zIndex: index * 2, objectFit: 'contain',
            bbox: { xRatio, yRatio, widthRatio, heightRatio: 0.31 },
          });
          const text = photoProcessProcedureCaption(step);
          if (text) {
            elements.push({
              kind: 'TEXT', text, pageIndex, zIndex: index * 2 + 1,
              bbox: { xRatio, yRatio: yRatio + 0.32, widthRatio, heightRatio: 0.11 },
              style: { fontSizeRatio: 0.02 },
            });
          }
        }
      }
      await new AssemblyProcedureDocumentRevisionService().saveOverlays({
        ...editor, expectedEditVersion: 0, elements,
      });
      await prisma.photoProcessProcedureDraft.create({ data: { ...group, documentId, steps } });
      return { documentId };
    } catch (error) {
      if (documentId) {
        try {
          await documents.deleteIfUnused(documentId, { holderKey: actor.holderKey, holderToken });
        } catch (cleanupError) {
          logger.warn({ err: cleanupError, documentId }, 'photo_process_procedure_cleanup_failed');
        }
      } else {
        await Promise.all(blankPages.map(({ imageRelativePath }) => AssemblyProcedureImageStorage.deleteImage(imageRelativePath)));
      }
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const concurrent = await prisma.photoProcessProcedureDraft.findUnique(lookup);
        if (concurrent) return concurrent;
      }
      throw error;
    } finally {
      if (documentId && holderToken) {
        await leases.release(documentId, actor.holderKey, holderToken).catch((err) => {
          logger.warn({ err, documentId }, 'photo_process_procedure_lease_release_failed');
        });
      }
    }
  }
}
