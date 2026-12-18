// テスト専用: MediaPipe の手のランドマーク21点を作る。base を全点の初期値にし、joints の関節だけ上書きする。
export function handLandmarks<P extends { x: number; y: number }>(base: P, joints: Record<number, Partial<P>> = {}): P[] {
  return Array.from({ length: 21 }, (_, i) => ({ ...base, ...joints[i] }));
}
