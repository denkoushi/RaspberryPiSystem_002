import { OVERLAY_DEFAULT_FONT_SIZE_RATIO, type OverlayElement } from '../overlay/normalized-overlay.js';

export type AssemblyProcedurePageSize = { width: number; height: number };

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
      strokeWidthRatio: (element.strokeWidthRatio ?? 0.01) * sx * scale,
      start: element.start && point(element.start),
      end: element.end && point(element.end)
    };
  }
  return { ...element, bbox };
}
