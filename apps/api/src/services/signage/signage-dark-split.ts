import { drawRaster } from './raster/raster.js';
import { dark, darkBackground, darkDefs, darkFont, darkText } from '../visualization/shared/signage-dark.js';

/** 暗い外枠で描く2分割の組み合わせ(左右どちらでもよい)。 */
const DARK_SPLIT_RENDERER_TYPES = ['measuring_instrument_loan_inspection', 'uninspected_machines'] as const;

export function isDarkSplitRendererPair(left: string, right: string): boolean {
  const types = new Set([left, right]);
  return DARK_SPLIT_RENDERER_TYPES.every((type) => types.has(type));
}

export function computeDarkSplitPaneSize(width: number, height: number) {
  const scale = Math.min(width / 1920, height / 1080);
  const gap = Math.round(12 * scale);
  const paneTop = Math.round(48 * scale);
  return { scale, gap, paneTop, paneWidth: Math.floor((width - gap) / 2), paneHeight: height - paneTop };
}

/** 透過 PNG の左右ペインを、1枚の暗い背景に重ねて JPEG にする。 */
export async function composeDarkSplit(panes: readonly Buffer[], width: number, height: number): Promise<Buffer> {
  const { scale, gap, paneTop, paneWidth, paneHeight } = computeDarkSplitPaneSize(width, height);
  const content = panes.map((pane, index) => {
    const x = index * (paneWidth + gap);
    return darkText('可視化', x + 24 * scale, 38 * scale, 20 * scale, dark.mute, 500) +
      `<image x="${x}" y="${paneTop}" width="${paneWidth}" height="${paneHeight}" href="data:image/png;base64,${pane.toString('base64')}"/>`;
  }).join('');
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg" font-family="${darkFont}">
    ${darkDefs()}${darkBackground()}${content}
    <line x1="${width / 2}" y1="${40 * scale}" x2="${width / 2}" y2="${height - 40 * scale}" stroke="#ffffff" stroke-opacity="0.08"/>
  </svg>`;
  return drawRaster({ svg, format: 'jpeg', quality: 90 });
}
