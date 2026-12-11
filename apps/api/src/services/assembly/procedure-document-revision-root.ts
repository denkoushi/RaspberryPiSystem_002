import type { Prisma } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';

type RevisionRootClient = Pick<Prisma.TransactionClient, 'assemblyProcedureDocumentRevision'>;

/** 文書 ID から改版の根の ID を引く。改版の記録が無い文書は自分自身が根になる。 */
export async function resolveRevisionRootIds(
  documentIds: readonly string[],
  client: RevisionRootClient = prisma
): Promise<Map<string, string>> {
  const ids = [...new Set(documentIds)];
  const revisions = ids.length ? await client.assemblyProcedureDocumentRevision.findMany({
    where: { documentId: { in: ids } },
    select: { documentId: true, revisionRootId: true }
  }) : [];
  const roots = new Map(revisions.map(revision => [revision.documentId, revision.revisionRootId]));
  return new Map(ids.map(id => [id, roots.get(id) ?? id]));
}
