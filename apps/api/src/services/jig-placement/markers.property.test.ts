import { readFile } from 'node:fs/promises';

import { assert, integer, property } from 'fast-check';
import sharp from 'sharp';
import { expect, it } from 'vitest';

import { detectMarkers, projectSlots } from './markers.js';

const width = 800, height = 600;
const positions = [[90, 80], [710, 80], [710, 510], [90, 510]];
const slot = { x: 0.25, y: 0.3, width: 0.45, height: 0.4 };

// 検出側の射影計算とは独立した既知の変換と逆写像でJPEGを合成する。
function warp(x: number, y: number) {
  const w = 1 + 0.00012 * x;
  return [(x - 0.06 * y + 42) / w, (0.05 * x + y + 14) / w];
}

async function synthetic(live: boolean, count = 4, dim = false, gradient = false) {
  const pixels = Buffer.alloc(width * height, 255);
  const marks = await Promise.all(positions.slice(0, count).map(async (_, i) => {
    const svg = await readFile(new URL(
      `../../../../../docs/plans/jig-placement-markers/${i + 1}.svg`, import.meta.url));
    return sharp(svg).resize(80, 80).removeAlpha().greyscale().raw().toBuffer();
  }));
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const x = live ? (u - 42 + 0.06 * (v - 14)) / (1.003 - 0.00012 * (u + 0.06 * v)) : u;
      const y = live ? v * (1 + 0.00012 * x) - 0.05 * x - 14 : v;
      for (let i = 0; i < marks.length; i++) {
        const a = Math.floor(x - positions[i][0] + 40), b = Math.floor(y - positions[i][1] + 40);
        if (a >= 0 && a < 80 && b >= 0 && b < 80) pixels[v * width + u] = marks[i][b * 80 + a];
      }
    }
  }
  if (gradient) {
    for (let i = 0; i < pixels.length; i++) {
      pixels[i] = Math.round(pixels[i] * (1 - 0.65 * (i % width) / (width - 1)));
    }
  }
  // 暗い段取場: 白を110、黒を40に寄せる。
  if (dim) for (let i = 0; i < pixels.length; i++) pixels[i] = 40 + Math.round(pixels[i] * 70 / 255);
  return sharp(pixels, { raw: { width, height, channels: 1 } }).jpeg().toBuffer();
}

function checkPoint(point: number[], expected: number[]) {
  expect(Math.hypot(point[0] * width - expected[0], point[1] * height - expected[1])).toBeLessThan(3);
}

it('射影した印刷用マークの中心をID順に3px未満の誤差で検出する', async () => {
  const live = await detectMarkers(await synthetic(true));
  expect(live).toHaveLength(4);
  positions.forEach(([x, y], i) => checkPoint(live![i], warp(x, y)));
});

it('暗く写っても4つのマークを読む', async () => {
  const live = await detectMarkers(await synthetic(true, 4, true));
  expect(live).toHaveLength(4);
  positions.forEach(([x, y], i) => checkPoint(live![i], warp(x, y)));
});

it('基準写真の枠の四隅をライブ画像の対応点に移す', async () => {
  const saved = await detectMarkers(await synthetic(false));
  const live = await detectMarkers(await synthetic(true));
  const corners = projectSlots(saved, live, [slot]);
  expect(corners).toHaveLength(1);
  [[200, 180], [560, 180], [560, 420], [200, 420]].forEach(([x, y], i) =>
    checkPoint(corners![0][i], warp(x, y)));
});

it('写真か映像が3個以下、または旧配置なら補正しない', async () => {
  const full = await detectMarkers(await synthetic(false));
  expect(full).toHaveLength(4);
  for (let n = 0; n < 4; n++) {
    const missing = await detectMarkers(await synthetic(true, n));
    expect(missing).toHaveLength(n);
    expect(projectSlots(full, missing, [slot])).toBeNull();
    expect(projectSlots(missing, full, [slot])).toBeNull();
  }
});

it('同じ4点なら任意の枠が元の位置に残る', () => {
  const marks: [number, number][] = positions.map(([x, y]) => [x / width, y / height]);
  const unit = integer({ min: 0, max: 999 }).map(n => n / 1000);
  assert(property(unit, unit, (x, y) => {
    const quad = projectSlots(marks, marks, [{ x, y, width: 1 - x, height: 1 - y }])![0];
    [[x, y], [1, y], [1, 1], [x, 1]].forEach(([u, v], i) => {
      expect(quad[i][0]).toBeCloseTo(u, 8);
      expect(quad[i][1]).toBeCloseTo(v, 8);
    });
  }));
});

it('左端から右端へ明るさが35%まで落ちても4種類を読む', async () => {
  const live = await detectMarkers(await synthetic(true, 4, false, true));
  expect(live).toHaveLength(4);
  positions.forEach(([x, y], i) => checkPoint(live![i], warp(x, y)));
});

it('左右反転・隣接する2点の交換・極端な圧縮は補正しない', () => {
  const marks: [number, number][] = positions.map(([x, y]) => [x / width, y / height]);
  expect(projectSlots(marks, marks.map(([x, y]) => [1 - x, y]), [slot])).toBeNull();
  expect(projectSlots(marks, [marks[1], marks[0], marks[2], marks[3]], [slot])).toBeNull();
  expect(projectSlots(marks, marks.map(([x, y]) => [x, y * 0.01]), [slot])).toBeNull();
});
