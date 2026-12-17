import sharp from 'sharp';
import { z } from 'zod';

import { applyHomography, computeHomography } from '../pallet-tracking/floor-calibration.js';

type Point = [number, number];
const unit = z.number().min(0).max(1);
const centers = z.array(z.tuple([unit, unit])).length(4);
// 黒枠の内側に白1セル、中央4×4は90度回しても同じ符号。左上から行順。
const codes = [0xd18b, 0xb81d, 0x47e2, 0x2e74];
const square: Point[] = [[0, 0], [8, 0], [8, 8], [0, 8]];

function decode(pixels: Buffer, width: number, corners: Point[], threshold: number) {
  const h = computeHomography(square.map((image, i) => ({ image, floor: corners[i] })));
  if (!h) return null;
  let code = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const p = applyHomography(h, x + 0.5, y + 0.5);
      if (!p) return null;
      const black = pixels[Math.round(p[1]) * width + Math.round(p[0])] < threshold;
      const edge = Math.min(x, y, 7 - x, 7 - y);
      if (edge < 2) {
        if (black !== (edge === 0)) return null;
      } else code = (code << 1) | Number(black);
    }
  }
  const id = codes.indexOf(code);
  const center = applyHomography(h, 4, 4);
  return id >= 0 && center ? { id, center } : null;
}

// 照明で明るさが変わっても白黒を分けられるよう、写真ごとに大津の方法で境目を決める。
function otsu(pixels: Buffer) {
  const histogram = new Array<number>(256).fill(0);
  for (const value of pixels) histogram[value]++;
  let total = 0;
  for (let i = 0; i < 256; i++) total += i * histogram[i];
  let below = 0, belowSum = 0, best = 0, threshold = 128;
  for (let i = 0; i < 255; i++) {
    below += histogram[i];
    belowSum += i * histogram[i];
    const above = pixels.length - below;
    if (!below || !above) continue;
    const gap = belowSum / below - (total - belowSum) / above;
    const score = below * above * gap * gap;
    if (score > best) { best = score; threshold = i + 1; }
  }
  return threshold;
}

function scan(pixels: Buffer, width: number, height: number) {
  const threshold = otsu(pixels);
  const seen = new Uint8Array(pixels.length);
  const queue = new Int32Array(pixels.length);
  const found: Point[] = [];
  let count = 0;
  for (let start = 0; start < pixels.length; start++) {
    if (seen[start] || pixels[start] >= threshold) continue;
    // 黒の連結成分ごとに外枠候補を調べる。
    queue[0] = start;
    seen[start] = 1;
    let size = 1;
    let left = width, right = 0, top = height, bottom = 0;
    for (let i = 0; i < size; i++) {
      const k = queue[i];
      const x = k % width, y = Math.floor(k / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (let d = 0; d < 4; d++) {
        if ((d === 0 && !x) || (d === 1 && x === width - 1)) continue;
        const n = k + (d === 0 ? -1 : d === 1 ? 1 : d === 2 ? -width : width);
        if (pixels[n] < threshold && !seen[n]) {
          seen[n] = 1;
          queue[size++] = n;
        }
      }
    }
    const w = right - left + 1, h = bottom - top + 1;
    if (Math.min(w, h) < 20 || Math.max(w, h) > 2 * Math.min(w, h) ||
        size < w * h * 0.12 || size > w * h * 0.65) continue;

    // 中心から最遠の頂点を通る対角線と、その垂線の方向で極値を探す。
    let dx = 0, dy = 0;
    for (let i = 0; i < size; i++) {
      const x = queue[i] % width - (left + right) / 2;
      const y = Math.floor(queue[i] / width) - (top + bottom) / 2;
      if (x * x + y * y > dx * dx + dy * dy) { dx = x; dy = y; }
    }
    const best = [-Infinity, -Infinity, -Infinity, -Infinity];
    const corners: Point[] = [];
    for (let i = 0; i < size; i++) {
      const x = queue[i] % width, y = Math.floor(queue[i] / width);
      const a = x * dx + y * dy, b = y * dx - x * dy;
      for (let j = 0; j < 4; j++) {
        const score = j === 0 ? a : j === 1 ? b : j === 2 ? -a : -b;
        if (score > best[j]) { best[j] = score; corners[j] = [x, y]; }
      }
    }
    const mark = decode(pixels, width, corners, threshold);
    if (!mark) continue;
    if (found[mark.id]) return null;
    found[mark.id] = [(mark.center[0] + 0.5) / width, (mark.center[1] + 0.5) / height];
    count++;
  }
  return count === 4 ? found : null;
}

export async function detectMarkers(bytes: Buffer) {
  try {
    const { data, info } = await sharp(bytes)
      .resize(960, 960, { fit: 'inside', withoutEnlargement: true })
      .removeAlpha().greyscale().raw().toBuffer({ resolveWithObject: true });
    return scan(data, info.width, info.height);
  } catch {
    return null;
  }
}

export function projectSlots(reference: unknown, live: Point[] | null,
  slots: { x: number; y: number; width: number; height: number }[]) {
  const saved = centers.safeParse(reference);
  if (!saved.success || !live || live.length !== 4) return null;
  const h = computeHomography(saved.data.map((image, i) => ({ image, floor: live[i] })));
  if (!h || Math.min(1 + h[6], 1 + h[7], 1 + h[6] + h[7]) <= 0) return null;
  const result: Point[][] = [];
  for (const { x, y, width, height } of slots) {
    const quad: Point[] = [];
    for (const [u, v] of [[x, y], [x + width, y], [x + width, y + height], [x, y + height]]) {
      const p = applyHomography(h, u, v);
      if (!p || p.some(value => Math.abs(value) > 3)) return null;
      quad.push(p);
    }
    result.push(quad);
  }
  return result;
}
