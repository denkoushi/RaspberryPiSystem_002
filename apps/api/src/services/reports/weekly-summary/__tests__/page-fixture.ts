import { aggregateInventoryUsage, inventoryPeriod } from '../inventory-usage.js';
import { assembleWeeklySummaryPageData, type RawPageData, type WeeklySummaryPageData } from '../page-data.js';

type RawPart = RawPageData['self']['parts'][number];
type RawItem = RawPart['items'][number];

export type FixtureSize = {
  parts: number; itemsPerPart: number; points: number;
  machines: number; serials: number; columns: number;
  daily: number; dailyMachines: number; abnormal: number; riggings: number; instruments: number;
};
export const NORMAL: FixtureSize = {
  parts: 6, itemsPerPart: 4, points: 14, machines: 3, serials: 6, columns: 5, daily: 12, dailyMachines: 6, abnormal: 3, riggings: 14, instruments: 14,
};
export const EMPTY: FixtureSize = {
  parts: 0, itemsPerPart: 0, points: 0, machines: 0, serials: 0, columns: 0, daily: 0, dailyMachines: 0, abnormal: 0, riggings: 0, instruments: 0,
};

const VERDICTS = ['reduce', 'almost', 'keep', 'restore', 'unjudgeable'] as const;
const STATES = ['done', 'wip', 'none', 'nd', 'nt', 'todo', 'before', 'miss', 'missm'];
const DAYS = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 10, 2 + i)).toISOString().slice(0, 10));

const makeItem = (i: number, points: number): RawItem => ({
  label: `測定箇所${i + 1}`, lo: 9.9, hi: 10.1, nom: 10, cpk: i % 5 === 4 ? null : 0.8 + (i % 7) * 0.4, oneSided: i % 6 === 5, drift: i % 4 === 3,
  dp: 3, oot: 0, gap: i % 3 === 0 ? 0.2 : null,
  pts: Array.from({ length: points }, (_, k) => ({ v: 10 + ((k * 7 + i) % 9 - 4) * 0.01, lot: k })),
});
const makePart = (p: number, s: FixtureSize, name: string): RawPart => ({
  fhincd: `FH${String(p).padStart(5, '0')}`, name: `${name}${p}`, resourceCd: p % 2 ? '305' : '586', process: p % 2 ? '切削' : '研削', machine: `機械${p % 5}`,
  level: '毎回', target: p % 4 === 0 ? '10ロット毎' : null, sampleCount: s.points, streak: p % 6, oot: p % 3, nonconf: 0,
  worstCpk: p % 7 === 6 ? null : 1 + (p % 9) * 0.2, worstItem: '測定箇所1', verdict: VERDICTS[p % 5]!,
  checks: { sample: 'ok', cpk: p % 2 ? 'ok' : 'ng', streak: 'hold', drift: 'ok', gap: 'ok', quality: 'ok' },
  prevWorstCpk: p % 3 ? 1.5 : null, lotList: Array.from({ length: s.points }, (_, k) => ({ at: new Date(Date.UTC(2026, 9, 1 + k)).toISOString() })),
  minSample: 10, needStreak: 5, items: Array.from({ length: s.itemsPerPart }, (_, i) => makeItem(i, s.points)),
});
const cells = (n: number, days: number, set: string[]) =>
  Object.fromEntries(DAYS.slice(0, days).map((d, i) => [d, set[(i + n) % set.length]!]));

/** 架空のデータ。件数だけ変えられる(名前は実在のものを使わない)。 */
export function makePageData(s: FixtureSize, texts: { name?: string } = {}): WeeklySummaryPageData {
  const name = texts.name ?? '試験部品';
  return assembleWeeklySummaryPageData({
    self: { periodDays: 90, cpkThreshold: 1.67, parts: Array.from({ length: s.parts }, (_, p) => makePart(p, s, name)) },
    coverage: {
      machines: Array.from({ length: s.machines }, (_, m) => ({
        m: `試験機種${m}`,
        cols: Array.from({ length: s.columns }, (_, c) => ({ nm: texts.name ? `${texts.name}${c % 40}` : `部品${c % 40}`, h: c >= 40 ? `C${c}` : '', pg: '305', dr: c % 3 > 0 })),
        rows: Array.from({ length: s.serials }, (_, r) => ({
          s: `SN${m}-${String(r).padStart(4, '0')}`, cells: Array.from({ length: s.columns }, (_, c) => STATES[(r + c) % STATES.length]!),
        })),
      })),
    },
    daily: {
      days: DAYS.slice(0, s.daily),
      m: Array.from({ length: s.dailyMachines }, (_, i) => ({
        no: `NO${String(i).padStart(4, '0')}`, nm: `${texts.name ?? '設備'}${String(i).padStart(4, '0')}`, cl: i % 2 ? 'CNC旋盤' : 'マシニングセンター', c: cells(i, s.daily, ['o', 'u', 'o']),
        ab: i < s.abnormal ? [[DAYS[0]!, [`項目${i}`, '音']]] : [],
      })),
      g: Array.from({ length: s.riggings }, (_, i) => ({ k: `G${i}`, nm: `治具${String(i).padStart(4, '0')}`, loc: ['HS北', 'FJV', 'MCR北', 'N7東'][i % 4]!, c: cells(i, s.daily, ['o', 'a']) })),
      k: Array.from({ length: s.instruments }, (_, i) => ({ k: `K${i}`, nm: `計器${String(i).padStart(4, '0')}`, c: cells(i, s.daily, ['r', 't']) })),
    },
    inventory: aggregateInventoryUsage([], [], inventoryPeriod('2026-12-02').end),
    labels: { inventoryPeriod: '2026/09/14〜12/01', asOf: '2026/12/01', selfPeriod: '2026/09/02〜12/01', dailyPeriod: '2026/11/02〜12/01' },
    resourceNames: { '305': 'テスト機A', '586': 'テスト機B' },
  });
}
