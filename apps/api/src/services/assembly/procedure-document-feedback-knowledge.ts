import { stringList } from '../../lib/llm-json.js';
import { prisma } from '../../lib/prisma.js';

export async function loadAdoptedFeedbackAdditions() {
  const proposals = await prisma.assemblyProcedureDocumentFeedbackProposal.findMany({
    where: { status: 'ADOPTED' },
    orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
    select: { additions: true },
  });
  return proposals.flatMap(({ additions }) => stringList(additions, Number.POSITIVE_INFINITY));
}
