import { OVERLAY_DEFAULT_FONT_SIZE_RATIO, type OverlayBBox, type OverlayElement } from '../overlay/normalized-overlay.js';

import { ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX, assemblyProcedureOverlayBBoxCenter } from './assembly-procedure-overlay.js';

export type AssemblyProcedurePageSize = { width: number; height: number };

export function fitAssemblyProcedureOverlaysToPage(
  elements: OverlayElement[], from: AssemblyProcedurePageSize, to: AssemblyProcedurePageSize
): OverlayElement[] {
  if (from.width === to.width && from.height === to.height) return elements;
  const byId = new Map(elements.map(element => [element.id, element]));
  const fitted = new Map<string, OverlayElement>();
  for (const photo of elements.filter(isPhoto)) {
    const ids = findAttachedOverlayIds(elements, photo.id);
    if (!ids.length) continue;
    const group = [photo, ...ids.map(id => byId.get(id)!)];
    const boxes = group.map(element => element.bbox);
    const x = Math.min(...boxes.map(box => box.xRatio));
    const y = Math.min(...boxes.map(box => box.yRatio));
    const old = { xRatio: x, yRatio: y,
      widthRatio: Math.max(...boxes.map(box => box.xRatio + box.widthRatio)) - x,
      heightRatio: Math.max(...boxes.map(box => box.yRatio + box.heightRatio)) - y };
    const next = fitAssemblyProcedureOverlayToPage({ ...photo, bbox: old }, from, to).bbox;
    const sx = next.widthRatio / old.widthRatio;
    const sy = next.heightRatio / old.heightRatio;
    for (const attachment of group) {
      const box = attachment.bbox;
      const bbox = {
        xRatio: next.xRatio + (box.xRatio - old.xRatio) * sx,
        yRatio: next.yRatio + (box.yRatio - old.yRatio) * sy,
        widthRatio: box.widthRatio * sx,
        heightRatio: box.heightRatio * sy
      };
      fitted.set(attachment.id, attachment.kind === 'TEXT'
        ? { ...attachment, bbox, style: { ...attachment.style, fontSizeRatio: (attachment.style?.fontSizeRatio ?? OVERLAY_DEFAULT_FONT_SIZE_RATIO) * sx } }
        : { ...attachment, bbox });
    }
  }
  return elements.map(element => fitted.get(element.id) ?? fitAssemblyProcedureOverlayToPage(element, from, to));
}
// Square imports need one bit to distinguish the two rotation directions.
export const SQUARE_LANDSCAPE_PAGE_SUFFIX = '-landscape';

export function isAssemblyProcedurePageLandscape({ width, height }: AssemblyProcedurePageSize, path: string): boolean {
  return width > height || (width === height && path.split('.').at(-2)?.endsWith(SQUARE_LANDSCAPE_PAGE_SUFFIX) === true);
}

export function fitAssemblyProcedureOverlayToPage(
  element: OverlayElement,
  from: AssemblyProcedurePageSize,
  to: AssemblyProcedurePageSize
): OverlayElement {
  if (from.width === to.width && from.height === to.height) return element;
  const old = element.bbox;
  const sx = from.width / to.width;
  const sy = from.height / to.height;
  const scale = Math.min(1, 1 / (old.widthRatio * sx), 1 / (old.heightRatio * sy));
  // The rotated image has the same physical scale. Convert each axis independently.
  const widthRatio = Math.min(1, old.widthRatio * sx * scale);
  const heightRatio = Math.min(1, old.heightRatio * sy * scale);
  const xRatio = Math.max(0, Math.min(old.xRatio * sx, 1 - widthRatio));
  const yRatio = Math.max(0, Math.min(old.yRatio * sy, 1 - heightRatio));
  const bbox = { xRatio, yRatio, widthRatio, heightRatio };
  if (element.kind === 'TEXT') {
    const fontSizeRatio = (element.style?.fontSizeRatio ?? OVERLAY_DEFAULT_FONT_SIZE_RATIO) * sx * scale;
    return { ...element, bbox, style: { ...element.style, fontSizeRatio } };
  }
  if (element.kind === 'SHAPE') {
    const point = ({ xRatio: x, yRatio: y }: NonNullable<typeof element.start>) => ({
      xRatio: Math.max(0, Math.min(1, xRatio + (x - old.xRatio) * sx * scale)),
      yRatio: Math.max(0, Math.min(1, yRatio + (y - old.yRatio) * sy * scale))
    });
    return {
      ...element, bbox,
      start: element.start && point(element.start),
      end: element.end && point(element.end)
    };
  }
  return { ...element, bbox };
}

function isErasePatch(element: OverlayElement): boolean {
  return element.kind === 'IMAGE' && element.id.startsWith(ASSEMBLY_PROCEDURE_TEXT_ERASE_ID_PREFIX);
}

export function isPhoto<T extends OverlayElement>(element: T): element is Extract<T, { kind: 'IMAGE' }> {
  return element.kind === 'IMAGE' && !isErasePatch(element);
}

function containsCenter(bbox: OverlayBBox, inner: OverlayBBox): boolean {
  const { xRatio, yRatio } = assemblyProcedureOverlayBBoxCenter(inner);
  return xRatio >= bbox.xRatio && xRatio <= bbox.xRatio + bbox.widthRatio
    && yRatio >= bbox.yRatio && yRatio <= bbox.yRatio + bbox.heightRatio;
}

// A rewritten text grows downward from the erased line, so its center can leave the patch.
function anchorsRewriteText(patch: OverlayBBox, text: OverlayBBox): boolean {
  if (containsCenter(patch, text)) return true;
  const centerX = text.xRatio + text.widthRatio / 2;
  return centerX >= patch.xRatio && centerX <= patch.xRatio + patch.widthRatio
    && text.yRatio >= patch.yRatio && text.yRatio < patch.yRatio + patch.heightRatio;
}

export function findAttachedOverlayIds(elements: OverlayElement[], parentId: string): string[] {
  return [...findAttachedOverlayPatches(elements, parentId).keys()];
}

export function findAttachedOverlayPatches(elements: OverlayElement[], parentId: string) {
  const attachments = new Map<string, OverlayElement>();
  const parent = elements.find(element => element.id === parentId);
  if (!parent || !isPhoto(parent)) return attachments;

  // Match the stable back-to-front sort used by OverlayLayer.
  const page = elements.filter(element => element.pageIndex === parent.pageIndex).sort((a, b) => a.zIndex - b.zIndex);
  const positions = new Map(page.map((element, index) => [element, index]));
  const isBelow = (a: OverlayElement, b: OverlayElement) =>
    positions.get(a)! < positions.get(b)!;
  const patches = page.filter(isErasePatch).reverse();
  if (!patches.length) return attachments;
  const photos = page.filter(isPhoto).reverse();
  const attachedPatches = new Set(patches.filter(patch => isBelow(parent, patch)
    && photos.find(photo => isBelow(photo, patch) && containsCenter(photo.bbox, patch.bbox)) === parent));
  if (!attachedPatches.size) return attachments;

  for (const element of page) {
    if (attachedPatches.has(element)) {
      attachments.set(element.id, element);
    } else if (element.kind === 'TEXT' && isBelow(parent, element)) {
      const patch = patches.find(candidate => isBelow(candidate, element) && anchorsRewriteText(candidate.bbox, element.bbox));
      if (patch && attachedPatches.has(patch)) attachments.set(element.id, patch);
    }
  }
  return attachments;
}
