import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';

import { darkSplitPane } from '../../../shared/signage-dark.js';
import { MeasuringInstrumentLoanInspectionRenderer } from '../../measuring-instrument-loan-inspection/measuring-instrument-loan-inspection-renderer.js';
import { resolveRiggingHasVisibleLoanState, RiggingLoanInspectionRenderer } from '../rigging-loan-inspection-renderer.js';

vi.mock('sharp', async (importOriginal) => ({
  default: vi.fn((await importOriginal<typeof import('sharp')>()).default),
}));

describe('resolveRiggingHasVisibleLoanState', () => {
  it('returns true when active loan count is positive', () => {
    expect(
      resolveRiggingHasVisibleLoanState(
        { 従業員名: '石井 和也', 点検件数: 1 },
        { activeLoanCount: 1, returnedLoanCount: 0 },
        { inspectionCountColumn: '点検件数' },
      ),
    ).toBe(true);
  });

  it('returns true when returned loan count is positive', () => {
    expect(
      resolveRiggingHasVisibleLoanState(
        { 従業員名: '山田 太郎', 点検件数: 0 },
        { activeLoanCount: 0, returnedLoanCount: 2 },
        { inspectionCountColumn: '点検件数' },
      ),
    ).toBe(true);
  });

  it('returns true for inspection-only rows (CSV projection, no loan)', () => {
    expect(
      resolveRiggingHasVisibleLoanState(
        { 従業員名: '矢田 彗遥', 点検件数: 2 },
        { activeLoanCount: 0, returnedLoanCount: 0 },
        { inspectionCountColumn: '点検件数' },
      ),
    ).toBe(true);
  });

  it('returns false when there is no loan and no inspection today', () => {
    expect(
      resolveRiggingHasVisibleLoanState(
        { 従業員名: '遠藤 亜生', 点検件数: 0 },
        { activeLoanCount: 0, returnedLoanCount: 0 },
        { inspectionCountColumn: '点検件数' },
      ),
    ).toBe(false);
  });

  it('renders JPEG for inspection-only row (no loan)', async () => {
    const renderer = new RiggingLoanInspectionRenderer();
    const output = await renderer.render(
      {
        kind: 'table',
        columns: ['従業員名', '点検件数', '貸出中吊具数', '返却件数', '吊具名称一覧', '吊具明細'],
        rows: [
          {
            従業員名: '矢田 彗遥',
            点検件数: 2,
            貸出中吊具数: 0,
            返却件数: 0,
            吊具名称一覧: 'M02G (チェーンスリング)',
            吊具明細: JSON.stringify([
              { kind: 'active', managementNumber: 'M02G', name: 'チェーンスリング' },
            ]),
          },
        ],
        metadata: { targetDate: '2026-05-22', totalUsers: 1, inspectedUsers: 1 },
      },
      { width: 1280, height: 720, title: '吊具持出状況' },
    );

    expect(output.contentType).toBe('image/jpeg');
    expect(output.buffer.length).toBeGreaterThan(0);
  });
});


describe('lossless loan inspection SVG', () => {
  const renderers = [
    { renderer: new MeasuringInstrumentLoanInspectionRenderer(), detail: '計測機器明細', count: '貸出中計測機器数', columns: 3 },
    { renderer: new RiggingLoanInspectionRenderer(), detail: '吊具明細', count: '貸出中吊具数', columns: 4 },
  ];
  const cardRect = /<rect x="([\d.]+)" y="([\d.]+)" width="[\d.]+" height="([\d.]+)" rx="[\d.]+" fill="url\(#dark-(?:glass|tile)\)"/g;
  const splitConfig = { width: 930, height: 1016, [darkSplitPane]: true };

  function makeDenseTable(detail: string, count: string, people: number) {
    const entries = JSON.stringify([
      { kind: 'active', managementNumber: 'K-01', name: 'ノギス' },
      { kind: 'active', managementNumber: 'K-02', name: 'マイクロメータ' },
    ]);
    return {
      kind: 'table' as const,
      columns: ['従業員名', detail, count],
      rows: Array.from({ length: people }, (_, i) => ({
        従業員名: `従業員 ${100 + i}`,
        [detail]: entries,
        [count]: 2,
      })),
    };
  }

  it.each([
    { ...renderers[0]!, width: 954 },
    { ...renderers[1]!, width: 1920 },
  ])('renders the 20 people with loans or returns, and hides the 4 with none, using $columns columns', async ({ renderer, detail, count, width, columns }) => {
    const people = Array.from({ length: 24 }, (_, i) => ({
      name: `従業員 ${100 + i}`,
      entries: Array.from({ length: i === 0 ? 12 : i < 20 ? 3 : 0 }, (_, j) => ({
        kind: j % 3 === 0 ? 'returned' : 'active',
        managementNumber: `NO-${100 + i}-${100 + j}`,
        name: j % 2 === 0 ? 'ノギス' : '名前の長いねじ用リングゲージ M12',
      })),
    }));
    const rows = people.map(({ name, entries }) => ({
      従業員名: name,
      [detail]: JSON.stringify(entries),
      [count]: entries.filter((entry) => entry.kind === 'active').length,
      返却件数: entries.filter((entry) => entry.kind === 'returned').length,
    }));
    const jpeg = await renderer.render({ kind: 'table', columns: Object.keys(rows[0]!), rows }, { width, height: 1080 });
    expect(jpeg.contentType).toBe('image/jpeg');
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    const shown = people.filter(({ entries }) => entries.length > 0);
    for (const { name } of people.filter(({ entries }) => entries.length === 0)) {
      expect(svg).not.toContain(`>${name}</text>`);
    }
    const employeePositions = shown.map(({ name }) => svg.indexOf(`>${name}</text>`));
    expect(employeePositions[0]).toBeGreaterThan(0);
    expect(employeePositions).toEqual([...employeePositions].sort((a, b) => a - b));
    for (const { entries } of people) {
      for (const { managementNumber } of entries) expect(svg).toContain(managementNumber);
    }
    const positions = [...svg.matchAll(cardRect)];
    expect(positions).toHaveLength(20);
    expect(new Set(positions.map((card) => card[1])).size).toBe(columns);
    expect(Math.max(...positions.map((card) => Number(card[2]) + Number(card[3])))).toBeLessThan(1080);
  });

  it.each(renderers.flatMap((renderer) => [
    { ...renderer, config: { width: 1920, height: 1080 } },
    { ...renderer, config: { width: 930, height: 1016, [darkSplitPane]: true } },
  ]))('fits 48 people and 141 items from $detail in $config.width x $config.height', async ({ renderer, detail, count, columns, config }) => {
    const people = Array.from({ length: 48 }, (_, i) => ({
      name: `従業員 ${100 + i}`,
      entries: Array.from({ length: i % 5 + 1 }, (_, j) => ({
        kind: j === 3 ? 'returned' : 'active',
        managementNumber: `NO-${100 + i}-${100 + j}`,
        name: j === 4 ? '名前の長いねじ用リングゲージ M12' : 'ノギス',
      })),
    }));
    const rows = people.map(({ name, entries }) => ({
      従業員名: name,
      [detail]: JSON.stringify(entries),
      [count]: entries.filter((entry) => entry.kind === 'active').length,
      返却件数: entries.filter((entry) => entry.kind === 'returned').length,
    }));
    await renderer.render({ kind: 'table', columns: Object.keys(rows[0]!), rows }, config);
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    for (const { name, entries } of people) {
      expect(svg).toContain(`>${name}</text>`);
      for (const { managementNumber } of entries) expect(svg).toContain(managementNumber);
    }
    const positions = [...svg.matchAll(cardRect)];
    expect(positions).toHaveLength(48);
    if (renderer instanceof MeasuringInstrumentLoanInspectionRenderer) {
      expect(new Set(positions.map((card) => card[1])).size).toBeGreaterThan(columns);
    }
    for (const [, , y, height] of positions) {
      expect(Number(y) + Number(height)).toBeLessThanOrEqual(config.height);
    }
  });

  it('lowers the minimum scale to fit a single card with 80 items', async () => {
    const entries = Array.from({ length: 80 }, (_, i) => ({
      kind: 'active', managementNumber: `OVERFLOW-${100 + i}`, name: '計測機器',
    }));
    await new MeasuringInstrumentLoanInspectionRenderer().render({
      kind: 'table',
      columns: ['従業員名', '計測機器明細'],
      rows: [{ 従業員名: '従業員', 計測機器明細: JSON.stringify(entries), 貸出中計測機器数: 80 }],
    }, { width: 954, height: 1080 });
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    for (const { managementNumber } of entries) expect(svg).toContain(managementNumber);
    const positions = [...svg.matchAll(cardRect)];
    expect(positions).toHaveLength(1);
    expect(Number(positions[0]?.[2]) + Number(positions[0]?.[3])).toBeLessThanOrEqual(1080);
  });

  it.each(renderers)('uses five columns for larger $detail text with 60 people', async ({ renderer, detail, count }) => {
    await renderer.render(makeDenseTable(detail, count, 60), splitConfig);
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    const positions = [...svg.matchAll(cardRect)];

    expect(positions).toHaveLength(60);
    expect(new Set(positions.map((card) => card[1])).size).toBe(5);
    expect(svg).toMatch(/font-size="11"[^>]*>K-01(?: ・ K-02)?<\/text>/);
    expect(Math.max(...positions.map((card) => Number(card[2]) + Number(card[3])))).toBeLessThan(splitConfig.height);
    expect(svg).not.toContain('名は1画面に収まりません');
  });

  it.each(renderers)('warns about the clipped $detail cards when rendering all 100 people', async ({ renderer, detail, count }) => {
    const data = makeDenseTable(detail, count, 100);
    await renderer.render(data, splitConfig);
    const svg = String(vi.mocked(sharp).mock.lastCall?.[0]);
    const positions = [...svg.matchAll(cardRect)];
    const clippedCount = positions.filter((card) => Number(card[2]) + Number(card[3]) > splitConfig.height).length;

    expect(positions).toHaveLength(100);
    expect(new Set(positions.map((card) => card[1])).size).toBe(5);
    for (const row of data.rows) expect(svg).toContain(`>${row.従業員名}</text>`);
    expect(clippedCount).toBe(20);
    const notice = svg.match(/<text x="[\d.]+" y="([\d.]+)" font-size="([\d.]+)"[^>]*>以降 20 名は1画面に収まりません<\/text>/);
    expect(notice).not.toBeNull();
    expect(Number(notice?.[1]) + Number(notice?.[2]) * 0.25).toBeLessThan(splitConfig.height);
  });
});
