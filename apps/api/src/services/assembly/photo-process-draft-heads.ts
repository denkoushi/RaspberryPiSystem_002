import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import { logger } from '../../lib/logger.js';

const draftStepsSchema = z.array(z.object({
  annotationKey: z.string(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  text: z.string(),
  values: z.array(z.object({ fieldId: z.string(), value: z.string(), name: z.string(), unit: z.string() })),
})).min(1);

/** Reads each procedure draft with its current head revision; skips drafts with invalid steps or without exactly one head. */
export async function readPhotoProcessDraftHeads(
  db: Pick<Prisma.TransactionClient, 'photoProcessProcedureDraft'>,
  { partNumber, orderBy }: { partNumber?: string; orderBy: Prisma.AssemblyProcedureOverlayElementOrderByWithRelationInput[] },
) {
  const drafts = await db.photoProcessProcedureDraft.findMany({
    where: { partNumber },
    select: {
      id: true, steps: true,
      document: {
        select: {
          revisionRoots: {
            where: { isRevisionHead: true, document: { isActive: true } },
            select: {
              revisionNumber: true,
              editVersion: true,
              document: {
                select: {
                  overlayElements: {
                    where: { kind: { in: ['IMAGE', 'TEXT'] } },
                    orderBy,
                    select: {
                      id: true, kind: true, pageIndex: true, xRatio: true, yRatio: true, widthRatio: true,
                      heightRatio: true, text: true,
                      asset: { select: { sha256: true, derivedFromAsset: { select: { sha256: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  });
  return drafts.flatMap((draft) => {
    const steps = draftStepsSchema.safeParse(draft.steps);
    if (!steps.success) {
      logger.warn({ draftId: draft.id }, 'invalid_photo_process_draft_steps');
      return [];
    }
    const { revisionRoots } = draft.document;
    if (revisionRoots.length !== 1) return [];
    return [{ steps: steps.data, head: revisionRoots[0] }];
  });
}
