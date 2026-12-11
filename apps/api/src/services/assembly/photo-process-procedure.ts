import { photoProcessAnnotationKey } from './photo-process-evaluation.js';
import { photoProcessSuggestionSchema, type SuggestionBadge } from './photo-process-suggestion.js';

type ProcedurePhoto = {
  sha256: string;
  shootingTarget: string;
  /** The photo's own note from the work instruction, used when the confirmation has no text. */
  memo?: string;
  confirmation: { id: number; badgeId: string; text: string; values: unknown } | null;
};

export type PhotoProcessProcedureStep = {
  annotationKey: string;
  confirmationId: number;
  sha256: string;
  badgeId: string;
  badgeName: string;
  values: { fieldId: string; value: string; name: string; unit: string }[];
  text: string;
  shootingTarget: string;
};

export function photoProcessProcedureCaption(step: Pick<PhotoProcessProcedureStep, 'text' | 'values'>): string {
  const values = step.values
    .filter(({ value }) => value.trim())
    .map(({ name, value, unit }) => `${name} ${value.trim()}${unit}`)
    .join('、');
  return [step.text.trim(), values].filter(Boolean).join('\n');
}

const photosPerPage = 4;

/**
 * Places the photo at `index` on its A4 portrait page the same way the badge screen shows it:
 * one column of photos down the left side, each with its caption to its right.
 */
export function photoProcessProcedureCellLayout(index: number) {
  const yRatio = Number((0.05 + index * 0.225).toFixed(3));
  return {
    image: { xRatio: 0.05, yRatio, widthRatio: 0.4, heightRatio: 0.21 },
    text: { xRatio: 0.48, yRatio, widthRatio: 0.47, heightRatio: 0.21 },
  };
}

export function assemblePhotoProcessProcedure(photos: readonly ProcedurePhoto[], badges: readonly SuggestionBadge[]) {
  const badgesById = new Map(badges.map((badge) => [badge.id, badge]));
  const seen = new Set<string>();
  const steps: PhotoProcessProcedureStep[] = [];
  for (const { sha256, shootingTarget, memo, confirmation } of photos) {
    if (!confirmation || seen.has(sha256)) continue;
    seen.add(sha256);
    const badge = badgesById.get(confirmation.badgeId);
    const fields = new Map(badge?.fields.map((field) => [field.id, field]));
    steps.push({
      annotationKey: photoProcessAnnotationKey({ sha256, shootingTarget }),
      confirmationId: confirmation.id,
      sha256,
      badgeId: confirmation.badgeId,
      badgeName: badge?.name ?? '',
      values: photoProcessSuggestionSchema.shape.values.parse(confirmation.values).map(({ fieldId, value }) => {
        const field = fields.get(fieldId);
        return { fieldId, value, name: field?.name ?? fieldId, unit: field?.unit ?? '' };
      }),
      text: confirmation.text.trim() ? confirmation.text : memo ?? '',
      shootingTarget,
    });
  }

  const pages: PhotoProcessProcedureStep[][] = [];
  for (let start = 0; start < steps.length; start += photosPerPage) {
    pages.push(steps.slice(start, start + photosPerPage));
  }
  return { steps, pages };
}
