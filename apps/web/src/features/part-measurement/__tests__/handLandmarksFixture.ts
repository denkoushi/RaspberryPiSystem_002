// テスト専用: MediaPipe の手のランドマーク21点を作る。base を全点の初期値にし、joints の関節だけ上書きする。
export function handLandmarks<P extends { x: number; y: number }>(base: P, joints: Record<number, Partial<P>> = {}): P[] {
  return Array.from({ length: 21 }, (_, i) => ({ ...base, ...joints[i] }));
}

// 手首から中指の付け根までを 0.2 とし、その長さに対する比で親指を動かす。
export function pinchLandmarks(x: number, ratio: number, shape: {
  halfWidth: number; ringOffset: number; pipY: number; tipY: number;
}) {
  const { halfWidth, ringOffset, pipY, tipY } = shape;
  const joints: Record<number, { x?: number; y: number }> = {
    4: { x: x + 0.2 * ratio, y: tipY },
    5: { x: x - halfWidth, y: 0.6 }, 9: { y: 0.6 }, 17: { x: x + halfWidth, y: 0.6 }
  };
  if (ringOffset) joints[13] = { x: x + ringOffset, y: 0.6 };
  for (const i of [8, 12, 16, 20]) {
    joints[i - 2] = { y: pipY };
    joints[i] = { y: tipY };
  }
  return handLandmarks({ x, y: 0.8, z: 0 }, joints);
}
