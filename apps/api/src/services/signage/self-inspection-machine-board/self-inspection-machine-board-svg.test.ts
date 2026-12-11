import { describe, expect, it } from 'vitest';

import type {
  SelfInspectionMachineBoardPartItem,
  SelfInspectionMachineBoardResourceProgress,
  SelfInspectionMachineBoardSummaryPage,
} from '../../part-measurement/self-inspection-machine-board.types.js';
import { flattenSummaryPageParts } from './self-inspection-machine-board-layout.js';
import {
  buildSelfInspectionMachineBoardPageCapNotes,
  statusColor,
  statusLabel,
} from './self-inspection-machine-board-format.js';
import { buildSelfInspectionMachineBoardDetailSvg, buildSelfInspectionMachineBoardSummarySvg } from './self-inspection-machine-board-svg.js';

import { buildFlatMachineBoardPages, repaginateSelfInspectionSignage } from './pagination.js';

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

function makeCard(
  fseiban: string,
  outcome: NonNullable<SelfInspectionMachineBoardPartItem['outcome']>,
  resources: DisplayResource[] = [makeResource('R01', '立型')],
): SelfInspectionMachineBoardPartItem {
  return {
    ...makeSummaryPage(resources).scheduled[0]!.parts[0]!,
    scheduleRowId: `row-${fseiban}`,
    fseiban,
    fhinmei: `部品${fseiban}`,
    status: outcome === 'pass' ? 'completed' : outcome === 'pending' ? 'review_pending' : outcome,
    outcome,
  };
}

function pageOf(cards: SelfInspectionMachineBoardPartItem[]): SelfInspectionMachineBoardSummaryPage {
  return { ...makeSummaryPage([]), scheduled: [{ fseiban: 'S', dueDate: null, parts: cards }], unscheduled: [] };
}

const countCards = (svg: string) => [...svg.matchAll(/data-simb-card="true"/g)].length;

describe('self-inspection-machine-board SVG (card list)', () => {
  it('renders the title and one wide card per part without column headings or totals', () => {
    const svg = buildSelfInspectionMachineBoardSummarySvg(
      makeSummaryPage([makeResource('R01', '立型')]), 1920, 1080
    );
    expect(svg).toContain('>自主検査</text>');
    expect(svg).toContain('>1 / 2</text>');
    expect(svg).not.toContain('>検査済み / 検査する個数</text>');
    expect(svg).not.toContain('>合計</text>');
    expect(svg).not.toMatch(/<line\b/);
    expect(svg).not.toContain('部品別進捗');
    expect(svg).not.toContain('2026/06/09');
    expect(svg).toContain('S-1');
    expect(svg).toContain('品名A');
    expect(svg).toContain('L300KP');
    expect(svg).toContain('立型');
    expect(svg).toContain('検査完了');
    expect(svg).not.toContain('R01');
    expect(svg).not.toContain('P-1-SECRET');
    expect(svg).not.toContain('H-1-SECRET');
    expect(svg).toContain('font-family="Noto Sans CJK JP, sans-serif"');
    expect(svg).toContain('fill="#ffffff" fill-opacity="0.07"');
    expect(svg).not.toContain('fill="#b79cff"');
    expect(countCards(svg)).toBe(1);
    expect(textY(svg, '立型')).toBe(textY(svg, 'S-1'));
    expect(textY(svg, 'L300KP')).toBeGreaterThan(textY(svg, '品名A'));
  });

  it('sorts by status and pass completion time, keeping other ties in input order', () => {
    const older = new Date('2026-12-11T00:00:00Z');
    const newer = new Date('2026-12-11T01:00:00Z');
    const cards = [
      { ...makeCard('P1', 'pass'), completedAt: older, updatedAt: newer },
      { ...makeCard('P2', 'pass'), completedAt: newer, updatedAt: older },
      makeCard('N', 'not_started'),
      makeCard('G', 'in_progress'),
      makeCard('W', 'pending'),
      { ...makeCard('R1', 'rejected'), updatedAt: older },
      makeCard('I', 'inspecting'),
      { ...makeCard('R2', 'rejected'), updatedAt: newer },
      makeCard('M', 'measured'),
    ];
    const pages = repaginateSelfInspectionSignage([pageOf(cards)]);
    expect(pages).toHaveLength(1);
    const page = pages[0] as SelfInspectionMachineBoardSummaryPage;
    const ordered = flattenSummaryPageParts(page).map((card) => card.fseiban);
    expect(ordered).toEqual(['R1', 'R2', 'W', 'M', 'I', 'G', 'N', 'P2', 'P1']);
    const svg = buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);
    const ys = ordered.map((fseiban) => textY(svg, fseiban));
    expect(ys).toEqual([...ys].sort((a, b) => a - b));
  });

  it('treats completed as pass and review_pending as pending when sorting', () => {
    const done = { ...makeCard('D', 'pass'), outcome: undefined, status: 'completed' as const };
    const wait = { ...makeCard('W', 'pending'), outcome: undefined, status: 'review_pending' as const };
    const todo = makeCard('T', 'not_started');
    const pages = repaginateSelfInspectionSignage([pageOf([done, todo, wait])]);
    expect(flattenSummaryPageParts(pages[0] as SelfInspectionMachineBoardSummaryPage).map((card) => card.fseiban)).toEqual(['W', 'T', 'D']);
  });

  it('fits eight one-machine cards on a page and moves the rest to the next page', () => {
    const eight = Array.from({ length: 8 }, (_, i) => makeCard(`S-${i}`, 'not_started'));
    const one = repaginateSelfInspectionSignage([pageOf(eight)]);
    expect(one).toHaveLength(1);
    expect(countCards(buildSelfInspectionMachineBoardSummarySvg(one[0] as SelfInspectionMachineBoardSummaryPage, 1920, 1080))).toBe(8);

    const many = Array.from({ length: 25 }, (_, i) => makeCard(`S-${i}`, 'not_started'));
    const pages = repaginateSelfInspectionSignage([pageOf(many)]);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.map((page) => page.pageIndex)).toEqual(pages.map((_, i) => i));
    expect(pages.every((page) => page.pageCount === pages.length && page.kind === 'summary')).toBe(true);
    const counts = pages.map((page) => countCards(buildSelfInspectionMachineBoardSummarySvg(page as SelfInspectionMachineBoardSummaryPage, 1920, 1080)));
    expect(counts.reduce((a, b) => a + b, 0)).toBe(25);
    expect(counts[0]).toBeGreaterThanOrEqual(8);
  });

  it('puts a card taller than the screen alone on its own page and shrinks it', () => {
    const tallResources = Array.from({ length: 60 }, (_, i) => makeResource(`R${i}`, `立型${i}`));
    const pages = repaginateSelfInspectionSignage([pageOf([makeCard('A', 'not_started'), makeCard('B', 'not_started', tallResources), makeCard('C', 'not_started')])]);
    expect(pages).toHaveLength(3);
    const svg = buildSelfInspectionMachineBoardSummarySvg(pages[1] as SelfInspectionMachineBoardSummaryPage, 1920, 1080);
    expect(svg).toMatch(/<g transform="translate\(56 98\) scale\(0\.\d+\)/);
  });

  it('renders two badges per machine and colors only complete counts green', () => {
    const first = {
      ...makeResource('R1', '立型'),
      confirmedEntryCount: 2,
      inspectorProgress: { confirmedEntryCount: 1, requiredEntryCount: 2 },
    };
    const second = {
      ...makeResource('R2', '横型'),
      inspectorProgress: { confirmedEntryCount: 1, requiredEntryCount: 1 },
    };
    const svg = buildSelfInspectionMachineBoardSummarySvg(
      pageOf([makeCard('S-1', 'in_progress', [first, second])]), 1920, 1080
    );
    const badges = [...svg.matchAll(/<rect [^>]*height="34"[^>]*fill="([^"]+)"[^>]*\/><text [^>]*font-size="19"[^>]*>(測|検)<\/text><text [^>]*font-size="24"[^>]*>([^<]+)<\/text>/g)]
      .map((match) => match.slice(1));
    expect(badges).toEqual([
      ['#1f9d63', '測', '2/2'],
      ['#ffffff', '検', '1/2'],
      ['#ffffff', '測', '1/2'],
      ['#1f9d63', '検', '1/1'],
    ]);
    expect(svg).not.toContain('>3/4</text>');
  });

  it('renders a muted inspection dash without a badge background', () => {
    const resource = makeResource('R1', '立型');
    const svg = buildSelfInspectionMachineBoardSummarySvg(makeSummaryPage([resource]), 1920, 1080);
    expect(svg.match(/<rect [^>]*height="34"/g)).toHaveLength(1);
    expect(svg).toMatch(/<text [^>]*fill="#93a0b2"[^>]*>検<\/text><text [^>]*fill="#93a0b2"[^>]*>−<\/text>/);
  });

  it('draws rejected cards with a red edge and red status, and pass cards dimmed', () => {
    const rejected = buildSelfInspectionMachineBoardSummarySvg(pageOf([makeCard('S-NG', 'rejected')]), 1920, 1080);
    expect(rejected).toContain('stroke="#ff6464" stroke-opacity="0.7"');
    expect(rejected).toMatch(/fill="#ff6464" font-weight="700"[^>]*>不合格<\/text>/);

    const pass = buildSelfInspectionMachineBoardSummarySvg(pageOf([makeCard('S-OK', 'pass')]), 1920, 1080);
    expect(pass).not.toContain('#ff6464" stroke-opacity');
    expect(pass).toMatch(/fill="#7d8895" font-weight="700"[^>]*>S-OK<\/text>/);
    expect(pass).toMatch(/fill="#7d8895" font-weight="700"[^>]*>合格<\/text>/);
    expect(pass).toMatch(/fill="#7d8895"[^>]*>品名A<\/text>|fill="#7d8895"[^>]*>部品S-OK<\/text>/);
  });

  it('prints the machine name in half-width characters and keeps long names whole', () => {
    const page = makeSummaryPage([makeResource('R01', 'ＸＹＺＡＸ＿ＦＵＳＩＯＮ＿ＮＥＸ＿１２／１５／１０'), makeResource('R-MISSING')]);
    page.scheduled[0]!.parts[0]!.normalizedMachineName = 'ＤＦＬ７１６１ＸＹ（高精度２）－３５０３９９８';
    page.scheduled[0]!.parts[0]!.fhinmei = '非常に長い品名がここに入ってもカードの列に収まるまで縮めるだけの品名';
    const svg = buildSelfInspectionMachineBoardSummarySvg(page, 1920, 1080);
    expect(svg).toContain('DFL7161XY(高精度2)-3503998');
    expect(svg).toContain('XYZAX_FUSION_NEX_12/15/10');
    expect(svg).toContain('名称未登録');
    expect(svg).toContain('非常に長い品名がここに入ってもカードの列に収まるまで縮めるだけの品名');
    expect(svg).not.toContain('ＤＦＬ');
    expect(svg).not.toContain('…');
    expect(svg).not.toContain('R-MISSING');
    const partSize = Number(/font-size="([\d.]+)"[^>]*>非常に長い/.exec(svg)?.[1]);
    expect(partSize).toBeLessThan(28);
  });

  it('uses the card machine name, then the page machine name', () => {
    const card = { ...makeCard('S-1', 'not_started'), normalizedMachineName: undefined, machineName: undefined };
    const svg = buildSelfInspectionMachineBoardSummarySvg(pageOf([card as unknown as SelfInspectionMachineBoardPartItem]), 1920, 1080);
    expect(svg).toContain('>L300KP</text>');
  });

  it('renders a legacy detail page as a single card and an empty page with the empty message', () => {
    const detail = buildSelfInspectionMachineBoardDetailSvg({
      kind: 'detail', machineName: 'L300KP', updatedAt: new Date('2026-06-09T01:02:00.000Z'), fseiban: 'S-D', fhincd: 'H', fhinmei: '詳細部品',
      status: 'in_progress', progressLabel: '1/3', measurementPoints: [], pageIndex: 0, pageCount: 1,
    }, 1920, 1080);
    expect(countCards(detail)).toBe(1);
    expect(detail).toContain('詳細部品');

    const empty = buildSelfInspectionMachineBoardSummarySvg(pageOf([]), 1920, 1080);
    expect(empty).toContain('対象部品がありません');
    expect(countCards(empty)).toBe(0);
  });

  it('uses the fixed Japanese status labels', () => {
    expect(statusLabel('pass')).toBe('合格');
    expect(statusLabel('completed')).toBe('合格');
    expect(statusLabel('rejected')).toBe('不合格');
    expect(statusLabel('pending')).toBe('検査完了');
    expect(statusLabel('review_pending')).toBe('検査完了');
    expect(statusLabel('measured')).toBe('測定完了');
    expect(statusLabel('inspecting')).toBe('検査中');
    expect(statusLabel('in_progress')).toBe('測定中');
    expect(statusLabel('not_started')).toBe('未測定');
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

    expect(note).toContain('200件を表示・続きあり');
    expect(note).not.toContain('日程上限');
    expect(svg).toContain('200件を表示・続きあり');
    expect(svg).not.toContain('日程上限');
  });
});
