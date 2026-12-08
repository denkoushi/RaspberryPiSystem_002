/** The gantt lane of one of `resources` under a visual point, if any. */
export function laneAtPoint(x: number, y: number, resources: ReadonlySet<string>): HTMLElement | null {
  // Hit testing takes visual coordinates, just like pointer events.
  const elements = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(x, y) : [];
  for (const element of elements) {
    const lane = element.closest<HTMLElement>('[data-gantt-lane]');
    if (lane?.dataset.resourceCode && resources.has(lane.dataset.resourceCode)) return lane;
  }
  return null;
}
