import { describe, expect, it } from 'vitest';

import type {
  SelfInspectionMachineBoardResourceProgress,
  SelfInspectionMachineBoardSummaryPage,
} from '../../part-measurement/self-inspection-machine-board.types.js';
import {
  buildSelfInspectionMachineBoardPageCapNotes,
  statusColor,
  statusLabel,
} from './self-inspection-machine-board-format.js';
import { buildDenseSelfInspectionMachineBoardSvg, buildSelfInspectionMachineBoardSummarySvg } from './self-inspection-machine-board-svg.js';

import { buildFlatMachineBoardPages, repaginateDenseSelfInspectionSignage } from './pagination.js';

function textY(svg: string, value: string): number {
  const node = [...svg.matchAll(/<text [^>]*y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)].find((match) => match[2] === value);
  return Number(node?.[1]);
}

type DisplayResource = SelfInspectionMachineBoardResourceProgress & {
  resourceDisplayName?: string;
};

function makeResource(
  resourceCd: string,
  resourceDisplayName?: string
): DisplayResource {
  return {
    resourceCd,
    resourceDisplayName,
    confirmedEntryCount: 1,
    completedEntryCount: 1,
    requiredEntryCount: 2,
    progressLabel: '1/2',
    status: 'in_progress',
    outcome: 'in_progress',
    scheduleRowIds: ['row-1'],
  } as DisplayResource;
}

function makeSummaryPage(resources: DisplayResource[]): SelfInspectionMachineBoardSummaryPage {
  return {
    kind: 'summary',
    machineName: 'L300KP',
    updatedAt: new Date('2026-06-09T01:02:00.000Z'),
    scheduled: [
      {
        fseiban: 'S-1',
        dueDate: null,
        parts: [
          {
            scheduleRowId: 'row-1',
            cardKey: 'L300KP::S-1::P-1::H-1::L300KP',
            fseiban: 'S-1',
            productNo: 'P-1-SECRET',
            fhincd: 'H-1-SECRET',
            fhinmei: '品名A',
            machineName: 'L300KP',
            normalizedMachineName: 'L300KP',
            status: 'pending',
            outcome: 'pending',
            completedEntryCount: 1,
            requiredEntryCount: 2,
            progressLabel: '1/2',
            dueDate: null,
            isScheduled: false,
            resources,
            resourceCds: resources.map((resource) => resource.resourceCd),
            scheduleRowIds: ['row-1'],
          },
        ],
      },
    ],
    unscheduled: [],
    pageIndex: 0,
    pageCount: 2,
  };
}

describe('self-inspection-machine-board SVG', () => {
  it('renders the compact two-column card contract', () => {
    const svg = buildSelfInspectionMachineBoardSummarySvg(
      {
        kind: 'summary',
        machineName: 'L300KP',
        updatedAt: new Date('2026-06-09T01:02:00.000Z'),
        scheduled: [
          {
            fseiban: 'S-1',
            dueDate: null,
            parts: [
              {
                scheduleRowId: 'row-1',
                cardKey: 'L300KP::S-1::P-1::H-1::L300KP',
                fseiban: 'S-1',
                productNo: 'P-1-SECRET',
                fhincd: 'H-1-SECRET',
                fhinmei: '品名A',
                machineName: 'L300KP',
                normalizedMachineName: 'L300KP',
                status: 'pending',
                outcome: 'pending',
                completedEntryCount: 1,
                requiredEntryCount: 2,
                progressLabel: '1/2',
                dueDate: null,
                isScheduled: false,
                resources: [makeResource('R01', '立型')],
                resourceCds: ['R01'],
                scheduleRowIds: ['row-1'],
              },
            ],
          },
        ],
        unscheduled: [],
        pageIndex: 0,
        pageCount: 2,
      },
      1920,
      1080
    );

    expect(svg).toContain('自主検査 部品別進捗');
    expect(svg).toContain('>2026/06/09 10:02</text>');
    expect(svg).not.toContain('更新 2026/06/09 10:02');
    expect(svg).toContain('1 / 2');
    expect(svg).toContain('S-1');
    expect(svg).toContain('品名A');
    expect(svg).toContain('L300KP');
    expect(svg).toContain('立型');
    expect(svg).not.toContain('製番 ');
    expect(svg).not.toContain('品名 ');
    expect(svg).not.toContain('機種名 ');
    expect(svg).not.toContain('資源CD ');
    expect(svg).not.toContain('R01');
    expect(svg).toContain('判定待ち');
    expect(svg).not.toContain('P-1-SECRET');
    expect(svg).not.toContain('H-1-SECRET');
    expect(svg).not.toContain('ヒートストリップ');
    expect(svg).not.toContain('凡例');
    expect(svg).toContain('fill="url(#dark-violet)"');
    expect(svg).toContain('fill="#b79cff" fill-opacity="0.16"');
    expect(svg).toContain('font-family="Noto Sans CJK JP, sans-serif"');
    expect(textY(svg, 'S-1')).toBe(234);
    expect(textY(svg, 'L300KP')).toBe(textY(svg, '品名A'));
    expect(textY(svg, '2026/06/09 10:02')).toBeLessThan(textY(svg, 'S-1'));
    expect(textY(svg, '品名A')).toBeGreaterThan(textY(svg, 'S-1'));
  });

  it('shows the resource name left and a colored count right, with no progress bar', () => {
    const svg = buildSelfInspectionMachineBoardSummarySvg(
      makeSummaryPage([makeResource('R01', '立型')]), 1920, 1080
    );
    expect(svg).not.toContain('fill-opacity="0.08"');
    expect(textY(svg, '立型')).toBe(textY(svg, '1/2'));
    expect(svg).toMatch(/font-size="36" fill="#ffb444" font-weight="700" text-anchor="end">1\/2<\/text>/);
    expect(svg).toMatch(/font-size="32"[^>]*>立型<\/text>/);
  });

  it('prints the machine name in half-width characters at 24px without shrinking it', () => {
    const page = makeSummaryPage([makeResource('R01', '立型')]);
    page.scheduled[0]!.parts[0]!.normalizedMachineName = 'ＤＦＬ７１６１ＸＹ（高精度２）－３５０３９９８';
    const svg = buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);
    expect(svg).toMatch(/font-size="24"[^>]*text-anchor="end">DFL7161XY\(高精度2\)-3503998<\/text>/);
    expect(svg).not.toContain('ＤＦＬ');
  });

  it('renders a tall 21-resource card in two columns without clipping at a shorter canvas height', () => {
    const resources = Array.from({ length: 21 }, (_, index) =>
      makeResource(`R${index + 1}`, `立型${index + 1}`)
    );
    const svg = buildSelfInspectionMachineBoardSummarySvg(makeSummaryPage(resources), 1920, 1008);
    const resourceYs = resources.map((resource) => textY(svg, resource.resourceDisplayName!));

    expect(resourceYs[0]).toBeGreaterThan(textY(svg, '品名A'));
    expect(resourceYs[1]).toBe(resourceYs[0]);
    expect(resourceYs[20]).toBeLessThan(1008 - 48);
  });

  it.each([
    { partCount: 6, resourceCount: 1, partsPerPage: 6, cardsPerPage: [6], columns: 2 },
    { partCount: 7, resourceCount: 1, partsPerPage: 6, cardsPerPage: [7], columns: 3 },
    { partCount: 19, resourceCount: 1, partsPerPage: 6, cardsPerPage: [9, 9, 1], columns: 3 },
    { partCount: 8, resourceCount: 1, partsPerPage: 4, cardsPerPage: [4, 4], columns: 2 },
    { partCount: 4, resourceCount: 10, partsPerPage: 6, cardsPerPage: [2, 2], columns: 2 },
  ])(
    'renders $partCount parts with $resourceCount resources each in $columns columns (page limit $partsPerPage)',
    ({ partCount, resourceCount, partsPerPage, cardsPerPage, columns }) => {
      const sample = makeSummaryPage(Array.from({ length: resourceCount }, (_, i) =>
        makeResource(`R${i + 1}`, `立型${i + 1}`),
      ));
      const parts = Array.from({ length: partCount }, (_, i) => ({
        ...sample.scheduled[0]!.parts[0]!,
        fseiban: `S-${100 + i}`,
        fhinmei: `部品${100 + i}`,
      }));
      const originalPages = buildFlatMachineBoardPages({
        orderedParts: parts, machineName: sample.machineName, updatedAt: sample.updatedAt,
        partsPerPage, detailPages: [],
      });
      const pages = repaginateDenseSelfInspectionSignage(originalPages, partsPerPage);
      expect(pages === originalPages).toBe(columns === 2);
      const svgs = pages.map((page) => {
        if (page.kind !== 'summary') throw new Error('Expected summary');
        return columns === 3
          ? buildDenseSelfInspectionMachineBoardSvg(page, 1920, 1080)
          : buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);
      });
      expect(svgs.map((svg) => [...svg.matchAll(/data-simb-card="true"/g)].length)).toEqual(cardsPerPage);
      const cardXs = [...svgs[0]!.matchAll(/<g data-simb-card="true">\s*<rect x="([\d.]+)"/g)].map((match) => match[1]);
      expect(new Set(cardXs).size).toBe(columns);
      for (const part of parts) expect(svgs.join('')).toContain(`>${part.fhinmei}</text>`);
    }
  );

  it('centers the smaller resource block inside equalized left/right SVG cards', () => {
    const page = makeSummaryPage([makeResource('LEFT-R01', '左資源')]);
    const leftPart = page.scheduled[0]!.parts[0]!;
    const rightResources = [
      makeResource('RIGHT-R01', '右資源1'),
      makeResource('RIGHT-R02', '右資源2'),
      makeResource('RIGHT-R03', '右資源3'),
    ];
    page.scheduled[0]!.parts = [
      leftPart,
      {
        ...leftPart,
        scheduleRowId: 'row-2',
        cardKey: 'L300KP::S-2::P-2::H-2::L300KP',
        fseiban: 'S-2',
        fhinmei: '品名B',
        resources: rightResources,
        resourceCds: rightResources.map((resource) => resource.resourceCd),
      },
    ];

    const svg = buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);
    expect(textY(svg, '右資源2')).toBe(textY(svg, '右資源1'));
    expect(textY(svg, '右資源3') - textY(svg, '右資源1')).toBe(52);
    expect(textY(svg, '左資源')).toBeCloseTo((textY(svg, '右資源1') + textY(svg, '右資源3')) / 2);
  });

  it('uses a card update timestamp when one is available', () => {
    const page = makeSummaryPage([makeResource('R01', '立型')]);
    const card = page.scheduled[0]?.parts[0];
    expect(card).toBeDefined();
    Object.assign(card!, {
      updatedAt: new Date('2026-06-10T02:03:04.000Z'),
    });

    const svg = buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);

    expect(svg).toContain('>2026/06/10 11:03</text>');
    expect(svg).not.toContain('>2026/06/09 10:02</text>');
  });

  it('renders fallback and joined display names, and keeps long machine names whole in one column', () => {
    const longName = 'ＸＹＺＡＸ＿ＦＵＳＩＯＮ＿ＮＥＸ＿１２／１５／１０';
    const svg = buildSelfInspectionMachineBoardSummarySvg(
      makeSummaryPage([
        makeResource('R-MULTI', '立型 · 立型予備'),
        makeResource('R-MISSING'),
        makeResource('R-LONG', longName),
      ]),
      1920,
      1080
    );

    expect(svg).toContain('立型 · 立型予備');
    expect(svg).toContain('名称未登録');
    expect(svg).toContain('XYZAX_FUSION_NEX_12/15/10');
    expect(svg).not.toContain('…');
    expect(svg).not.toContain('R-MULTI');
    expect(svg).not.toContain('R-MISSING');
    expect(svg).not.toContain('R-LONG');

    // 2列に入らない機械名があるカードは1列にし、工程ごとに1行ずつ並べる。
    const first = textY(svg, '立型 · 立型予備');
    const second = textY(svg, '名称未登録');
    const third = textY(svg, 'XYZAX_FUSION_NEX_12/15/10');
    expect(second - first).toBe(52);
    expect(third - second).toBe(52);
  });

  it('uses the fixed Japanese status labels', () => {
    expect(statusLabel('pass')).toBe('合格');
    expect(statusLabel('completed')).toBe('合格');
    expect(statusLabel('rejected')).toBe('不合格');
    expect(statusLabel('pending')).toBe('判定待ち');
    expect(statusLabel('review_pending')).toBe('判定待ち');
    expect(statusLabel('in_progress')).toBe('検査中');
    expect(statusLabel('not_started')).toBe('未検査');
    expect(statusColor('review_pending')).toBe('#b79cff');
  });

  it('shows the kiosk active-session limit without the legacy schedule-row wording', () => {
    const page = makeSummaryPage([makeResource('R01', '立型')]);
    Object.assign(page, {
      scheduleRowCap: 200,
      scheduleRowHasMore: true,
      activeSessionLimit: 200,
      activeSessionHasMore: true,
    });
    const note = buildSelfInspectionMachineBoardPageCapNotes(page);
    const svg = buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);

    expect(note).toContain('最新200件を表示・続きあり');
    expect(note).not.toContain('日程上限');
    expect(svg).toContain('最新200件を表示・続きあり');
    expect(svg).not.toContain('日程上限');
  });
});
