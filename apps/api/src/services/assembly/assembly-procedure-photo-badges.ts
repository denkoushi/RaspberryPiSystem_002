import { isDeepStrictEqual } from 'node:util';

import { ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX, isPhoto, procedurePhotoShootingTargets, type AssemblyProcedureOverlayElement, type PhotoProcessBadgeSelection, type ProcedurePhotoShootingTarget } from '@raspi-system/shared-types';
import type { Prisma } from '@prisma/client';

import { ApiError } from '../../lib/errors.js';
import { copyProcedurePages } from './assembly-procedure-document-page-copy.js';
import { validatePhotoProcessBadgeValues } from './photo-process-annotation.service.js';
import { latestWorkInstructionPhotoProcessConfirmation, photoProcessAnnotationKey } from './photo-process-evaluation.js';
import { compareStrings } from './procedure-published-examples.js';

export const procedurePhotoConfirmationSelect = {
  id: true, badgeId: true, values: true, text: true, badgeRemoved: true,
  annotation: { select: { sha256: true, shootingTarget: true } },
} satisfies Prisma.PhotoProcessConfirmationSelect;

type Confirmation = Prisma.PhotoProcessConfirmationGetPayload<{ select: typeof procedurePhotoConfirmationSelect }>;
type PhotoAsset = { id: string; sha256: string; contentType: string; derivedFromAsset: { sha256: string } | null };

export function procedurePhotoBadge({ badgeId, values, badgeRemoved }: Pick<Confirmation, 'badgeId' | 'values' | 'badgeRemoved'>): PhotoProcessBadgeSelection | null {
  return badgeRemoved ? null : { badgeId, values: values as PhotoProcessBadgeSelection['values'] };
}

export async function readProcedurePhotoBadgeContext(db: Prisma.TransactionClient, documentId: string) {
  const document = await db.assemblyProcedureDocument.findUnique({
    where: { id: documentId },
    select: {
      photoProcessShootingTarget: true, source: { select: { id: true } },
      revisionMetadata: { select: { sourceAssetId: true, revisionRoot: { select: { source: { select: { id: true } } } } } },
    },
  });
  if (!document) throw new ApiError(404, '手順書が見つかりません');
  return {
    imported: !!(document.source || document.revisionMetadata?.sourceAssetId || document.revisionMetadata?.revisionRoot?.source),
    shootingTarget: document.photoProcessShootingTarget,
  };
}

function photoHashes(asset: PhotoAsset): string[] {
  return [...new Set([asset.sha256, asset.derivedFromAsset?.sha256 ?? asset.sha256])];
}

async function readWorkInstructionConfirmations(db: Prisma.TransactionClient, assets: PhotoAsset[], targets: readonly string[]) {
  const hashes = [...new Set(assets.flatMap(photoHashes))];
  const annotations = hashes.length ? await db.photoProcessAnnotation.findMany({
    where: { sha256: { in: hashes }, shootingTarget: { in: [...targets] } },
    select: {
      sha256: true, shootingTarget: true,
      confirmations: {
        orderBy: latestWorkInstructionPhotoProcessConfirmation.orderBy, take: 1,
        where: latestWorkInstructionPhotoProcessConfirmation.where,
        select: procedurePhotoConfirmationSelect,
      },
    },
  }) : [];
  const byIdentity = new Map(annotations.map(row => [photoProcessAnnotationKey(row), row.confirmations[0]]));
  return (asset: PhotoAsset, shootingTarget: string) => {
    for (const sha256 of photoHashes(asset)) {
      const confirmation = byIdentity.get(photoProcessAnnotationKey({ sha256, shootingTarget }));
      if (confirmation) return confirmation;
    }
  };
}

/** Reads inherited badges for the saved photos, plus photos placed in the editor but not saved yet (`unsavedAssetIds`). */
export async function readProcedurePhotoBadges(db: Prisma.TransactionClient, documentId: string, unsavedAssetIds: readonly string[] = []) {
  const context = await readProcedurePhotoBadgeContext(db, documentId);
  if (context.imported) return null;
  const assetSelect = { include: { derivedFromAsset: { select: { sha256: true } } } } as const;
  const images = await db.assemblyProcedureOverlayElement.findMany({
    where: { documentId, kind: 'IMAGE', id: { not: { startsWith: ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX } } },
    select: { asset: assetSelect },
  });
  const assets = images.flatMap(({ asset }) => asset ? [asset] : []);
  const missing = [...new Set(unsavedAssetIds)].filter(id => !assets.some(asset => asset.id === id));
  if (missing.length) {
    assets.push(...await db.assemblyProcedureAsset.findMany({ where: { id: { in: missing } }, ...assetSelect }));
  }
  const find = await readWorkInstructionConfirmations(db, assets, procedurePhotoShootingTargets);
  return Object.fromEntries(assets.map(asset => [asset.id, Object.fromEntries(procedurePhotoShootingTargets.flatMap(target => {
    const confirmation = find(asset, target);
    const badge = confirmation && procedurePhotoBadge(confirmation);
    return badge ? [[target, { id: confirmation.id, ...badge }]] : [];
  }))]));
}

export async function saveProcedurePhotoBadges(tx: Prisma.TransactionClient, input: {
  documentId: string;
  elements: AssemblyProcedureOverlayElement[];
  assets: PhotoAsset[];
  previous: ReadonlyMap<string, Confirmation>;
  previouslyLinkedPhotoIds?: ReadonlySet<string>;
  shootingTarget?: ProcedurePhotoShootingTarget;
  clientDeviceId: string;
}, badgeContext?: Awaited<ReturnType<typeof readProcedurePhotoBadgeContext>>) {
  const { documentId, elements, assets, previous, clientDeviceId } = input;
  const ids = new Map<string, number>();
  const photos = elements.filter(isPhoto);
  if (!photos.length && !input.shootingTarget) return ids;
  const context = badgeContext ?? await readProcedurePhotoBadgeContext(tx, documentId);
  if (context.imported) {
    if (input.shootingTarget || photos.some(photo => photo.photoProcessBadge !== undefined)) {
      throw new ApiError(400, '取り込んだ要領書には工程バッジを付けられません');
    }
    return ids;
  }
  if (input.shootingTarget && context.shootingTarget && input.shootingTarget !== context.shootingTarget) {
    throw new ApiError(422, '撮影対象は設定済みです');
  }
  const shootingTarget = context.shootingTarget ?? input.shootingTarget;
  if (!shootingTarget) {
    if (photos.some(photo => photo.photoProcessBadge !== undefined)) throw new ApiError(400, '撮影対象を選んでください');
    return ids;
  }
  if (!context.shootingTarget) {
    await tx.assemblyProcedureDocument.update({ where: { id: documentId }, data: { photoProcessShootingTarget: shootingTarget } });
  }

  const sortedValues = (badge: PhotoProcessBadgeSelection | null) => badge &&
    { ...badge, values: [...badge.values].sort((a, b) => compareStrings(a.fieldId, b.fieldId)) };
  const byAssetId = new Map(assets.map(asset => [asset.id, asset]));
  const findInherited = await readWorkInstructionConfirmations(tx, assets, [shootingTarget]);
  const textsByPhoto = new Map<string, string[]>();
  const texts = elements.filter(element => element.kind === 'TEXT').sort((a, b) =>
    a.bbox.yRatio - b.bbox.yRatio || a.bbox.xRatio - b.bbox.xRatio || compareStrings(a.id, b.id));
  for (const { linkedPhotoId, text } of texts) {
    if (!linkedPhotoId) continue;
    const parts = textsByPhoto.get(linkedPhotoId) ?? [];
    parts.push(text);
    textsByPhoto.set(linkedPhotoId, parts);
  }

  const entries = photos.map(photo => {
    const asset = byAssetId.get(photo.assetId)!;
    const saved = previous.get(photo.id);
    const samePhoto = saved && photoHashes(asset).includes(saved.annotation.sha256) ? saved : undefined;
    const inherited = findInherited(asset, shootingTarget);
    const baseline = samePhoto?.annotation.shootingTarget === shootingTarget ? samePhoto : inherited;
    const sha256 = baseline?.annotation.sha256 ?? asset.derivedFromAsset?.sha256 ?? asset.sha256;
    return { photo, asset, samePhoto, baseline, inherited, sha256 };
  }).sort((a, b) => compareStrings(a.sha256, b.sha256));

  for (const { photo, asset, samePhoto, baseline, inherited, sha256 } of entries) {
    let badge = photo.photoProcessBadge;
    if (badge === undefined) {
      // Older clients omit the badge field. The editor sends the document target
      // and can undo a saved choice back to the inherited badge (or no badge).
      const fallback = input.shootingTarget ? inherited : samePhoto ?? inherited;
      badge = fallback ? procedurePhotoBadge(fallback) : null;
    }
    const text = (textsByPhoto.get(photo.id) ?? []).join('\n');
    const previousBadge = baseline ? procedurePhotoBadge(baseline) : null;
    const sameBadge = isDeepStrictEqual(sortedValues(badge), sortedValues(previousBadge));
    if (!badge && !baseline) continue;
    const textChanged = text !== (baseline?.text ?? '') && (text !== '' || input.previouslyLinkedPhotoIds?.has(photo.id));
    if (sameBadge && (!badge || !textChanged)) {
      if (baseline && (samePhoto || photo.photoProcessBadge !== undefined)) ids.set(photo.id, baseline.id);
      continue;
    }
    const values = badge && !sameBadge ? await validatePhotoProcessBadgeValues(tx, badge, 422) : badge?.values ?? [];
    const annotation = await tx.photoProcessAnnotation.upsert({
      where: { sha256_shootingTarget: { sha256, shootingTarget } },
      create: { sha256, shootingTarget }, update: { sha256 },
    });
    const location = { annotationId: annotation.id, documentId, elementId: photo.id, assetId: asset.id };
    const source = await tx.photoProcessAnnotationSource.upsert({
      where: { annotationId_documentId_elementId_assetId: location },
      create: { ...location, mimeType: asset.contentType, memo: '' }, update: {},
    });
    const confirmation = await tx.photoProcessConfirmation.create({
      data: {
        annotationId: annotation.id, sourceId: source.id, badgeId: badge?.badgeId ?? baseline!.badgeId,
        values, text, badgeRemoved: badge === null, clientDeviceId, employeeId: null, elapsedSeconds: 0,
      },
    });
    ids.set(photo.id, confirmation.id);
  }
  return ids;
}

export async function copyProcedurePagesWithPhotoBadges(
  tx: Prisma.TransactionClient, documentId: string,
  source: Parameters<typeof copyProcedurePages>[2] & { photoProcessShootingTarget: string | null },
  pageIndexes?: ReadonlyMap<number, number>,
) {
  const context = await readProcedurePhotoBadgeContext(tx, documentId);
  await copyProcedurePages(tx, documentId, source, pageIndexes, {
    copyBadges: !context.imported && (!context.shootingTarget || context.shootingTarget === source.photoProcessShootingTarget),
    copyLinks: !context.imported,
  });
  if (source.photoProcessShootingTarget && !context.imported && !context.shootingTarget) {
    await tx.assemblyProcedureDocument.update({
      where: { id: documentId }, data: { photoProcessShootingTarget: source.photoProcessShootingTarget },
    });
  }
}

/** Keeps each text linked to a photo on its page, then records changed photo badges before the overlays are rewritten. */
export async function saveProcedureOverlayPhotoBadges(tx: Prisma.TransactionClient, input: Omit<Parameters<typeof saveProcedurePhotoBadges>[1], 'previous' | 'previouslyLinkedPhotoIds'>) {
  const previousElements = await tx.assemblyProcedureOverlayElement.findMany({
    where: { documentId: input.documentId, OR: [{ kind: 'IMAGE' }, { linkedPhotoId: { not: null } }] },
    select: {
      id: true, linkedPhotoId: true, assetId: true, asset: { select: { derivedFromAssetId: true } },
      photoProcessConfirmation: { select: procedurePhotoConfirmationSelect },
    },
  });
  const context = await readProcedurePhotoBadgeContext(tx, input.documentId);
  const previousLinks = new Map(previousElements.map(element => [element.id, element.linkedPhotoId]));
  const photoPages = new Map(input.elements.filter(isPhoto).map(photo => [photo.id, photo.pageIndex]));
  for (const element of input.elements) {
    if (element.kind !== 'TEXT') continue;
    const link = element.linkedPhotoId === undefined ? previousLinks.get(element.id) : element.linkedPhotoId;
    element.linkedPhotoId = !context.imported && link && photoPages.get(link) === element.pageIndex ? link : null;
  }
  const confirmations = await saveProcedurePhotoBadges(tx, {
    ...input,
    previouslyLinkedPhotoIds: new Set(previousElements.flatMap(row => row.linkedPhotoId ? [row.linkedPhotoId] : [])),
    previous: new Map(previousElements.flatMap(row => row.photoProcessConfirmation ? [[row.id, row.photoProcessConfirmation]] : [])),
  }, context);
  return { previousElements, confirmations };
}
