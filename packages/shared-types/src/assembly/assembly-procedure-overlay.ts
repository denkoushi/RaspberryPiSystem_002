import { z } from 'zod';

import {
  overlayBBoxSchema,
  overlayElementSchema,
  overlayRegionBBoxSchema,
  overlayRegionInputSchema,
  overlaySaveInputSchema,
  overlayBBoxCenter,
  isValidOverlayBBox,
  projectOverlayBBoxFromCrop,
  projectOverlayBBoxToCrop,
  projectOverlayToCrop
} from '../overlay/normalized-overlay.js';

import type {
  OverlayBBox,
  OverlayImageElement,
  OverlayImageObjectFit,
  OverlayMask,
  OverlayShapeElement,
  OverlayShapeKind,
  OverlayTextElement,
  OverlayTextStyle
} from '../overlay/normalized-overlay.js';
import type { OverlayCropRect, OverlayPoint } from '../overlay/overlay-geometry.js';

/**
 * Assembly compatibility exports. The persisted contract and projection
 * logic are now domain-neutral; these names remain for existing API/Web
 * consumers and old payloads.
 */
export type AssemblyProcedureOverlayAssetMetadata = {
  assetId: string;
  storageKey: string;
  contentType: string;
  byteSize: number;
  derivedFromAssetId?: string;
};

export type AssemblyProcedureOverlayBBox = OverlayBBox;
export type AssemblyProcedureOverlayTextStyle = OverlayTextStyle;
export type AssemblyProcedureOverlayMask = OverlayMask;
export type AssemblyProcedureImageObjectFit = OverlayImageObjectFit;
export type AssemblyProcedureOverlayShapeKind = OverlayShapeKind;

export const assemblyProcedureOverlayBBoxSchema = overlayBBoxSchema;
export const assemblyProcedureRegionBBoxSchema = overlayRegionBBoxSchema;
export const procedurePhotoShootingTargets = ['研削', '切削'] as const;
export type ProcedurePhotoShootingTarget = (typeof procedurePhotoShootingTargets)[number];

export const photoProcessBadgeSelectionSchema = z.strictObject({
  badgeId: z.string().min(1).max(80),
  values: z.array(z.strictObject({
    fieldId: z.string().min(1).max(100),
    definitionVersion: z.number().int().positive().max(2_147_483_647),
    value: z.string().max(500),
    source: z.enum(['DRAWING', 'PROCEDURE', 'MEASURED']).nullable(),
  })).max(50),
});
export type PhotoProcessBadgeSelection = z.infer<typeof photoProcessBadgeSelectionSchema>;

export const assemblyProcedureOverlayElementSchema = overlayElementSchema.and(z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('TEXT'), linkedPhotoId: z.string().trim().min(1).max(120).nullish() }),
  z.object({ kind: z.literal('IMAGE'), photoProcessBadge: photoProcessBadgeSelectionSchema.nullish() }),
  z.object({ kind: z.literal('SHAPE') }),
]));
export const assemblyProcedureOverlayElementInputSchema = assemblyProcedureOverlayElementSchema;
export const assemblyProcedureOverlaySaveInputSchema = overlaySaveInputSchema.extend({
  elements: z.array(assemblyProcedureOverlayElementInputSchema),
  shootingTarget: z.enum(procedurePhotoShootingTargets).optional(),
  appliedCaptionElementIds: z.array(z.string().min(1).max(120)).max(200).optional(),
});
export const assemblyProcedureOverlayRegionInputSchema = overlayRegionInputSchema;

export const ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX = 'text-erase-';

export type AssemblyProcedureOverlayElementInput = z.input<typeof assemblyProcedureOverlayElementInputSchema>;

export type AssemblyProcedureTextOverlayElement = OverlayTextElement & { linkedPhotoId?: string | null };
export type AssemblyProcedureImageOverlayElement = OverlayImageElement & { photoProcessBadge?: PhotoProcessBadgeSelection | null };
export type AssemblyProcedureShapeOverlayElement = OverlayShapeElement;
export type AssemblyProcedureOverlayElement =
  | AssemblyProcedureTextOverlayElement | AssemblyProcedureImageOverlayElement | AssemblyProcedureShapeOverlayElement;

export const isValidAssemblyProcedureOverlayBBox = isValidOverlayBBox;

export function projectAssemblyProcedureOverlayBBoxToCrop(
  bbox: AssemblyProcedureOverlayBBox,
  crop: OverlayCropRect
): AssemblyProcedureOverlayBBox | null {
  return projectOverlayBBoxToCrop(bbox, crop);
}

/** Alias with a concise name for callers that already have a bbox value. */
export const projectAssemblyProcedureBBoxToCrop =
  projectAssemblyProcedureOverlayBBoxToCrop;

export function projectAssemblyProcedureOverlayToCrop(
  element: AssemblyProcedureOverlayElement,
  crop: OverlayCropRect
): AssemblyProcedureOverlayElement | null {
  return projectOverlayToCrop(element, crop);
}

/** Alias used by renderers that call the source item an element. */
export const projectAssemblyProcedureOverlayElementToCrop =
  projectAssemblyProcedureOverlayToCrop;

export function projectAssemblyProcedureOverlayBBoxFromCrop(
  bbox: AssemblyProcedureOverlayBBox,
  crop: OverlayCropRect
): AssemblyProcedureOverlayBBox {
  return projectOverlayBBoxFromCrop(bbox, crop);
}

export function assemblyProcedureOverlayBBoxCenter(
  bbox: AssemblyProcedureOverlayBBox
): OverlayPoint {
  return overlayBBoxCenter(bbox);
}
