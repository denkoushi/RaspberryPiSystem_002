import { z } from 'zod';

import { footPoint } from './tracker.js';
import type { Box } from './tracker.js';

const num = z.number().finite();
export const floorCalibrationSchema = z.array(z.object({
  /** 画像の 0〜1 の正規化座標 */
  image: z.tuple([num.min(0).max(1), num.min(0).max(1)]),
  /** 床の mm */
  floor: z.tuple([num, num]),
})).min(4).max(32).refine((pairs) => computeHomography(pairs) !== null, '床の点の組み合わせが不適切です');

export type FloorCalibration = z.infer<typeof floorCalibrationSchema>;
export type Homography = [number, number, number, number, number, number, number, number, number];

/** 正規方程式 (n×n) をガウスの消去法で解く。特異なら null。 */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    if (Math.abs(m[pivot][col]) < 1e-12) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = m[r][col] / m[col][col];
      for (let c = col; c <= n; c += 1) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row, i) => row[n] / row[i]);
}

/** 画像の点 → 床の点の射影変換を、4 点以上から最小二乗で求める(h9 = 1 に固定)。 */
export function computeHomography(pairs: { image: [number, number]; floor: [number, number] }[]): Homography | null {
  if (pairs.length < 4) return null;
  const scale = Math.max(1, ...pairs.flatMap((p) => p.floor.map(Math.abs)));
  const ata = Array.from({ length: 8 }, () => new Array<number>(8).fill(0));
  const atb = new Array<number>(8).fill(0);
  const add = (row: number[], target: number) => {
    for (let i = 0; i < 8; i += 1) {
      atb[i] += row[i] * target;
      for (let j = 0; j < 8; j += 1) ata[i][j] += row[i] * row[j];
    }
  };
  for (const { image: [x, y], floor } of pairs) {
    const X = floor[0] / scale;
    const Y = floor[1] / scale;
    add([x, y, 1, 0, 0, 0, -x * X, -y * X], X);
    add([0, 0, 0, x, y, 1, -x * Y, -y * Y], Y);
  }
  const h = solve(ata, atb);
  if (!h || h.some((v) => !Number.isFinite(v))) return null;
  // 床の座標を元の mm に戻す(第 1・2 行を scale 倍)
  return [h[0] * scale, h[1] * scale, h[2] * scale, h[3] * scale, h[4] * scale, h[5] * scale, h[6], h[7], 1];
}

export function applyHomography(h: Homography, x: number, y: number): [number, number] | null {
  const w = h[6] * x + h[7] * y + h[8];
  if (!Number.isFinite(w) || Math.abs(w) < 1e-9) return null;
  const X = (h[0] * x + h[1] * y + h[2]) / w;
  const Y = (h[3] * x + h[4] * y + h[5]) / w;
  return Number.isFinite(X) && Number.isFinite(Y) ? [X, Y] : null;
}

/** 保存済みの床合わせ(Json)から変換を作る。無い・壊れているときは null。 */
export function homographyFromJson(value: unknown): Homography | null {
  const parsed = floorCalibrationSchema.safeParse(value);
  return parsed.success ? computeHomography(parsed.data) : null;
}

/** 箱の足元(下辺の中央)の床座標。 */
export function floorPositionOfBox(h: Homography | null, box: Box): [number, number] | null {
  if (!h) return null;
  const [x, y] = footPoint(box);
  return applyHomography(h, x, y);
}
