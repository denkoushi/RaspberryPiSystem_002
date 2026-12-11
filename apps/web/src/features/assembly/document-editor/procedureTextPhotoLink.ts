import { assemblyProcedureOverlayBBoxCenter, isPhoto, type AssemblyProcedureOverlayElement, type AssemblyProcedureTextOverlayElement } from '@raspi-system/shared-types';

/** Links a text to the same-page photo whose box is closest to the text centre (ties: centre distance, then id). */
export function nearestProcedurePhoto(text: AssemblyProcedureTextOverlayElement, elements: readonly AssemblyProcedureOverlayElement[]): string | null {
  const center = assemblyProcedureOverlayBBoxCenter(text.bbox);
  let best: { id: string; edge: number; middle: number } | undefined;
  for (const photo of elements) {
    if (!isPhoto(photo) || photo.pageIndex !== text.pageIndex) continue;
    const { xRatio, yRatio, widthRatio, heightRatio } = photo.bbox;
    const dx = Math.max(xRatio - center.xRatio, 0, center.xRatio - (xRatio + widthRatio));
    const dy = Math.max(yRatio - center.yRatio, 0, center.yRatio - (yRatio + heightRatio));
    const edge = Math.hypot(dx, dy);
    const point = assemblyProcedureOverlayBBoxCenter(photo.bbox);
    const middle = Math.hypot(point.xRatio - center.xRatio, point.yRatio - center.yRatio);
    if (!best || edge < best.edge || (edge === best.edge &&
      (middle < best.middle || (middle === best.middle && photo.id < best.id)))) {
      best = { id: photo.id, edge, middle };
    }
  }
  return best?.id ?? null;
}
