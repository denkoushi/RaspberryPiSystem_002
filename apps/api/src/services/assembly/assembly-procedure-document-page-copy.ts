import { randomUUID } from 'node:crypto';

import { ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX } from '@raspi-system/shared-types';

import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { shiftProcedurePageIndexes } from './assembly-procedure-document-page-index-rows.js';
import { hasProcedurePageTemplateReferences } from './assembly-procedure-document-page-references.js';
import { overlayToCreateDataFromRow } from './assembly-procedure-overlay.persistence.js';
import type { AssemblyProcedureDocumentRevisionRecord } from './assembly-procedure-document-revision.service.js';

type ProcedurePagesToCopy = Pick<AssemblyProcedureDocumentRevisionRecord, 'pages' | 'overlayElements' | 'procedureVideoLinks'>;

export async function copyProcedurePages(
  tx: Prisma.TransactionClient,
  documentId: string,
  source: ProcedurePagesToCopy,
  pageIndexes?: ReadonlyMap<number, number>
) {
  const destinationIndex = (pageIndex: number) => pageIndexes ? pageIndexes.get(pageIndex) : pageIndex;
  const pages = source.pages.flatMap(page => {
    const pageIndex = destinationIndex(page.pageIndex);
    return pageIndex === undefined ? [] : [{ documentId, pageIndex, imageRelativePath: page.imageRelativePath }];
  });
  await tx.assemblyProcedureDocumentPage.createMany({ data: pages });
  const overlays = source.overlayElements.flatMap(overlay => {
    const pageIndex = destinationIndex(overlay.pageIndex);
    return pageIndex === undefined ? [] : [{
      ...overlayToCreateDataFromRow(documentId, overlay),
      pageIndex,
      // Keep the text-erase marker so the patch still renders without padding.
      id: overlay.id.startsWith(ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX)
        ? `${ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX}${randomUUID()}`
        : randomUUID()
    }];
  });
  if (overlays.length) await tx.assemblyProcedureOverlayElement.createMany({ data: overlays });
  const links = (source.procedureVideoLinks ?? []).flatMap(link => {
    const pageIndex = destinationIndex(link.pageIndex);
    return pageIndex === undefined ? [] : [{
      assemblyProcedureDocumentId: documentId, pageIndex,
      videoId: link.videoId, sceneId: link.sceneId, sortOrder: link.sortOrder
    }];
  });
  if (links.length) await tx.procedureVideoLink.createMany({ data: links });
}

export async function shiftProcedurePages(
  tx: Prisma.TransactionClient, documentId: string, afterPageIndex: number, count: number, templateConflictMessage: string
) {
  if (await hasProcedurePageTemplateReferences(tx, documentId, { gte: afterPageIndex + 1 })) {
    throw new ApiError(409, templateConflictMessage);
  }
  // The page FK moves overlays with their page.
  await shiftProcedurePageIndexes(tx, documentId, afterPageIndex, count);
}
