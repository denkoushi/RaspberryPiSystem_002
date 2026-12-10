import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { darkSplitPane } from '../shared/signage-dark.js';
import { UninspectedMachinesRenderer } from '../renderers/uninspected-machines/uninspected-machines-renderer.js';

vi.mock('sharp', async (importOriginal) => ({
  default: vi.fn((await importOriginal<typeof import('sharp')>()).default),
}));

describe('UninspectedMachinesRenderer', () => {
  it('prints a long number and a long name in full inside four columns', async () => {
    const longName = 'XYZAX_FUSION_NEX_12/15/10';
    const rows = [
      { 番号: '10000379', 名称: longName, 結果: '正常 1 異常 1' },
      ...Array.from({ length: 48 }, (_, i) => ({ 番号: `${10000 + i}`, 名称: `HS3A_${i}`, 結果: i % 5 === 0 ? '未使用' : '正常 2 異常 0' })),
    ];
    await new UninspectedMachinesRenderer().render(
      { kind: 'table', columns: ['番号', '名称', '結果'], rows, metadata: { date: '2026-12-10', totalRunningMachines: 49 } },
      { width: 954, height: 1016, [darkSplitPane]: true },
    );
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    expect(svg).toContain('>10000379</text>');
    expect(svg).toContain(`>${longName}</text>`);
    expect(svg).not.toContain('…');
    expect(svg).not.toContain('...');
    const tiles = [...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="[\d.]+" rx="[\d.]+" fill="url\(#dark-(?:glass|tile)\)"/g)];
    // 使用中39台は4列10段、未使用10台は下に6列2段の小さめのカードで、名前も出す。
    expect(tiles).toHaveLength(49);
    const used = tiles.slice(0, 39);
    const unused = tiles.slice(39);
    expect(new Set(used.map((m) => m[1])).size).toBe(4);
    expect(new Set(used.map((m) => m[2])).size).toBe(10);
    expect(new Set(unused.map((m) => m[1])).size).toBe(6);
    expect(new Set(unused.map((m) => m[2])).size).toBe(2);
    expect(svg).toContain('>HS3A_45</text>');
  });

  it('fills the pane with unused machines before any inspection and prints names in half width', async () => {
    const rows = Array.from({ length: 49 }, (_, i) => ({ 番号: `${30000 + i}`, 名称: i === 0 ? '２ＭＦ－Ｐ' : `M${i}`, 結果: '未使用' }));
    await new UninspectedMachinesRenderer().render(
      { kind: 'table', columns: ['番号', '名称', '結果'], rows, metadata: { date: '2026-12-10' } },
      { width: 954, height: 1032, [darkSplitPane]: true },
    );
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    expect(svg).toContain('>2MF-P</text>');
    const tiles = [...svg.matchAll(/<rect x="[\d.]+" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" rx="[\d.]+" fill="url\(#dark-tile\)"/g)];
    expect(tiles).toHaveLength(49);
    const bottom = Math.max(...tiles.map((m) => Number(m[1]) + Number(m[2])));
    expect(bottom).toBeGreaterThan(1032 * 0.9);
  });

  it('shows only the most important result on each card', async () => {
    const rows = [
      { 番号: 'A1', 名称: 'M1', 結果: '正常3/異常2' },
      { 番号: 'A2', 名称: 'M2', 結果: '正常4/異常0' },
      { 番号: 'A3', 名称: 'M3', 結果: '正常0/異常0' },
    ];
    await new UninspectedMachinesRenderer().render(
      { kind: 'table', columns: ['番号', '名称', '結果'], rows, metadata: { date: '2026-12-10' } },
      { width: 954, height: 1032, [darkSplitPane]: true },
    );
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    expect(svg).toContain('>異常</text>');
    expect(svg).toContain('>正常</text>');
    expect(svg).toContain('>未点検</text>');
    expect(svg.match(/>正常<\/text>/g)).toHaveLength(1);
  });

  it('renders JPEG buffer for valid table data', async () => {
    const renderer = new UninspectedMachinesRenderer();
    const output = await renderer.render(
      {
        kind: 'table',
        columns: ['設備管理番号', '加工機名称'],
        rows: [
          { 設備管理番号: 'M-001', 加工機名称: '加工機A' },
          { 設備管理番号: 'M-002', 加工機名称: '加工機B' },
        ],
        metadata: {
          date: '2026-02-11',
          totalRunningMachines: 10,
          inspectedRunningCount: 8,
          uninspectedCount: 2,
        },
      },
      { width: 1280, height: 720, title: '未点検加工機' },
    );

    expect(output.contentType).toBe('image/jpeg');
    expect(output.buffer.length).toBeGreaterThan(0);
  });

  it('renders error message when metadata.error exists', async () => {
    const renderer = new UninspectedMachinesRenderer();
    const output = await renderer.render(
      {
        kind: 'table',
        columns: ['設備管理番号'],
        rows: [],
        metadata: { error: 'csvDashboardId is required' },
      },
      { width: 800, height: 450 },
    );

    expect(output.contentType).toBe('image/jpeg');
    expect(output.buffer.length).toBeGreaterThan(0);
  });
});

