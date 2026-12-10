import { photoProcessAnnotationKey } from './photo-process-evaluation.js';

type ProcedurePhoto = {
  sha256: string;
  shootingTarget: string;
  confirmation: { id: number; badgeId: string; text: string } | null;
};

export type PhotoProcessProcedureStep = {
  annotationKey: string;
  confirmationId: number;
  sha256: string;
  badgeId: string;
  text: string;
  shootingTarget: string;
};

const photosPerPage = 4;

export function assemblePhotoProcessProcedure(photos: readonly ProcedurePhoto[]) {
  const seen = new Set<string>();
  const steps: PhotoProcessProcedureStep[] = [];
  for (const { sha256, shootingTarget, confirmation } of photos) {
    if (!confirmation || seen.has(sha256)) continue;
    seen.add(sha256);
    steps.push({
      annotationKey: photoProcessAnnotationKey({ sha256, shootingTarget }),
      confirmationId: confirmation.id,
      sha256,
      badgeId: confirmation.badgeId,
      text: confirmation.text,
      shootingTarget,
    });
  }

  const pages: PhotoProcessProcedureStep[][] = [];
  for (let start = 0; start < steps.length; start += photosPerPage) {
    pages.push(steps.slice(start, start + photosPerPage));
  }
  return { steps, pages };
}
