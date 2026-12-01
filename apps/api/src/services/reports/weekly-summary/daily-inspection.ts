import { toJstDate } from '../../../lib/jst-date.js';
import { resolveJstDayRange } from '../../visualization/data-sources/_shared/data-source-utils.js';
import {
  classifyInspectionResult,
  extractEquipmentNumber,
  extractInspectionAt,
  extractInspectionItem,
  extractInspectionResult,
  parseDateValue,
} from '../../tools/machine.service.js';
import { MACHINE_CLASS_ORDER, RIGGING_LOCATION_ORDER } from './weekly-summary.config.js';

export type InspectionRow = { id: string; rowData: unknown };
export type MachineCellState = 'abnormal' | 'normal' | 'unused';
export type RiggingCellState = 'abnormal' | 'normal';
export type InstrumentCellState = 'returned' | 'out';

export type MachineInput = {
  equipmentManagementNumber: string;
  name: string;
  classification: string | null;
};
export type RiggingGearInput = {
  managementNumber: string;
  idNum: string | null;
  name: string;
  storageLocation: string | null;
};

export type MachineInspectionSummary = {
  no: string;
  name: string;
  classification: string | null;
  cells: Record<string, MachineCellState>;
  abnormal: { day: string; items: string[] }[];
};
export type RiggingInspectionSummary = {
  key: string;
  name: string;
  location: string | null;
  cells: Record<string, RiggingCellState>;
};
export type InstrumentLoanSummary = {
  key: string;
  name: string;
  cells: Record<string, InstrumentCellState>;
};

export const DAY_MS = 86_400_000;

/** 送る日の前日までの count 日(昇順、JST)。 */
export function resolveWeeklySummaryDays(sendDateYmd: string, count = 30): string[] {
  const { start } = resolveJstDayRange(sendDateYmd);
  const days: string[] = [];
  for (let i = count; i >= 1; i -= 1) {
    days.push(toJstDate(new Date(start.getTime() - i * DAY_MS)).toISOString().slice(0, 10));
  }
  return days;
}

const dayOf = (at: Date): string => toJstDate(at).toISOString().slice(0, 10);

function readString(rowData: unknown, key: string): string {
  if (!rowData || typeof rowData !== 'object' || Array.isArray(rowData)) return '';
  const v = (rowData as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : '';
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function aggregateMachineInspections(
  machines: MachineInput[],
  rows: InspectionRow[],
  days: string[],
): MachineInspectionSummary[] {
  const daySet = new Set(days);
  const known = new Set(machines.map((m) => m.equipmentManagementNumber));
  type Latest = { at: number; id: string; state: MachineCellState | null };
  const latest = new Map<string, Latest>();
  const meta = new Map<string, { no: string; day: string; item: string }>();
  for (const row of rows) {
    const at = extractInspectionAt(row.rowData);
    const no = extractEquipmentNumber(row.rowData);
    if (!at || !no || !known.has(no)) continue;
    const day = dayOf(at);
    if (!daySet.has(day)) continue;
    const item = extractInspectionItem(row.rowData) ?? '';
    const result = extractInspectionResult(row.rowData);
    const state: MachineCellState | null = !result
      ? null
      : result.includes('未使用')
        ? 'unused'
        : classifyInspectionResult(result);
    const key = JSON.stringify([day, no, item]);
    const cur = latest.get(key);
    const t = at.getTime();
    if (!cur || t > cur.at || (t === cur.at && row.id > cur.id)) {
      latest.set(key, { at: t, id: row.id, state });
      meta.set(key, { no, day, item });
    }
  }
  const rank: Record<MachineCellState, number> = { abnormal: 3, normal: 2, unused: 1 };
  const cellsBy = new Map<string, Record<string, MachineCellState>>();
  const abBy = new Map<string, Map<string, string[]>>();
  for (const [key, l] of latest) {
    if (!l.state) continue;
    const { no, day, item } = meta.get(key)!;
    const cells = cellsBy.get(no) ?? {};
    const prev = cells[day];
    if (!prev || rank[l.state] > rank[prev]) cells[day] = l.state;
    cellsBy.set(no, cells);
    if (l.state === 'abnormal') {
      const m = abBy.get(no) ?? new Map<string, string[]>();
      m.set(day, [...(m.get(day) ?? []), item]);
      abBy.set(no, m);
    }
  }
  const classIdx = (c: string | null): number => {
    const i = c === null ? -1 : MACHINE_CLASS_ORDER.indexOf(c);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return machines
    .map((m) => ({
      no: m.equipmentManagementNumber,
      name: m.name.normalize('NFKC'),
      classification: m.classification === null ? null : m.classification.normalize('NFKC'),
      cells: cellsBy.get(m.equipmentManagementNumber) ?? {},
      abnormal: [...(abBy.get(m.equipmentManagementNumber) ?? new Map<string, string[]>())]
        .map(([day, items]) => ({ day, items: [...items].sort(cmp) }))
        .sort((a, b) => cmp(a.day, b.day)),
    }))
    .sort((a, b) => classIdx(a.classification) - classIdx(b.classification) || a.no.localeCompare(b.no));
}

export function aggregateRiggingInspections(
  gears: RiggingGearInput[],
  rows: InspectionRow[],
  days: string[],
): RiggingInspectionSummary[] {
  const daySet = new Set(days);
  const gearKey = (g: RiggingGearInput): string => (g.managementNumber !== '' ? g.managementNumber : (g.idNum ?? ''));
  const byKey = new Map<string, RiggingGearInput>();
  const keyByIdNum = new Map<string, string>();
  for (const g of gears) {
    const k = gearKey(g);
    if (!byKey.has(k)) byKey.set(k, g);
    if (g.idNum && !keyByIdNum.has(g.idNum)) keyByIdNum.set(g.idNum, k);
  }
  const cells = new Map<string, Record<string, RiggingCellState>>();
  const extra = new Map<string, { name: string | null; location: string | null }>();
  for (const row of rows) {
    const at = parseDateValue((row.rowData as Record<string, unknown> | null)?.inspectedAt);
    if (!at) continue;
    const idNum = readString(row.rowData, 'idNum').trim();
    const rowKey = readString(row.rowData, 'managementNumber').trim() || idNum;
    if (!rowKey) continue;
    const key = byKey.has(rowKey) ? rowKey : idNum !== '' && keyByIdNum.has(idNum) ? keyByIdNum.get(idNum)! : rowKey;
    if (!byKey.has(key)) {
      const e = extra.get(key) ?? { name: null, location: null };
      const nm = readString(row.rowData, 'itemName');
      const loc = readString(row.rowData, 'locationName');
      if (nm !== '' && (e.name === null || nm > e.name)) e.name = nm;
      if (loc !== '' && (e.location === null || loc > e.location)) e.location = loc;
      extra.set(key, e);
    }
    const day = dayOf(at);
    if (!daySet.has(day)) continue;
    const state = classifyInspectionResult(readString(row.rowData, 'result').trim() || null);
    if (!state) continue;
    const c = cells.get(key) ?? {};
    if (state === 'abnormal' || c[day] === undefined) c[day] = state;
    cells.set(key, c);
  }
  const out: RiggingInspectionSummary[] = [
    ...[...byKey].map(([key, g]) => ({
      key,
      name: g.name.normalize('NFKC'),
      location: g.storageLocation,
      cells: cells.get(key) ?? {},
    })),
    ...[...extra].map(([key, e]) => ({
      key,
      name: (e.name ?? '').normalize('NFKC'),
      location: e.location,
      cells: cells.get(key) ?? {},
    })),
  ];
  const locIdx = (l: string | null): number => {
    const i = l === null ? -1 : RIGGING_LOCATION_ORDER.indexOf(l);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  const num = (s: string): string => s.replace(/\d+/g, (n) => n.padStart(4, '0'));
  return out.sort(
    (a, b) =>
      locIdx(a.location) - locIdx(b.location) ||
      (locIdx(a.location) === Number.MAX_SAFE_INTEGER ? (a.location ?? '').localeCompare(b.location ?? '', 'ja') : 0) ||
      cmp(num(a.key), num(b.key)),
  );
}

export function aggregateInstrumentLoans(rows: InspectionRow[], days: string[]): InstrumentLoanSummary[] {
  const daySet = new Set(days);
  const latest = new Map<string, { at: number; status: string }>();
  const names = new Map<string, string>();
  for (const row of rows) {
    const at = parseDateValue((row.rowData as Record<string, unknown> | null)?.borrowedAt);
    if (!at) continue;
    const key = readString(row.rowData, 'managementNumber').trim();
    if (!key) continue;
    const day = dayOf(at);
    if (!daySet.has(day)) continue;
    const name = readString(row.rowData, 'name').normalize('NFKC');
    const prevName = names.get(key);
    if (prevName === undefined || name > prevName) names.set(key, name);
    const status = readString(row.rowData, 'status');
    const ck = JSON.stringify([key, day]);
    const cur = latest.get(ck);
    const t = at.getTime();
    if (!cur || t > cur.at || (t === cur.at && status > cur.status)) latest.set(ck, { at: t, status });
  }
  const cells = new Map<string, Record<string, InstrumentCellState>>();
  for (const [ck, l] of latest) {
    const [key, day] = JSON.parse(ck) as [string, string];
    const c = cells.get(key) ?? {};
    c[day] = l.status === '返却' ? 'returned' : 'out';
    cells.set(key, c);
  }
  return [...cells]
    .map(([key, c]) => ({ key, name: (names.get(key) ?? '').replace(/_[A-D]$/, ''), cells: c }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja') || a.key.localeCompare(b.key));
}
