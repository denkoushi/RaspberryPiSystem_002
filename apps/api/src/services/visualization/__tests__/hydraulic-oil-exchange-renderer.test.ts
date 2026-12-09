import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildHydraulicOilExchangeSvg, HydraulicOilExchangeRenderer } from '../renderers/hydraulic-oil-exchange/hydraulic-oil-exchange-renderer.js';
import type { TableVisualizationData } from '../visualization.types.js';

const config = { width: 1920, height: 1080 };
const data: TableVisualizationData = {
  kind: 'table', columns: [], rows: [
    { equipmentManagementNumber: 'M1', machineName: 'ｍｃ-１', subText: 'MC', cycle: '半年１回', state: 'overdue', remainingDays: -12, lastDate: '2026-04-16', nextDate: '2026-10-16' },
    { equipmentManagementNumber: 'M2', machineName: '旋盤', cycle: '年１回', state: 'ok', remainingDays: 90, lastDate: '2026-01-26', nextDate: '2027-01-26' },
  ], metadata: { today: '2026-10-28', counts: { overdue: 1, soon: 0, ok: 1, unknown: 0 } },
};
const recorded = (i: number, name = `MC${String(i).padStart(2, '0')}`) => ({ ...data.rows[i % 2], machineName: name });
const none = (i: number, name = `NX${String(i).padStart(2, '0')}`) => ({ equipmentManagementNumber: `N${i}`, machineName: name, state: 'none', cycle: null });
const build = (rows: TableVisualizationData['rows']) => buildHydraulicOilExchangeSvg({ ...data, rows }, config);
const cardRects = (svg: string) => [...svg.matchAll(/<g data-card="(\d+)"><rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)]
  .map((m) => ({ index: Number(m[1]), x: Number(m[2]), y: Number(m[3]), w: Number(m[4]), h: Number(m[5]) }));
const titleX = (svg: string) => Number(svg.match(/<text x="([^"]+)"[^>]*>作動油交換<\/text>/)?.[1]);

describe('HydraulicOilExchangeRenderer', () => {
  it('renders a 1920x1080 JPEG', async () => {
    const output = await new HydraulicOilExchangeRenderer().render(data, config);
    expect(output.contentType).toBe('image/jpeg');
    expect(Buffer.isBuffer(output.buffer)).toBe(true);
    expect(await sharp(output.buffer).metadata()).toMatchObject({ format: 'jpeg', width: 1920, height: 1080 });
  });

  it('shows normalized names, cycles, urgency, dates and the three counts', () => {
    const svg = buildHydraulicOilExchangeSvg(data, config);
    for (const text of ['>MC-1</text>', '>6M</text>', '>Y</text>', '日超過', 'あと', '2026/10/28', '2026/04/16', '→ 2026/10/16', '>超過</text>', '>30日以内</text>', '>余裕あり</text>']) expect(svg).toContain(text);
    expect(svg).toMatch(/font-size="[^"]+" font-weight="700" fill="#ff6464" text-anchor="end" letter-spacing="[^"]+">1<\/text>/);
    expect(svg).toMatch(/font-size="[^"]+" font-weight="700" fill="#566173" text-anchor="end" letter-spacing="[^"]+">0<\/text>/);
    expect(svg).toMatch(/fill="#3fe0a0" text-anchor="end" letter-spacing="[^"]+">1<\/text>/);
  });

  it('uses the side rail while ring cards fit and the top band otherwise', () => {
    const rail = build([...Array.from({ length: 3 }, (_, i) => recorded(i)), ...Array.from({ length: 34 }, (_, i) => none(i))]);
    const band = build(Array.from({ length: 16 }, (_, i) => recorded(i)));
    expect(rail).toContain('stroke-dasharray');
    expect(titleX(rail)).toBe(64);
    expect(titleX(band)).toBe(64);
    const railTitleY = Number(rail.match(/<text x="64" y="([^"]+)"[^>]*>作動油交換/)?.[1]);
    const bandTitleY = Number(band.match(/<text x="64" y="([^"]+)"[^>]*>作動油交換/)?.[1]);
    expect(railTitleY).toBe(128);
    expect(bandTitleY).toBe(120);
    // band: the three counts share the header baseline; rail: they are stacked in rows
    const baselines = (svg: string) => ['超過', '30日以内', '余裕あり'].map((l) => svg.match(new RegExp(`<text x="[^"]+" y="([^"]+)"[^>]*>${l}</text>`))?.[1]);
    expect(new Set(baselines(band)).size).toBe(1);
    expect(new Set(baselines(rail)).size).toBe(3);
  });

  it('renders 次回から rows as tiles under one heading, without dates or cycle pills', () => {
    const svg = build([...data.rows, ...Array.from({ length: 6 }, (_, i) => none(i))]);
    expect(cardRects(svg)).toHaveLength(8);
    expect(svg.match(/>次回から<\/text>/g)).toHaveLength(1);
    expect(svg).toMatch(/>6<\/text>/);
    expect(svg.match(/→ /g)).toHaveLength(2);
    expect(svg.match(/data-card="[0-7]"/g)).toHaveLength(8);
    const tiles = svg.split('<g data-card="2">')[1];
    expect(tiles).not.toMatch(/→|\d{4}\/\d{2}\/\d{2}|>(6M|Y)</);
    expect(svg).not.toContain('半年');
  });

  it.each([1, 3, 37, 48, 49])('keeps every card inside 1920x1080 with %i rows (capped at 48)', (count) => {
    const cases: Array<TableVisualizationData['rows']> = [
      Array.from({ length: count }, (_, i) => recorded(i)),
      Array.from({ length: count }, (_, i) => (i < 3 ? recorded(i) : none(i))),
    ];
    for (const rows of cases) {
      const svg = build(rows);
      const rects = cardRects(svg);
      expect(rects).toHaveLength(Math.min(count, 48));
      expect(rects.map((r) => r.index)).toEqual(rects.map((_, i) => i));
      for (const r of rects) {
        expect(r.x).toBeGreaterThanOrEqual(0);
        expect(r.y).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w).toBeLessThanOrEqual(1920);
        expect(r.y + r.h).toBeLessThanOrEqual(1080);
      }
    }
  });

  it('keeps long similar names fully visible in tiles and compact cards', () => {
    const names = ['HCN-4000-NEO-1', 'HCN-4000-NEO-2'];
    const tiles = build([...data.rows, ...names.map((n, i) => none(i, n))]);
    const compact = build([...Array.from({ length: 17 }, (_, i) => recorded(i)), recorded(0, names[0]), recorded(1, names[1])]);
    for (const svg of [tiles, compact]) for (const n of names) expect(svg).toContain(`>${n}</text>`);
  });

  it('ellipsizes a very long Japanese name', () => {
    const svg = build([none(0, '非常に長い日本語の加工機名称がここに入ります本当に長い名前'), ...data.rows]);
    expect(svg).toMatch(/>非常に[^<]*…<\/text>/);
  });

  it('escapes XML and shows unknown cycles as a dash or the raw text', () => {
    const svg = build([
      { machineName: '<&', equipmentManagementNumber: '<&', subText: '"maker"', cycle: '<&', remainingDays: null, state: 'unknown' },
      { machineName: 'A', cycle: null, remainingDays: null, state: 'unknown' },
    ]);
    expect(svg).toContain('&lt;&amp;');
    expect(svg).toContain('>—</text>');
    expect(svg).not.toContain('<&');
  });

  it('keeps text readable and similar names whole for every mix of recorded and 次回から rows', () => {
    const similar = ['HCN-4000-NEO-1', 'HCN-4000-NEO-2', 'INTEGREX_1500U'];
    for (let rec = 0; rec <= 48; rec++) {
      for (const total of [37, 48]) {
        const rows = Array.from({ length: Math.max(total, rec) }, (_, i) => (i < rec ? recorded(i, similar[i % 3]) : none(i, similar[i % 3])));
        const svg = build(rows);
        const sizes = [...svg.matchAll(/font-size="([^"]+)"/g)].map((m) => Number(m[1]));
        expect(Math.min(...sizes), `${rec} recorded of ${total}`).toBeGreaterThanOrEqual(13);
        for (const name of similar) expect(svg, `${rec} recorded of ${total}`).toContain(`>${name}</text>`);
        for (const card of cardRects(svg)) {
          expect(card.x + card.w).toBeLessThanOrEqual(1920);
          expect(card.y + card.h).toBeLessThanOrEqual(1080);
        }
      }
    }
  });

  it('renders empty, error and invalid-kind messages', () => {
    expect(buildHydraulicOilExchangeSvg({ ...data, rows: [] }, config)).toContain('作動油交換の記録はありません');
    expect(buildHydraulicOilExchangeSvg({ ...data, metadata: { error: '<failure>' } }, config)).toContain('データ取得エラー: &lt;failure&gt;');
    expect(buildHydraulicOilExchangeSvg({ kind: 'series', labels: [], datasets: [] }, config)).toContain('可視化データが不正です');
  });
});
