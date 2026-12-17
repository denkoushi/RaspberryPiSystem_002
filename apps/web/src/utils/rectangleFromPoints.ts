export function rectangleFromPoints([x1, y1]: [number, number], [x2, y2]: [number, number]) {
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}
