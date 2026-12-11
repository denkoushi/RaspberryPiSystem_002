import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { listPhotoProcessBadges, type ProcessBadge } from '../../../api/domains/assembly/photo-process-annotations';
import { getAssemblyProcedurePhotoBadges, type ProcedurePhotoInitialBadges } from '../../../api/domains/assembly/procedure-documents';
import { photoProcessBadgesKey } from '../procedure-manuals/PhotoProcessBadgeDialog';

import type { AssemblyProcedureImageOverlayElement, ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';

export type ProcedurePhotoBadges = {
  badges: ProcessBadge[];
  inherited: ProcedurePhotoInitialBadges;
  shootingTarget?: ProcedurePhotoShootingTarget;
  savedShootingTarget?: ProcedurePhotoShootingTarget;
};

export function useProcedurePhotoBadges(documentId: string | undefined, editVersion: number | undefined, shootingTarget?: ProcedurePhotoShootingTarget, savedShootingTarget?: ProcedurePhotoShootingTarget) {
  const inherited = useQuery({
    queryKey: ['assembly', 'procedure-photo-badges', documentId, editVersion],
    queryFn: ({ signal }) => getAssemblyProcedurePhotoBadges(documentId!, signal),
    enabled: !!documentId,
    placeholderData: (previous, query) => query?.queryKey[2] === documentId ? previous : undefined,
  });
  const badges = useQuery({
    queryKey: photoProcessBadgesKey,
    queryFn: listPhotoProcessBadges,
    enabled: !!inherited.data,
  });
  const photoBadges = useMemo(() => inherited.data && badges.data
    ? { badges: badges.data, inherited: inherited.data, shootingTarget, savedShootingTarget } : undefined,
  [badges.data, inherited.data, shootingTarget, savedShootingTarget]);
  return { photoBadges, photoLinksEnabled: !!inherited.data };
}

export function editorPhotoBadge(image: AssemblyProcedureImageOverlayElement, view: ProcedurePhotoBadges) {
  const inherited = view.inherited[image.assetId];
  if (image.photoProcessBadge !== undefined || !inherited) return image.photoProcessBadge;
  if (view.shootingTarget) return inherited[view.shootingTarget];
  return Object.values(inherited).sort((a, b) => b.id - a.id)[0];
}
