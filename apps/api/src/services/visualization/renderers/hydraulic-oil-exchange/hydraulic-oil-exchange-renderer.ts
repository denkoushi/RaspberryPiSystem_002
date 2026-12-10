import sharp from 'sharp';
import { normalizeMachineNameForSignage } from '../../../signage/kiosk-progress-overview/progress-overview-signage-format.js';
import { daysBetween, formatCyclePill } from '../../data-sources/hydraulic-oil-exchange/cycle-date.js';
import type { RenderConfig, RenderOutput, TableVisualizationData, VisualizationData } from '../../visualization.types.js';
import { escapeSvgText } from '../_design-system/index.js';
import { dark } from '../../shared/signage-dark.js';
import type { Renderer } from '../renderer.interface.js';

type Row = TableVisualizationData['rows'][number];


function tw(value: string, size: number): number {
  return [...value].reduce((w, ch) => w + (/[A-Z]/.test(ch) ? 0.66 : /[0-9]/.test(ch) ? 0.58 : ch === ' ' ? 0.25 : ch.codePointAt(0)! <= 0xff ? 0.52 : 1), 0) * size;
}

function fit(value: string, width: number, size: number, minRatio = 0.78): { text: string; size: number } {
  const full = tw(value, 1);
  const fitted = Math.min(size, width / Math.max(full, 0.01));
  if (fitted >= size * minRatio) return { text: value, size: fitted };
  const small = size * minRatio;
  let r = '';
  for (const ch of value) { if (tw(`${r}${ch}…`, small) > width) break; r += ch; }
  return { text: `${r}…`, size: small };
}

const C = {
  bg: dark.bg, poolA: dark.poolA, poolB: dark.poolB,
  ink: dark.ink, sub: dark.sub, mute: dark.mute, hair: '#ffffff',
  overdue: dark.red, soon: dark.amber, ok: dark.green, none: dark.mute,
};
const stateColor = (st: unknown) => (st === 'overdue' ? C.overdue : st === 'soon' ? C.soon : st === 'ok' ? C.ok : C.none);
const dateText = (v: unknown) => String(v ?? '—').replaceAll('-', '/');
const machineName = (r: Row) => normalizeMachineNameForSignage(String(r.machineName ?? ''));

const TINTED = new Set(['overdue', 'soon', 'ok']);

/** Height and grid of the "次回から" tiles. */
function noneLayout(count: number, areaW: number, hasRecords: boolean, rail: boolean, s: number) {
  const gap = 16 * s;
  const cols = Math.max(4, Math.floor((areaW + gap) / ((count > 30 && !rail ? 214 : 200) * s + gap)));
  const tileH = (hasRecords ? 64 : 84) * s;
  const rows = Math.ceil(count / cols);
  const headH = 56 * s;
  return { cols, tileH, rows, headH, gap, height: count ? headH + rows * tileH + (rows - 1) * gap : 0 };
}

/**
 * Ring placement inside a big/mid record card, in card-local coordinates.
 * `bodyTop` is the distance from the card's top edge to where the ring area starts.
 */
function ringLayout(cw: number, ch: number, big: boolean, bodyTop: number, s: number): { R: number; cx: number; cy: number } {
  const ins = (big ? 30 : 24) * s;
  const bodyBottom = ch - ins;
  if (cw < ch * 1.15) {
    const datesH = (big ? 28 : 23) * s * 2.7;
    const R = Math.min((bodyBottom - datesH - bodyTop) / 2 - 8 * s, (cw - ins * 2) / 2 - 10 * s);
    return { R, cx: cw / 2, cy: bodyTop + (bodyBottom - datesH - bodyTop) / 2 };
  }
  const R = Math.min((bodyBottom - bodyTop) / 2 - 6 * s, cw * 0.22);
  return { R, cx: ins + R + 8 * s, cy: (bodyTop + bodyBottom) / 2 };
}

/** Ring radius a record card can hold, using the largest name size (actual names are never larger). */
function ringRadius(cw: number, ch: number, big: boolean, withSub: boolean, s: number): number {
  const ins = (big ? 30 : 24) * s;
  return ringLayout(cw, ch, big, ins + (big ? 40 : 32) * s * 0.9 + (withSub ? 36 * s : 0) + 26 * s, s).R;
}

type CardPlan = { c: number; cw: number; ch: number; gap: number; ring: boolean; big: boolean };

/** Ring cards when each ring can be drawn legibly; otherwise compact cards as wide as the height allows. */
function planCards(count: number, w: number, h: number, withSub: boolean, s: number): CardPlan {
  let best: (CardPlan & { score: number }) | null = null;
  const gap = 24 * s;
  for (let c = 1; c <= 8; c++) {
    const rows = Math.ceil(count / c);
    const cw0 = (w - gap * (c - 1)) / c;
    const ch = Math.min((h - gap * (rows - 1)) / rows, 460 * s);
    const cw = rows === 1 ? Math.min(cw0, ch * 1.3) : cw0;
    const big = ch >= 300 * s && cw >= 220 * s;
    if (ch < 230 * s || ringRadius(cw, ch, big, withSub && c <= 6, s) < 56 * s) continue;
    const score = Math.min(cw0, ch * 1.25);
    if (!best || score > best.score) best = { c, cw, ch, gap, ring: true, big, score };
  }
  if (best) return best;
  const cgap = 16 * s;
  const compact = (c: number) => {
    const rows = Math.ceil(count / c);
    return { c, cw: (w - cgap * (c - 1)) / c, ch: (h - cgap * (rows - 1)) / rows, gap: cgap, ring: false, big: false };
  };
  for (let c = 1; c < 8; c++) if (compact(c).ch >= 112 * s) return compact(c);
  return compact(8);
}

export function buildHydraulicOilExchangeSvg(data: VisualizationData, config: RenderConfig): string {
  const { width, height } = config;
  const s = width / 1920;
  const F = `font-family="Noto Sans CJK JP, sans-serif"`;
  const T = (v: unknown, x: number, y: number, size: number, color = C.ink, weight = 400, anchor = 'start', extra = '') =>
    `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}" text-anchor="${anchor}"${extra}>${escapeSvgText(String(v ?? ''))}</text>`;
  const defs = `<defs>
    <radialGradient id="pa" cx="0.12" cy="0.08" r="0.75"><stop offset="0" stop-color="${C.poolA}" stop-opacity="0.85"/><stop offset="1" stop-color="${C.poolA}" stop-opacity="0"/></radialGradient>
    <radialGradient id="pb" cx="0.92" cy="0.95" r="0.7"><stop offset="0" stop-color="${C.poolB}" stop-opacity="0.8"/><stop offset="1" stop-color="${C.poolB}" stop-opacity="0"/></radialGradient>
    <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.085"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.03"/></linearGradient>
    <linearGradient id="edge" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.30"/><stop offset="0.45" stop-color="#ffffff" stop-opacity="0.07"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.12"/></linearGradient>
    <linearGradient id="tileGlass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity="0.05"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.022"/></linearGradient>
    ${['overdue', 'soon', 'ok'].map((st) => `<radialGradient id="tint-${st}" cx="0" cy="0" r="1.1"><stop offset="0" stop-color="${stateColor(st)}" stop-opacity="${st === 'ok' ? 0.10 : st === 'soon' ? 0.14 : 0.22}"/><stop offset="1" stop-color="${stateColor(st)}" stop-opacity="0"/></radialGradient>`).join('')}
    <filter id="glow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="${9 * s}"/></filter>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="140%"><feGaussianBlur stdDeviation="${18 * s}"/></filter>
  </defs>`;
  const frame = (content: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" ${F}>${defs}
    <rect width="100%" height="100%" fill="${C.bg}"/>
    <rect width="100%" height="100%" fill="url(#pa)"/><rect width="100%" height="100%" fill="url(#pb)"/>
    ${content}</svg>`;

  const pad = 64 * s;
  const today = String(data.metadata?.today ?? '').replaceAll('-', '/');
  if (data.kind !== 'table') return frame(T('可視化データが不正です', width / 2, height / 2, 40 * s, C.sub, 400, 'middle'));
  if (data.metadata?.error) return frame(T(`データ取得エラー: ${data.metadata.error}`, width / 2, height / 2, 32 * s, C.sub, 400, 'middle'));

  const counts = (data.metadata?.counts ?? {}) as Record<string, unknown>;
  const all = data.rows.slice(0, 48);
  const rec = all.filter((r) => r.state !== 'none');
  const none = all.filter((r) => r.state === 'none');
  const stats = [
    { state: 'overdue', label: '超過' },
    { state: 'soon', label: '30日以内' },
    { state: 'ok', label: '余裕あり' },
  ];

  // Rail layout when few cards carry data; a top band when many do (so cards get the full width).
  const withSub = rec.some((r) => r.equipmentManagementNumber || r.subText);
  const railW = width - pad * 2 - 440 * s;
  const railNoneH = noneLayout(none.length, railW, rec.length > 0, true, s).height;
  const rail = rec.length === 0
    || (rec.length <= 16 && planCards(rec.length, railW, height - pad * 2 - (railNoneH ? railNoneH + 40 * s : 0), withSub, s).ring);
  let head = '';
  let area: { x: number; y: number; w: number; h: number };
  if (rail) {
    const rw = 440 * s;
    head += T('作動油交換', pad, pad + 64 * s, 72 * s, C.ink, 700, 'start', ` letter-spacing="${2 * s}"`);
    head += T(today, pad + 4 * s, pad + 118 * s, 30 * s, C.sub, 400, 'start', ` letter-spacing="${3 * s}"`);
    const rowH = 190 * s;
    const statTop = height - pad - rowH * 3;
    const right = pad + rw - 56 * s;
    stats.forEach((st, i) => {
      const y = statTop + i * rowH;
      const n = Number(counts[st.state] ?? 0);
      const col = n > 0 ? stateColor(st.state) : C.mute;
      const base = y + rowH - 44 * s;
      head += `<line x1="${pad}" y1="${y}" x2="${right}" y2="${y}" stroke="${C.hair}" stroke-opacity="0.12" stroke-width="${1.5 * s}"/>`;
      head += `<circle cx="${pad + 9 * s}" cy="${base - 11 * s}" r="${8 * s}" fill="${stateColor(st.state)}"${n > 0 ? '' : ' fill-opacity="0.35"'}/>`;
      head += T(st.label, pad + 30 * s, base, 32 * s, n > 0 ? C.ink : C.sub, 400);
      if (n > 0) head += `<text x="${right}" y="${base + 6 * s}" font-size="${136 * s}" font-weight="700" fill="${col}" text-anchor="end" filter="url(#glow)" opacity="0.5">${n}</text>`;
      head += `<text x="${right}" y="${base + 6 * s}" font-size="${136 * s}" font-weight="700" fill="${col}" text-anchor="end" letter-spacing="${-4 * s}">${n}</text>`;
    });
    head += `<line x1="${pad}" y1="${height - pad}" x2="${right}" y2="${height - pad}" stroke="${C.hair}" stroke-opacity="0.12" stroke-width="${1.5 * s}"/>`;
    area = { x: pad + rw, y: pad, w: width - pad * 2 - rw, h: height - pad * 2 };
  } else {
    head += T('作動油交換', pad, pad + 56 * s, 60 * s, C.ink, 700, 'start', ` letter-spacing="${2 * s}"`);
    head += T(today, pad + 340 * s, pad + 54 * s, 28 * s, C.sub, 400, 'start', ` letter-spacing="${3 * s}"`);
    let x = width - pad;
    for (const st of [...stats].reverse()) {
      const n = Number(counts[st.state] ?? 0);
      const col = n > 0 ? stateColor(st.state) : C.mute;
      const lw = tw(st.label, 26 * s);
      head += T(st.label, x, pad + 54 * s, 26 * s, n > 0 ? C.ink : C.sub, 400, 'end');
      head += `<text x="${x - lw - 14 * s}" y="${pad + 58 * s}" font-size="${72 * s}" font-weight="700" fill="${col}" text-anchor="end">${n}</text>`;
      x -= lw + 14 * s + tw(String(n), 72 * s) + 56 * s;
    }
    area = { x: pad, y: pad + 108 * s, w: width - pad * 2, h: height - pad * 2 - 108 * s };
  }

  if (all.length === 0) return frame(head + T('作動油交換の記録はありません', area.x + area.w / 2, area.y + area.h / 2, 40 * s, C.sub, 400, 'middle'));

  // "次回から" tiles (no record yet): compact glass chips under a small heading.
  const g = 16 * s;
  let noneSvg = '';
  let noneH = 0;
  if (none.length) {
    const { cols, tileH, headH, height: tilesH } = noneLayout(none.length, area.w, rec.length > 0, rail, s);
    noneH = tilesH;
    const y0 = area.y + area.h - noneH;
    const tileW = (area.w - g * (cols - 1)) / cols;
    noneSvg += T('次回から', area.x, y0 + 30 * s, 28 * s, C.sub, 700, 'start', ` letter-spacing="${2 * s}"`);
    noneSvg += T(none.length, area.x + tw('次回から', 28 * s) + 18 * s, y0 + 30 * s, 28 * s, C.mute, 700);
    noneSvg += `<line x1="${area.x + tw('次回から', 28 * s) + 34 * s + tw(String(none.length), 28 * s)}" y1="${y0 + 20 * s}" x2="${area.x + area.w}" y2="${y0 + 20 * s}" stroke="${C.hair}" stroke-opacity="0.08" stroke-width="${1.5 * s}"/>`;
    none.forEach((r, i) => {
      const x = area.x + (i % cols) * (tileW + g);
      const y = y0 + headH + Math.floor(i / cols) * (tileH + g);
      const nm = fit(machineName(r), tileW - 40 * s, (rec.length ? 25 : 30) * s, 0.55);
      noneSvg += `<g data-card="${rec.length + i}"><rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="${tileH / 2.6}" fill="url(#tileGlass)" stroke="${C.hair}" stroke-opacity="0.09" stroke-width="${1.5 * s}"/>`
        + T(nm.text, x + 20 * s, y + tileH / 2 + nm.size * 0.36, nm.size, '#c9d2dd', 400) + '</g>';
    });
  }

  // Cards for machines with an exchange record.
  let recSvg = '';
  if (rec.length) {
    const rh = area.h - (noneH ? noneH + 40 * s : 0);
    const best = planCards(rec.length, area.w, rh, withSub, s);
    const { cw, ch, gap, big } = best;
    const mid = best.ring && !big;
    const shadows: string[] = [];
    rec.forEach((r, i) => {
      const x = area.x + (i % best.c) * (cw + gap);
      const y = area.y + Math.floor(i / best.c) * (ch + gap);
      const col = stateColor(r.state);
      const rad = (big ? 34 : mid ? 26 : 20) * s;
      shadows.push(`<rect x="${x + 10 * s}" y="${y + 22 * s}" width="${cw - 20 * s}" height="${ch - 10 * s}" rx="${rad}" fill="#000000" fill-opacity="0.55"/>`);
      const ins = (big ? 30 : mid ? 24 : 18) * s;
      const remaining = typeof r.remainingDays === 'number' ? r.remainingDays : null;
      const over = remaining !== null && remaining < 0;
      const cycle = formatCyclePill(String(r.cycle ?? '')) || '—';
      const pf = (big ? 24 : mid ? 21 : 18) * s;
      const pw = Math.max(pf * 2.4, tw(cycle, pf) + pf * 1.4);
      const ph = pf * 1.75;
      const pillBeside = (big || mid) && cw >= ch * 1.15;
      const nameMax = cw - ins * 2 - (pillBeside ? pw + 14 * s : 0);
      const nm = fit(machineName(r), nameMax, (big ? 40 : mid ? 32 : Math.min(26 * s, ch * 0.2) / s) * s, 0.42);
      const top = y + ins;
      let body = `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="${rad}" fill="url(#glass)"/>`
        + (TINTED.has(String(r.state)) ? `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="${rad}" fill="url(#tint-${String(r.state)})"/>` : '')
        + `<rect x="${x}" y="${y}" width="${cw}" height="${ch}" rx="${rad}" fill="none" stroke="${r.state === 'overdue' ? C.overdue : 'url(#edge)'}" stroke-opacity="${r.state === 'overdue' ? 0.7 : 1}" stroke-width="${1.6 * s}"/>`;
      body += T(nm.text, x + ins, top + nm.size * 0.9, nm.size, C.ink, 700);
      const pill = (px: number, baseline: number) => `<rect x="${px}" y="${baseline - ph * 0.74}" width="${pw}" height="${ph}" rx="${ph / 2}" fill="#ffffff" fill-opacity="0.06" stroke="${C.hair}" stroke-opacity="0.16" stroke-width="${1.2 * s}"/>`
        + T(cycle, px + pw / 2, baseline - ph * 0.74 + ph * 0.7, pf, C.sub, 700, 'middle');
      if (pillBeside) body += pill(x + cw - ins - pw, top + nm.size * 0.9);
      const sub = [r.equipmentManagementNumber, r.subText].filter(Boolean).join('・');
      let subH = 0;
      if (sub && (big || mid) && best.c <= 6) {
        const st = fit(sub, cw - ins * 2, (big ? 22 : 19) * s, 0.9);
        body += T(st.text, x + ins, top + nm.size * 0.9 + 36 * s, st.size, C.sub, 400);
        subH = 36 * s;
      }
      const last = escapeSvgText(dateText(r.lastDate));
      const next = escapeSvgText(dateText(r.nextDate));
      if (big || mid) {
        // Ring: the arc is the share of the cycle still left (full and red when overdue).
        const bodyTop = top + nm.size * 0.9 + subH + 26 * s;
        const bodyBottom = y + ch - ins;
        const vertical = cw < ch * 1.15;
        const dsz0 = (big ? 28 : 23) * s;
        const total = r.lastDate && r.nextDate ? daysBetween(String(r.lastDate), String(r.nextDate)) : 0;
        const frac = remaining === null || total <= 0 ? 0 : over ? 1 : Math.max(0.02, Math.min(1, remaining / total));
        const ring = ringLayout(cw, ch, big, bodyTop - y, s);
        const R = ring.R;
        const cx = x + ring.cx;
        const cy = y + ring.cy;
        const sw = Math.max(8 * s, R * 0.085);
        const circ = 2 * Math.PI * R;
        const arc = `stroke-dasharray="${circ * frac} ${circ}" transform="rotate(-90 ${cx} ${cy})" stroke-linecap="round"`;
        body += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="#000000" fill-opacity="0.18"/>`;
        body += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="#ffffff" stroke-opacity="0.08" stroke-width="${sw}"/>`;
        if (frac > 0) {
          body += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${col}" stroke-width="${sw * 1.8}" ${arc} filter="url(#glow)" opacity="0.6"/>`;
          body += `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${col}" stroke-width="${sw}" ${arc}/>`;
        }
        const num = remaining === null ? '—' : String(Math.abs(remaining));
        const nsz = Math.min(R * 0.6, (R * 1.35) / (num.length * 0.6));
        const usz = Math.max(17 * s, R * 0.19);
        const nb = cy + nsz * 0.34;
        body += `<text x="${cx}" y="${nb}" font-size="${nsz}" font-weight="700" fill="${col}" text-anchor="middle" letter-spacing="${-1.5 * s}">${num}</text>`;
        if (remaining !== null && !over) body += T('あと', cx, nb - nsz * 0.86 - usz * 0.15, usz, C.sub, 400, 'middle');
        if (remaining !== null) body += T(over ? '日超過' : '日', cx, nb + usz * 1.45, usz, over ? C.overdue : C.sub, 700, 'middle');
        if (vertical) {
          const dsz = Math.min(dsz0, (cw - ins * 2) / tw(`→ ${next}`, 1), (cw - ins * 2 - pw - 10 * s) / tw(last, 1));
          const dy = bodyBottom - dsz * 0.2;
          body += T(last, x + ins, dy - dsz * 1.4, dsz, C.sub, 400);
          body += T(`→ ${next}`, x + ins, dy, dsz, over ? C.overdue : C.ink, 700);
          body += pill(x + cw - ins - pw, dy - dsz * 1.4);
        } else {
          const dx = cx + R + 36 * s;
          const dsz = Math.min(dsz0 * 1.1, (x + cw - ins - dx) / tw(`→ ${next}`, 1));
          body += T(last, dx + tw('→ ', dsz), cy - dsz * 0.45, dsz, C.sub, 400);
          body += T(`→ ${next}`, dx, cy + dsz * 1.1, dsz, over ? C.overdue : C.ink, 700);
        }
      } else {
        // Compact: name row, remaining days, then one line of dates.
        const dsz = Math.min(17 * s, (cw - ins * 2) / tw(`${last} → ${next}`, 1));
        const dy = y + ch - ins * 0.85;
        const num = remaining === null ? '—' : String(Math.abs(remaining));
        const nameBase = top + nm.size * 0.9;
        const ny = dy - dsz * 1.75;
        const usz = (over ? 16 : 18) * s;
        const unit = remaining === null ? '' : over ? '日超過' : '日';
        const room = ny - nameBase;
        // 「あと」 sits above the number when there is height for it, otherwise in front of it.
        const stacked = remaining !== null && !over && room >= 64 * s;
        const inline = remaining !== null && !over && !stacked;
        const numRoom = cw - ins * 2 - pw - 12 * s - tw(unit, usz) - 3 * s - (inline ? tw('あと ', 15 * s) : 0);
        const nsz = Math.max(20 * s, Math.min(58 * s, (room - (stacked ? 19 * s : 6 * s)) / 0.74, numRoom / (num.length * 0.6)));
        body += pill(x + cw - ins - pw, ny - 2 * s);
        if (stacked) body += T('あと', x + ins + 2 * s, ny - nsz * 0.74, 15 * s, C.sub, 400);
        body += `<text x="${x + ins}" y="${ny}" fill="${col}">${inline ? `<tspan font-size="${15 * s}" fill="${C.sub}">あと </tspan>` : ''}<tspan font-size="${nsz}" font-weight="700" letter-spacing="${-1 * s}">${num}</tspan><tspan font-size="${usz}" font-weight="700" dx="${3 * s}">${unit}</tspan></text>`;
        body += `<text x="${x + ins}" y="${dy}" font-size="${dsz}"><tspan fill="${C.sub}">${last} </tspan><tspan fill="${over ? C.overdue : C.ink}" font-weight="700">→ ${next}</tspan></text>`;
      }
      recSvg += `<g data-card="${i}">${body}</g>`;
    });
    recSvg = `<g filter="url(#shadow)">${shadows.join('')}</g>` + recSvg;
  }
  return frame(head + recSvg + noneSvg);
}

export class HydraulicOilExchangeRenderer implements Renderer {
  readonly type = 'hydraulic_oil_exchange';

  async render(data: VisualizationData, config: RenderConfig): Promise<RenderOutput> {
    const svg = buildHydraulicOilExchangeSvg(data, config);
    const buffer = await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
    return { buffer, contentType: 'image/jpeg' };
  }
}
