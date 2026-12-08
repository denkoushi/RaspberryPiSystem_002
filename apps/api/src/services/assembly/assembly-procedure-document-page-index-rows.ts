import type { Prisma } from '@prisma/client';

// Every row keyed by a procedure page index. Overlays follow their page through the composite FK cascade.

/** Highest page index held by a non-page row; feedback rows can outlive their page. 0 when there are none. */
export async function highestProcedureRowPageIndex(tx: Prisma.TransactionClient, documentId: string): Promise<number> {
  const [links, captions, text] = await Promise.all([
    tx.procedureVideoLink.aggregate({ where: { assemblyProcedureDocumentId: documentId }, _max: { pageIndex: true } }),
    tx.assemblyProcedureCaptionFeedback.aggregate({ where: { documentId }, _max: { pageIndex: true } }),
    tx.assemblyProcedureTextFeedback.aggregate({ where: { documentId }, _max: { pageIndex: true } })
  ]);
  return Math.max(links._max.pageIndex ?? 0, captions._max.pageIndex ?? 0, text._max.pageIndex ?? 0);
}

/** Moves one page index to another across every page-indexed row. */
export async function setProcedurePageIndex(tx: Prisma.TransactionClient, documentId: string, pageIndex: number, nextIndex: number) {
  const where = { documentId, pageIndex };
  const data = { pageIndex: nextIndex };
  await tx.assemblyProcedureDocumentPage.update({ where: { documentId_pageIndex: where }, data });
  await tx.procedureVideoLink.updateMany({ where: { assemblyProcedureDocumentId: documentId, pageIndex }, data });
  await tx.assemblyProcedureCaptionFeedback.updateMany({ where, data });
  await tx.assemblyProcedureTextFeedback.updateMany({ where, data });
}

/** Adds delta to every page index after afterPageIndex. Feedback rows shift even when their page no longer exists. */
export async function shiftProcedurePageIndexes(tx: Prisma.TransactionClient, documentId: string, afterPageIndex: number, delta: number) {
  const later = { gt: afterPageIndex };
  // Update toward the free end first to avoid unique-index collisions.
  const order = delta > 0 ? 'desc' as const : 'asc' as const;
  const pages = await tx.assemblyProcedureDocumentPage.findMany({ where: { documentId, pageIndex: later }, orderBy: { pageIndex: order } });
  for (const page of pages) {
    await tx.assemblyProcedureDocumentPage.update({ where: { documentId_pageIndex: { documentId, pageIndex: page.pageIndex } }, data: { pageIndex: page.pageIndex + delta } });
  }
  const links = await tx.procedureVideoLink.findMany({ where: { assemblyProcedureDocumentId: documentId, pageIndex: later }, orderBy: { pageIndex: order } });
  for (const link of links) {
    await tx.procedureVideoLink.update({ where: { id: link.id }, data: { pageIndex: link.pageIndex + delta } });
  }
  const feedbackUpdate = { where: { documentId, pageIndex: later }, data: { pageIndex: { increment: delta } } };
  await tx.assemblyProcedureCaptionFeedback.updateMany(feedbackUpdate);
  await tx.assemblyProcedureTextFeedback.updateMany(feedbackUpdate);
}
