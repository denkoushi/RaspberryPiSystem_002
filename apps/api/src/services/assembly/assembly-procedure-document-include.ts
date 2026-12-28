import type { Prisma } from '@prisma/client';

import { procedureManualApprovalInclude } from './assembly-procedure-document-revision.serializer.js';
import { procedurePhotoConfirmationSelect } from './assembly-procedure-photo-badges.js';
import { procedureVideoLinksInclude } from './procedure-video.service.js';

export const procedureDocumentInclude = {
  pages: {
    orderBy: { pageIndex: 'asc' as const }
  },
  overlayElements: {
    orderBy: [
      { pageIndex: 'asc' as const },
      { zIndex: 'asc' as const },
      { createdAt: 'asc' as const }
    ],
    include: {
      asset: { include: { derivedFromAsset: true } },
      photoProcessConfirmation: { select: procedurePhotoConfirmationSelect }
    }
  },
  ownedAssets: { include: { derivedFromAsset: true } },
  procedureVideoLinks: procedureVideoLinksInclude,
  procedureManualApprovals: procedureManualApprovalInclude,
  revisionMetadata: true
} satisfies Prisma.AssemblyProcedureDocumentInclude;
