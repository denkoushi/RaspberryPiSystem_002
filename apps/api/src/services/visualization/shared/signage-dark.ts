import { escapeSvgText } from '../renderers/_design-system/index.js';
import { estimateTextWidth } from './loan-inspection-card/instrument-name-text.js';

// 作動油交換レンダラーと同じ配色・光。紫と青は自主検査・持出状況用。
export const dark = {
  bg: '#06080c', poolA: '#0c4a5c', poolB: '#1a2f63',
  ink: '#f1f5f9', sub: '#93a0b2', mute: '#566173',
  red: '#ff6464', amber: '#ffb444', green: '#3fe0a0', violet: '#b79cff', blue: '#7cc4ff',
};
export const darkFont = 'Noto Sans CJK JP, sans-serif';
export const darkSplitPane = Symbol('darkSplitPane');

const tintOpacity = { red: 0.22, amber: 0.14, green: 0.10, violet: 0.16, blue: 0.12 };
export type DarkTint = keyof typeof tintOpacity;

export function darkDefs(extra = ''): string {
  return `<defs>
    <radialGradient id="dark-pa" cx="0.12" cy="0.08" r="0.75"><stop offset="0" stop-color="${dark.poolA}" stop-opacity="0.85"/><stop offset="1" stop-color="${dark.poolA}" stop-opacity="0"/></radialGradient>
    <radialGradient id="dark-pb" cx="0.92" cy="0.95" r="0.7"><stop offset="0" stop-color="${dark.poolB}" stop-opacity="0.8"/><stop offset="1" stop-color="${dark.poolB}" stop-opacity="0"/></radialGradient>
    <linearGradient id="dark-glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.085"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.03"/></linearGradient>
    <linearGradient id="dark-edge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.30"/><stop offset="0.45" stop-color="#ffffff" stop-opacity="0.07"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.12"/></linearGradient>
    <linearGradient id="dark-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.05"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.022"/></linearGradient>
    ${(Object.keys(tintOpacity) as DarkTint[]).map((tint) =>
      `<radialGradient id="dark-${tint}" cx="0" cy="0" r="1.1"><stop offset="0" stop-color="${dark[tint]}" stop-opacity="${tintOpacity[tint]}"/><stop offset="1" stop-color="${dark[tint]}" stop-opacity="0"/></radialGradient>`
    ).join('')}
    ${extra}
  </defs>`;
}

export function darkBackground(): string {
  return `<rect width="100%" height="100%" fill="${dark.bg}"/><rect width="100%" height="100%" fill="url(#dark-pa)"/><rect width="100%" height="100%" fill="url(#dark-pb)"/>`;
}

export function darkCard(x: number, y: number, width: number, height: number, radius: number, tint?: DarkTint, strong = true): string {
  const rect = `x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}"`;
  return `<rect ${rect} fill="url(#dark-${strong ? 'glass' : 'tile'})"/>` +
    (tint ? `<rect ${rect} fill="url(#dark-${tint})"/>` : '') +
    `<rect x="${x + 0.75}" y="${y + 0.75}" width="${Math.max(0, width - 1.5)}" height="${Math.max(0, height - 1.5)}" rx="${radius}" fill="none" stroke="url(#dark-edge)" stroke-width="1.5"${strong ? '' : ' stroke-opacity="0.55"'}/>`;
}

export function darkText(value: string | number, x: number, y: number, size: number, fill = dark.ink, weight = 400, anchor = 'start'): string {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}">${escapeSvgText(String(value))}</text>`;
}

export function fitDarkTextSize(value: string, width: number, size: number): number {
  return size * Math.min(1, Math.max(1, width) / Math.max(1, estimateTextWidth(value, size)));
}
