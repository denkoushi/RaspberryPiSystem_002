import { prisma } from '../../lib/prisma.js';

export async function loadMailDeliveryEnabledRevisionRootIds(revisionRootIds?: string[]): Promise<Set<string>> {
  if (revisionRootIds?.length === 0) return new Set();
  const rows = await prisma.assemblyProcedureDocumentMailDelivery.findMany({
    where: { enabled: true, ...(revisionRootIds && { revisionRootId: { in: revisionRootIds } }) },
    select: { revisionRootId: true },
  });
  return new Set(rows.map(({ revisionRootId }) => revisionRootId));
}
