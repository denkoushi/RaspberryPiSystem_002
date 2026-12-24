import {
  mean,
  PRODUCTION_SCHEDULE_ALL_PLANTS_GRINDING_RESOURCE_CDS,
  sampleStandardDeviation,
  SELF_INSPECTION_REDUCTION_CPK_ALMOST_FROM,
  SELF_INSPECTION_REDUCTION_MAX_GAP_RATIO,
  type SelfInspectionReductionChecks,
  type SelfInspectionReductionVerdict,
} from '@raspi-system/shared-types';

import {
  driftDifference,
  REDUCTION_DRIFT_TOLERANCE_RATIO,
} from '../../part-measurement/self-inspection-reduction/reduction-stats.js';
import { DAY_MS, jstDate } from '../../../lib/jst-date.js';
import type { DailyInspections } from './daily-inspection.service.js';
import { inventoryPeriod, type InventoryUsage } from './inventory-usage.js';
import type { CoverageState, PartCoverage } from './part-coverage.js';
import type { SelfInspectionSummary } from './self-inspection.service.js';
import {
  COVERAGE_COLUMN_LIMIT,
  COVERAGE_ROW_LIMIT,
  DAILY_ROW_LIMIT,
  splitDetailItems,
  splitEven,
  splitNumericRows,
  splitRows,
  type NumericSegment,
  type Span,
} from './page-split.js';

/** この個数未満の測定は Cpk・Cp を出さない(表示用)。 */
export const FEW_SAMPLES = 10;
/** 公差幅のこの倍数より外の値は、公差の登録ミスを疑う(表示用)。 */
const FAR_WIDTHS = 2;

export type PageItem = {
  label: string; lo: number; hi: number; nom: number | null; cpk: number | null; oneSided: boolean; drift: boolean;
  dp: number; gap: number | null; pts: { v: number; lot: number }[];
  n: number; mean: number | null; sd: number | null; oot: number; cp: number | null; shift: number | null;
  min: number | null; max: number | null; far: number;
};
type RawItem = Omit<PageItem, 'n' | 'mean' | 'sd' | 'cp' | 'shift' | 'min' | 'max' | 'far'>;
type PartBase = {
  fhincd: string; name: string; resourceCd: string; process: string; machine: string; level: string; target: string | null;
  sampleCount: number; streak: number; oot: number; nonconf: number; worstCpk: number | null; worstItem: string | null;
  verdict: SelfInspectionReductionVerdict; checks: SelfInspectionReductionChecks; prevWorstCpk: number | null;
  lotList: { at: string }[]; minSample: number; needStreak: number;
};
export type PagePart = PartBase & { items: PageItem[] };
export type CoverageMachine = {
  m: string; cols: { nm: string; h: string; pg: string; dr: boolean }[]; rows: { s: string; cells: string[] }[];
};

export type DailyPageData = {
  days: string[];
  m: { no: string; nm: string; cl: string; c: Record<string, string>; ab: [string, string[]][] }[];
  g: { k: string; nm: string; loc: string; c: Record<string, string> }[];
  k: { k: string; nm: string; c: Record<string, string> }[];
};
export type PageThresholds = { cpk: number; almost: number; gap: number; drift: number; few: number };
export type PageLabels = { asOf: string; selfPeriod: string; dailyPeriod: string; inventoryPeriod: string };
export type PageLayout = {
  coverage: { machine: number; rows: Span; cols: Span }[];
  details: { part: number; items: Span }[];
  numeric: NumericSegment[][];
  daily: { machines: Span[]; riggings: Span[]; instruments: Span[] };
};
export type DeviceLedger = {
  clients: {
    group: 'サーバー' | 'キオスク' | 'サイネージ';
    name: string;
    body: string | null;
    cpu: string | null;
    memory: string | null;
    storage: string | null;
    storageType: string | null;
    capacity: string | null;
  }[];
  network: { role: string | null; maker: string | null; model: string | null; spec: string | null }[];
};
export type WeeklySummaryPageData = {
  ledger: DeviceLedger;
  self: { periodDays: number; parts: PagePart[] };
  coverage: { machines: CoverageMachine[] };
  daily: DailyPageData;
  inventory: InventoryUsage;
  labels: PageLabels;
  resourceNames: Record<string, string>;
  thresholds: PageThresholds;
  layout: PageLayout;
};
/** 並べ替え・統計・ページ分けの前の形(見本の JSON から作るときもこの形)。 */
export type RawPageData = Omit<WeeklySummaryPageData, 'self' | 'layout' | 'thresholds' | 'ledger'> & {
  ledger?: DeviceLedger;
  self: { periodDays: number; cpkThreshold: number; parts: (PartBase & { items: RawItem[] })[] };
};

function withStats(item: RawItem): PageItem {
  const v = item.pts.map((p) => p.v);
  const n = v.length;
  const m = mean(v);
  const width = item.hi - item.lo;
  const sd = n > 1 && v.every((x) => x === v[0]) ? 0 : sampleStandardDeviation(v);
  const drift = driftDifference(v);
  return {
    ...item, n, mean: m, sd,
    cp: !item.oneSided && sd != null && sd > 0 ? width / (6 * sd) : null,
    shift: drift != null && width > 0 ? drift / width : null,
    min: n ? v.reduce((a, b) => Math.min(a, b)) : null,
    max: n ? v.reduce((a, b) => Math.max(a, b)) : null,
    far: v.filter((x) => x < item.lo - width * FAR_WIDTHS || x > item.hi + width * FAR_WIDTHS).length,
  };
}

const VERDICT_ORDER: Record<SelfInspectionReductionVerdict, number> = { reduce: 0, almost: 1, keep: 2, restore: 3, unjudgeable: 4 };
const groupRank = (p: PartBase) =>
  p.verdict === 'restore' ? (p.target ? 0 : 1) : p.verdict === 'unjudgeable' ? 3 : p.verdict === 'reduce' ? 4 : 2;
const hasEnough = (p: PartBase) => p.sampleCount >= FEW_SAMPLES && p.worstCpk != null;

/** 品目は 検査頻度の群→判定→測定数が足りるか→Cpk の高い順、測定箇所は Cpk の低い順(Cpk なしは最後)。 */
function sortParts(parts: (PartBase & { items: RawItem[] })[]): PagePart[] {
  const sorted = parts.map((p) => ({
    ...p,
    name: p.name.normalize('NFKC'),
    machine: p.machine.normalize('NFKC'),
    items: [...p.items].sort((a, b) => (a.cpk ?? 99) - (b.cpk ?? 99)).map(withStats),
  }));
  return sorted.sort(
    (a, b) =>
      groupRank(a) - groupRank(b) ||
      VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict] ||
      Number(hasEnough(b)) - Number(hasEnough(a)) ||
      (b.worstCpk ?? -9) - (a.worstCpk ?? -9),
  );
}

export function assembleWeeklySummaryPageData(raw: RawPageData): WeeklySummaryPageData {
  const parts = sortParts(raw.self.parts);
  const machines = raw.coverage.machines;
  const key = (c: { nm: string; h: string }) => `${c.nm}\u0000${c.h}`;
  const coverage = machines.flatMap((mc, machine) => {
    if (!mc.rows.length || !mc.cols.length) return [];
    const colSpans = splitRows(mc.cols.map(key), COVERAGE_COLUMN_LIMIT);
    return splitEven(mc.rows.length, COVERAGE_ROW_LIMIT).flatMap((rows) => colSpans.map((cols) => ({ machine, rows, cols })));
  });
  const d = raw.daily;
  return {
    ...raw,
    ledger: raw.ledger ?? { clients: [], network: [] },
    self: { periodDays: raw.self.periodDays, parts },
    thresholds: {
      cpk: raw.self.cpkThreshold,
      almost: SELF_INSPECTION_REDUCTION_CPK_ALMOST_FROM,
      gap: SELF_INSPECTION_REDUCTION_MAX_GAP_RATIO,
      drift: REDUCTION_DRIFT_TOLERANCE_RATIO,
      few: FEW_SAMPLES,
    },
    layout: {
      coverage,
      details: parts.flatMap((p, part) => splitDetailItems(p.items.length).map((items) => ({ part, items }))),
      numeric: splitNumericRows(parts.map((p) => p.items.length)),
      daily: {
        machines: splitRows(d.m.map((x) => x.cl), DAILY_ROW_LIMIT),
        riggings: splitRows(d.g.map((x) => x.loc), DAILY_ROW_LIMIT),
        instruments: splitRows(d.k.map((x) => x.nm), DAILY_ROW_LIMIT),
      },
    },
  };
}

const ymdOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const slash = (ymd: string) => ymd.replaceAll('-', '/');
/** 'YYYY/MM/DD〜MM/DD'(年が違うときは後ろにも年を付ける)。 */
export function formatPeriod(fromYmd: string, toYmd: string): string {
  return `${slash(fromYmd)}〜${fromYmd.slice(0, 4) === toYmd.slice(0, 4) ? slash(toYmd.slice(5)) : slash(toYmd)}`;
}
export function buildLabels(sendDateYmd: string, days: readonly string[], periodDays: number): PageLabels {
  const send = Date.parse(`${sendDateYmd}T00:00:00Z`);
  const { start, end } = inventoryPeriod(sendDateYmd);
  const lastDay = ymdOf(send - DAY_MS);
  return {
    asOf: slash(lastDay),
    inventoryPeriod: formatPeriod(jstDate(start), jstDate(end)),
    selfPeriod: formatPeriod(ymdOf(send - periodDays * DAY_MS), lastDay),
    dailyPeriod: days.length ? formatPeriod(days[0]!, days[days.length - 1]!) : '',
  };
}

const grinding = new Set<string>(PRODUCTION_SCHEDULE_ALL_PLANTS_GRINDING_RESOURCE_CDS);
const mapState = new Map<string, keyof ReturnType<typeof emptyCounts>>([
  ['done', 'done'], ['wip', 'done'], ['miss', 'miss'], ['missm', 'miss'],
  ['nd', 'nd'], ['nt', 'nd'], ['before', 'nd'], ['todo', 'todo'],
]);
const emptyCounts = () => ({ done: 0, miss: 0, nd: 0, todo: 0 });
type MapArea = { name: string; code?: string; total: number; counts: ReturnType<typeof emptyCounts> };

function areaFor(areas: Map<string, MapArea>, key: string, name: string, code?: string) {
  let area = areas.get(key);
  if (!area) {
    area = code ? { name, code, total: 0, counts: emptyCounts() } : { name, total: 0, counts: emptyCounts() };
    areas.set(key, area);
  }
  return area;
}

/** 状況表の改ページ前のセルを、機械別と部品別にそれぞれ一度ずつ数える。 */
export function coverageMaps(machines: CoverageMachine[], resourceNames: Record<string, string>) {
  return ['切削', '研削'].flatMap((category) => {
    const counts = emptyCounts();
    let serials = 0;
    let total = 0;
    const groups = machines.flatMap((machine) => {
      const resources = new Map<string, MapArea>();
      const parts = new Map<string, MapArea>();
      const rows = new Set<number>();
      let size = 0;
      machine.cols.forEach(({ pg, nm, h }, column) => {
        if (grinding.has(pg) !== (category === '研削')) return;
        const partKey = JSON.stringify([nm, h]);
        machine.rows.forEach(({ cells }, row) => {
          const state = mapState.get(cells[column] ?? '');
          if (!state) return; // none
          rows.add(row);
          counts[state]++;
          size++;
          const resource = areaFor(resources, pg, resourceNames[pg] || pg);
          const part = areaFor(parts, partKey, h ? `${nm} ${h}` : nm, h || undefined);
          resource.counts[state]++;
          resource.total++;
          part.counts[state]++;
          part.total++;
        });
      });
      if (!size) return [];
      serials += rows.size;
      total += size;
      return [{
        name: machine.m.normalize('NFKC').split('-')[0]!.trim(),
        total: size, resources: [...resources.values()], parts: [...parts.values()],
      }];
    });
    return total ? [{ category, serials, total, counts, groups }] : [];
  });
}

const COVERAGE_CODE: Partial<Record<CoverageState, string>> = {
  noDrawingFinished: 'nd', noDrawingPending: 'nt', beforeDrawing: 'before', missed: 'miss', missedManual: 'missm',
};
const toCoverage = (cov: PartCoverage): CoverageMachine[] =>
  cov.machines.map((mc) => {
    const codesByName = new Map<string, Set<string>>();
    for (const c of mc.columns) codesByName.set(c.partName, (codesByName.get(c.partName) ?? new Set()).add(c.partCode));
    return {
      m: mc.machineName,
      cols: mc.columns.map((c) => ({
        nm: c.partName, h: (codesByName.get(c.partName)?.size ?? 0) > 1 ? c.partCode : '', pg: c.resourceCd, dr: c.hasDrawing,
      })),
      rows: mc.rows.map((r) => ({ s: r.fseiban, cells: r.cells.map((s) => COVERAGE_CODE[s] ?? s) })),
    };
  });

const MACHINE_CELL = { normal: 'o', abnormal: 'a', unused: 'u' } as const;
const RIGGING_CELL = { normal: 'o', abnormal: 'a' } as const;
const INSTRUMENT_CELL = { returned: 'r', out: 't' } as const;
const mapCells = <S extends string>(cells: Record<string, S>, codes: Record<S, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(cells).map(([day, state]) => [day, codes[state as S]]));

export function buildWeeklySummaryPageData(
  input: { self: SelfInspectionSummary; coverage: PartCoverage; daily: DailyInspections; inventory: InventoryUsage; ledger?: DeviceLedger },
  sendDateYmd: string,
  resourceNames: ReadonlyMap<string, string>,
): WeeklySummaryPageData {
  const { self, daily } = input;
  return assembleWeeklySummaryPageData({
    self: {
      periodDays: self.periodDays,
      cpkThreshold: self.policy.cpkThreshold,
      parts: self.parts.map(({ insight, items, lots, ...p }) => ({
        fhincd: insight.key.fhincd, name: insight.fhinmei, resourceCd: insight.key.resourceCd,
        process: insight.key.processGroup === 'grinding' ? '研削' : '切削',
        machine: p.machineName ?? '', level: p.levelLabel, target: p.targetLabel,
        sampleCount: insight.metrics.sampleCount, streak: p.streak,
        oot: insight.metrics.outOfToleranceCount, nonconf: insight.metrics.nonconformityCount,
        worstCpk: insight.metrics.worstCpk, worstItem: p.worstItemName, verdict: p.verdict, checks: p.checks,
        prevWorstCpk: insight.previousPeriod?.worstCpk ?? null,
        lotList: lots.map((l) => ({ at: l.completedAt.toISOString() })),
        minSample: self.policy.minimumSampleCount, needStreak: self.policy.requiredConsecutiveLots,
        items: items.map((it) => ({
          label: it.name, lo: it.lower, hi: it.upper, nom: it.nominal, cpk: it.cpk, oneSided: it.oneSided, drift: it.drift,
          dp: it.decimalPlaces, gap: it.gapRatio, oot: it.outOfToleranceCount, pts: it.points.map((pt) => ({ v: pt.value, lot: pt.lot })),
        })),
      })),
    },
    inventory: input.inventory,
    ledger: input.ledger,
    coverage: { machines: toCoverage(input.coverage) },
    daily: {
      days: daily.days,
      m: daily.machines.map((x) => ({
        no: x.no, nm: x.name, cl: x.classification ?? '', c: mapCells(x.cells, MACHINE_CELL),
        ab: x.abnormal.map((a) => [a.day, a.items] as [string, string[]]),
      })),
      g: daily.riggings.map((x) => ({ k: x.key, nm: x.name, loc: x.location ?? '', c: mapCells(x.cells, RIGGING_CELL) })),
      k: daily.instruments.map((x) => ({ k: x.key, nm: x.name, c: mapCells(x.cells, INSTRUMENT_CELL) })),
    },
    labels: buildLabels(sendDateYmd, daily.days, self.periodDays),
    resourceNames: Object.fromEntries(resourceNames),
  });
}
