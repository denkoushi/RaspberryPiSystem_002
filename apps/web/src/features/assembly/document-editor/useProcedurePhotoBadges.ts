import { isPhoto, type AssemblyProcedureImageOverlayElement, type AssemblyProcedureOverlayElement, type ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { listPhotoProcessBadges, type ProcessBadge } from '../../../api/domains/assembly/photo-process-annotations';
import { getAssemblyProcedurePhotoBadges, type ProcedurePhotoInitialBadges } from '../../../api/domains/assembly/procedure-documents';
import { photoProcessBadgesKey } from '../procedure-manuals/PhotoProcessBadgeDialog';

export type ProcedurePhotoBadges = {
  badges: ProcessBadge[];
  inherited: ProcedurePhotoInitialBadges;
  shootingTarget?: ProcedurePhotoShootingTarget;
  savedShootingTarget?: ProcedurePhotoShootingTarget;
};

/** Asset ids of the photos on the canvas, saved or not, as a stable query key. */
export function procedurePhotoAssetIds(elements: readonly AssemblyProcedureOverlayElement[]) {
  return [...new Set(elements.flatMap(element => isPhoto(element) && element.assetId ? [element.assetId] : []))].sort();
}

export function useProcedurePhotoBadges(documentId: string | undefined, editVersion: number | undefined, shootingTarget?: ProcedurePhotoShootingTarget, savedShootingTarget?: ProcedurePhotoShootingTarget, assetIds: readonly string[] = []) {
  const inherited = useQuery({
    queryKey: ['assembly', 'procedure-photo-badges', documentId, editVersion, assetIds.join(',')],
    queryFn: ({ signal }) => getAssemblyProcedurePhotoBadges(documentId!, signal, assetIds),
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

/** The enabled badge definition shown for a photo, shared by its tag on the canvas and the inspector section. */
export function editorPhotoBadgeDefinition(image: AssemblyProcedureImageOverlayElement, view: ProcedurePhotoBadges) {
  const selection = editorPhotoBadge(image, view);
  return { selection, badge: view.badges.find(badge => badge.enabled && badge.id === selection?.badgeId) };
}
