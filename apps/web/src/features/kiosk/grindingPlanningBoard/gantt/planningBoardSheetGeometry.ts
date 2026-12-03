/** Coordinates and heights are CSS pixels within the shared container. */
export function planningBoardSheetGeometry(containerHeight: number, paneTop: number, paneBottom: number, sheetOpen: boolean, chainHeight: number) {
  const paneHeight = Math.max(0, paneBottom - paneTop);
  const sheetOverlap = sheetOpen ? paneHeight : 0;
  // The sheet covers the panes and the strip, which stays anchored to its pane.
  const chainBottom = Math.min(Math.max(0, containerHeight - chainHeight), Math.max(0, containerHeight - paneBottom));
  const chainTop = containerHeight - chainBottom - chainHeight;
  const bottomInset = Math.min(paneHeight, Math.max(sheetOverlap, paneBottom - chainTop));
  return { sheetOverlap, chainBottom, bottomInset };
}

export function planningBoardSharedBottomInset(paneTop: number, paneBottom: number, sheetOverlap: number, chainTop: number, chainHeight: number) {
  const overlaps = chainTop < paneBottom && chainTop + chainHeight > paneTop;
  return overlaps ? Math.min(Math.max(0, paneBottom - paneTop), Math.max(sheetOverlap, paneBottom - chainTop)) : sheetOverlap;
}
