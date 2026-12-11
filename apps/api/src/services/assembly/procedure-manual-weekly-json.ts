import {
  clampOverlayRatio, clipOverlayLineToCrop, projectOverlayElementToCrop,
  type OverlayBBox, type OverlayPoint, type ProcedureManualPrintPage,
} from '@raspi-system/shared-types';
import sharp from 'sharp';

import { AssemblyProcedureImageStorage } from '../../lib/assembly-procedure-image-storage.js';
import { readAssemblyProcedureAssetAsJpeg } from './procedure-asset-jpeg.js';
import { isProcedureManualPrintLandscape } from './procedure-manual-pdf.js';

type PageJson = {
  ページ: number;
  用紙: 'A4 縦' | 'A4 横';
  写真: { ファイル: string; 位置: number[] }[];
  文字: { 文: string; 位置: number[] }[];
  矢印: { 始点: number[]; 終点: number[]; 色: string }[];
  囲み: { 形: '四角' | '丸'; 位置: number[]; 色: string }[];
};

function round(ratio: number) {
  return Math.round(clampOverlayRatio(ratio) * 10_000) / 10_000;
}

function position({ xRatio, yRatio, widthRatio, heightRatio }: OverlayBBox) {
  return [xRatio, yRatio, widthRatio, heightRatio].map(round);
}

function point({ xRatio, yRatio }: OverlayPoint) {
  return [round(xRatio), round(yRatio)];
}

function comparePosition(a: OverlayBBox, b: OverlayBBox) {
  return a.yRatio - b.yRatio || a.xRatio - b.xRatio;
}

export async function buildWeeklyProcedureManualPages(pages: ProcedureManualPrintPage[]) {
  const photos = new Map<string, Buffer>();
  const pathsByAsset = new Map<string, string>();
  const backgrounds = new Map<string, { size: { width: number; height: number }; filename?: string }>();
  const pageJson: PageJson[] = [];

  for (const [index, page] of pages.entries()) {
    const pageNumber = index + 1;
    let background = backgrounds.get(page.pageUrl);
    if (!background) {
      const { buffer } = await AssemblyProcedureImageStorage.readImage(page.pageUrl);
      const image = sharp(buffer);
      const { format, autoOrient: size } = await image.metadata();
      // Blank canvases are white PNGs and have no persisted source-kind field.
      const blank = format === 'png' && (await image.stats()).channels.every(({ min }) => min === 255);
      background = { size };
      if (!blank) {
        background.filename = `photos/p${pageNumber}_0.jpg`;
        photos.set(background.filename, format === 'jpeg' ? buffer : await image.autoOrient().jpeg().toBuffer());
      }
      backgrounds.set(page.pageUrl, background);
    }

    const json: PageJson = {
      ページ: pageNumber,
      用紙: isProcedureManualPrintLandscape(background.size, page.crop) ? 'A4 横' : 'A4 縦',
      写真: background.filename ? [{ ファイル: background.filename, 位置: [0, 0, 1, 1] }] : [],
      文字: [], 矢印: [], 囲み: [],
    };
    const visible = page.overlays
      .flatMap((source) => {
        const overlay = page.crop ? projectOverlayElementToCrop(source, page.crop) : source;
        return overlay ? [{ source, overlay }] : [];
      })
      .sort((a, b) => comparePosition(a.overlay.bbox, b.overlay.bbox));

    // Allocate names in bands of one decimal place, independently of JSON display order.
    const images = visible
      .flatMap(({ overlay }) => overlay.kind === 'IMAGE' ? [overlay] : [])
      .sort((a, b) => Math.round(a.bbox.yRatio * 10) - Math.round(b.bbox.yRatio * 10)
        || a.bbox.xRatio - b.bbox.xRatio);
    let photoNumber = 0;
    for (const overlay of images) {
      if (pathsByAsset.has(overlay.assetId)) continue;
      const asset = page.assets[overlay.assetId];
      if (!asset?.contentType.startsWith('image/')) throw new Error('要領書の元写真が見つかりません');
      const filename = `photos/p${pageNumber}_${++photoNumber}.jpg`;
      photos.set(filename, await readAssemblyProcedureAssetAsJpeg(asset));
      pathsByAsset.set(overlay.assetId, filename);
    }

    for (const { source, overlay } of visible) {
      const bbox = position(overlay.bbox);
      if (overlay.kind === 'IMAGE') {
        json.写真.push({ ファイル: pathsByAsset.get(overlay.assetId)!, 位置: bbox });
      } else if (overlay.kind === 'TEXT') {
        json.文字.push({ 文: overlay.text, 位置: bbox });
      } else if (source.kind === 'SHAPE') {
        const color = source.strokeColor ?? '#0f172a';
        if (source.shape === 'ARROW' || source.shape === 'LINE') {
          const { xRatio, yRatio, widthRatio, heightRatio } = source.bbox;
          const line = {
            start: source.start ?? { xRatio, yRatio },
            end: source.end ?? { xRatio: xRatio + widthRatio, yRatio: yRatio + heightRatio },
          };
          const clipped = page.crop ? clipOverlayLineToCrop(line, page.crop) : line;
          if (clipped) json.矢印.push({ 始点: point(clipped.start), 終点: point(clipped.end), 色: color });
        } else {
          json.囲み.push({ 形: source.shape === 'ELLIPSE' ? '丸' : '四角', 位置: bbox, 色: color });
        }
      }
    }
    pageJson.push(json);
  }
  return { pageJson, photos };
}
