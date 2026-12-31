import { GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, firstCountingPlanningBoardBar, ganttRequiredMinutes, isUnitPiece, planningBoardMountMinutes, planningBoardRankBand, planningBoardTestBarBand, planningBoardUnitSetupMinutes, requiredMinutesUnknown, unitSetupMinutesByResource } from '@raspi-system/shared-types';

import { DAY_MS, JST_OFFSET_MS } from '../../../../lib/time-constants';
import { isVisibleByArrival } from '../../isVisibleByArrival';
import { mergeVisibleResourceOrder } from '../mergeVisibleResourceOrder';
import {
  planningBoardPartFieldsKey,
  sortMixedPlanningBoardLane,
  comparePlanningBoardItemPosition,
  comparePlanningBoardPieceSlot,
  compareProcessOrder,
  sortPlanningBoardResources,
  resolveGrindingPlanningBoardDueDate,
  activePlanningBoardItem,
  resolveGrindingPlanningBoardResource,
  sortGrindingPlanningBoardItems
} from '../sortGrindingPlanningBoardItems';

import { laneAlternation } from './planningBoardAlternateOrder';
import { READY_EPSILON, createForwardReadiness } from './planningBoardForwardFillers';
import { buildUnitSegments } from './planningBoardUnitSegments';

import type { AlternateBlock } from './planningBoardAlternateOrder';
import type { ForwardCapture } from './planningBoardForwardChanges';
import type { OpSegment } from './planningBoardUnitSegments';
import type { PlanningBoardAllocation } from '../types';
import type { AlternateRows, GrindingPlanningBoardCategory, GrindingPlanningBoardResponse, GrindingPlanningBoardTestBar, GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardResourceDailyHours, GrindingPlanningBoardResourceMinutesResponse, GrindingPlanningBoardView } from '@raspi-system/shared-types';

export { DAY_MS };
export const NO_PREDECESSORS: readonly string[] = [];
/** How late a forward bar ending at `end` is against its due day. */
export function forwardLateness(end: number, dueDay: number | null): { tone: 'late' | 'planned'; lateDays: number } {
  const lateDays = dueDay == null ? 0 : Math.max(0, Math.ceil(end - dueDay - 1 - 1e-10));
  return { tone: lateDays > 0 ? 'late' : 'planned', lateDays };
}

/** The dotted waiting lines of a row. */
export const waitConnectors = (bars: readonly GanttBar[]) =>
  bars.filter((bar) => bar.waitFrom != null).map((bar) => ({ start: bar.waitFrom!, end: bar.start! }));

export const dateToDay = (date: string): number => {
  const [year, month, day] = date.split('-').map(Number);
  return Date.UTC(year, month - 1, day) / DAY_MS;
};
export const dayToDate = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
export const dayLabel = (day: number): string => {
  const date = new Date(day * DAY_MS);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
};

export const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
export const weekdayOf = (day: number): number => new Date(day * DAY_MS).getUTCDay();
export const isWeekend = (day: number): boolean => [0, 6].includes(weekdayOf(day));

// Same identity as the projection: every manufacturing order (productNo) is its own part.
export function planningBoardPartKey(item: GrindingPlanningBoardBar): string {
  if (item.kind === 'test') return item.itemId;
  return planningBoardPartFieldsKey(item);
}

export function comparePlanningBoardChainOrder(left: GrindingPlanningBoardItem, right: GrindingPlanningBoardItem): number {
  // Process dependencies follow piece positions even when the bars have no parent ID.
  return compareProcessOrder(left.processOrder, right.processOrder) ||
    comparePlanningBoardPieceSlot(left, right) ||
    comparePlanningBoardItemPosition(left, right);
}

// Sibling pieces are one process; ordinary rows retain their individual chain positions.
function planningBoardProcessGroups<T>(items: readonly T[], itemOf: (value: T) => GrindingPlanningBoardItem): T[][] {
  const groups = new Map<string, T[]>();
  for (const value of items) {
    const item = itemOf(value);
    const key = item.kind === 'piece' && item.parentItemId ? `piece:${item.parentItemId}` : `row:${item.itemId}`;
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return Array.from(groups.values());
}

export type GanttBar = {
  item: GrindingPlanningBoardBar;
  partKey: string;
  resource: string;
  due: string | null;
  start: number | null;
  end: number | null;
  unknown: boolean;
  tone: 'planned' | 'late' | 'completed';
  overlaps: { start: number; end: number }[];
  flagged: boolean;
  segments?: { start: number; end: number }[];
  setupSegments?: { start: number; end: number }[];
  opSegments?: OpSegment[];
  opSplitIndex?: number;
  opSplitLast?: boolean;
  opSplitContinuation?: boolean;
  continuesInNextWindow?: boolean;
  waitFrom?: number;
  predecessorEnd?: number;
  lateDays?: number;
  arrivalPending?: boolean;
  mountedHead?: boolean;
  alternateIndex?: number;
  mountedHeadMinutes?: number | null;
};
export function markOperationSplitBars(bars: GanttBar[], items: readonly GrindingPlanningBoardItem[]) {
  const pieces = new Map<string, GrindingPlanningBoardItem[]>();
  for (const item of items) {
    if (item.kind !== 'piece' || !item.opRange || !item.pieceId) continue;
    const group = pieces.get(item.pieceId) ?? [];
    group.push(item); pieces.set(item.pieceId, group);
  }
  const positions = new Map<string, { index: number; last: boolean }>();
  for (const group of pieces.values()) {
    group.sort((a, b) => a.opRange!.fromOpNo - b.opRange!.fromOpNo);
    group.forEach((item, index) => positions.set(item.itemId, {
      index: index + (group[0]!.itemId.startsWith('pieceops:') ? 1 : 0), last: index === group.length - 1
    }));
  }
  for (const bar of bars) {
    const position = positions.get(bar.item.itemId);
    if (position) { bar.opSplitIndex = position.index; bar.opSplitLast = position.last; }
  }
}
export type NormalGanttBar = Omit<GanttBar, 'item'> & { item: GrindingPlanningBoardItem };
export const isNormalGanttBar = (bar: GanttBar): bar is NormalGanttBar => bar.item.kind !== 'test';
/** The board items of the normal bars, leaving out test bars. */
export const planningBoardNormalItems = (bars: readonly GanttBar[]): GrindingPlanningBoardItem[] => bars.filter(isNormalGanttBar).map((bar) => bar.item);
export const planningBoardBarStart = (bar: GanttBar): number => bar.segments?.[0]?.start ?? bar.start ?? bar.end ?? Infinity;
export type GanttRow = { key: string; label: string; detail: string; bars: GanttBar[]; flagged: boolean; connectors: { start: number; end: number }[] };
export type GanttGroup = { key: string; label: string; resource: string | null; category?: 'grinding' | 'cutting'; rows: GanttRow[] };
export type GanttLayout = { groups: GanttGroup[]; start: number; end: number; today: number; overlapCount: number; mode?: 'forward' | 'backward'; now?: number; lateCount?: number; completedOnly?: boolean; forwardQueue?: GanttBar[] };
export function planningBoardGanttResourceGroup(layout: GanttLayout, resource?: string | null): GanttGroup | undefined {
  return resource ? layout.groups.find((group) => group.resource === resource) : undefined;
}

// Shared by the legend and movement-slip lookup: placeholders without a drawn bar are excluded.
/** The machine lanes in board order when the board is laid out by machine; empty when it is laid out by seiban. */
export function planningBoardLaneResources(layout: GanttLayout): string[] {
  return layout.groups.flatMap((group) => group.resource ? [group.resource] : []);
}
export const forwardLayoutEnd = (today: number, scale: number, lastEnd: number) =>
  Math.min(today + 400, Math.max(today + scale + 2, Math.ceil(lastEnd) + 1));
export const forwardCompletedOnly = (options: Pick<GanttLayoutOptions, 'items' | 'testBars'>, scheduled: number) =>
  (options.items.length > 0 || (options.testBars?.length ?? 0) > 0) && scheduled === 0;
export const drawnForwardBar = (bar: GanttBar) => bar.unknown || Boolean(bar.segments?.length);
export function planningBoardVisibleBars(layout: GanttLayout): GanttBar[] {
  return layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars
    .filter((bar) => layout.mode === 'forward' ? drawnForwardBar(bar) : bar.end != null)));
}

export type GanttLayoutOptions = {
  items: readonly GrindingPlanningBoardItem[];
  testBars?: readonly GrindingPlanningBoardTestBar[];
  allocation: PlanningBoardAllocation;
  view: GrindingPlanningBoardView;
  seibanOrder: readonly string[];
  resources: readonly string[];
  category?: GrindingPlanningBoardCategory;
  resourceMinutes?: GrindingPlanningBoardResourceMinutesResponse;
  processStates?: GrindingPlanningBoardResponse['processStates'];
  resourceCategories?: GrindingPlanningBoardResponse['resourceCategories'];
  runsThroughBreaks?: ReadonlySet<string>;
  dailyHoursByResource: Readonly<Record<string, GrindingPlanningBoardResourceDailyHours>>;
  today: string;
  scale: number;
  mode?: 'forward' | 'backward';
  now?: Date;
  laneOrder?: Record<string, string[]>;
  alternatePartKeys?: readonly string[];
  alternateRows?: AlternateRows;
  arrivalFilterEnabled?: boolean;
};

function connectPlanningBoardBars(prev: GanttBar, next: GanttBar, links: { start: number; end: number }[]): boolean {
  if (prev.end == null || next.start == null) return false;
  if (next.start < prev.end - 1e-6) {
    prev.flagged = next.flagged = true;
    const span = { start: Math.max(prev.start!, next.start), end: Math.min(prev.end, next.end!) };
    // Reversed, disjoint processes still violate the chain; flag both bars.
    if (span.end > span.start) { prev.overlaps.push(span); next.overlaps.push(span); }
    return true;
  }
  if (next.start > prev.end) links.push({ start: prev.end, end: next.start });
  return false;
}

export function buildPlanningBoardGanttLayout(options: GanttLayoutOptions, capture?: ForwardCapture): GanttLayout {
  if (options.mode === 'forward') return buildForwardPlanningBoardGanttLayout(options, capture);
  const { items, allocation, view, seibanOrder, resources, dailyHoursByResource, scale } = options;
  const today = dateToDay(options.today);
  const active = activePlanningBoardItem(options);
  const sorted = sortGrindingPlanningBoardItems(items.filter((item) => active(item) && isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled))), seibanOrder, view, allocation, options);
  const parts = new Map<string, NormalGanttBar[]>();
  let processCounts: Map<string, number> | undefined;
  const setupByResource = unitSetupMinutesByResource(options.resourceMinutes);
  const previousParts = new Map<string, string>();
  const previousPieceIds = new Map<string, string | undefined>();
  const setupByItemId = new Map<string, number>();
  // Bars end at their own due date, so compare with the previous bar in lane time order, not display order.
  for (const { item, resource } of sorted.map((item) => ({ item, resource: resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定', due: resolveGrindingPlanningBoardDueDate(item, allocation) ?? '\uffff' }))
    .sort((a, b) => a.resource.localeCompare(b.resource) || a.due.localeCompare(b.due))) {
    setupByItemId.set(item.itemId, planningBoardUnitSetupMinutes(item, previousParts.get(resource), previousPieceIds.get(resource), setupByResource.get(resource)));
    previousParts.set(resource, item.fhincd);
    previousPieceIds.set(resource, item.kind === 'piece' ? item.pieceId : undefined);
  }
  const bars = sorted.map((item): NormalGanttBar => {
    const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
    const due = resolveGrindingPlanningBoardDueDate(item, allocation);
    const end = due ? dateToDay(due) + 1 : null;
    const unknown = requiredMinutesUnknown(item);
    const hours = dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS;
    const setup = setupByItemId.get(item.itemId) ?? 0;
    const bar: NormalGanttBar = {
      item, resource, due, end, unknown, partKey: planningBoardPartKey(item),
      // Give the due marker a tiny interval for same-day chain checks; its visual width is fixed.
      start: end == null ? null : unknown ? end - 0.001 : end - (ganttRequiredMinutes(item)! + setup) / (hours * 60),
      tone: item.isCompleted ? 'completed' : due && due < options.today ? 'late' : 'planned',
      overlaps: [], flagged: false
    };
    if (isUnitPiece(item) && bar.start != null && bar.end != null) Object.assign(bar, buildUnitSegments(item, [{ start: bar.start, end: bar.end }], setup));
    if (item.kind === 'piece') (processCounts ??= new Map()).set(bar.partKey, 0);
    const chain = parts.get(bar.partKey) ?? [];
    chain.push(bar);
    parts.set(bar.partKey, chain);
    return bar;
  });
  let overlapCount = 0;
  const connectors = new Map<string, { start: number; end: number }[]>();
  for (const [key, chain] of parts) {
    chain.sort((a, b) => comparePlanningBoardChainOrder(a.item, b.item));
    const links: { start: number; end: number }[] = [];
    const processes = processCounts?.has(key) ? planningBoardProcessGroups(chain, (bar) => bar.item) : undefined;
    if (processes) {
      (processCounts ??= new Map()).set(key, processes.length);
      for (let i = 1; i < processes.length; i++) {
        let overlapping = false;
        for (const prev of processes[i - 1]!) for (const next of processes[i]!) {
          if (connectPlanningBoardBars(prev, next, links)) overlapping = true;
        }
        if (overlapping) overlapCount++;
      }
    } else {
      for (let i = 1; i < chain.length; i++) if (connectPlanningBoardBars(chain[i - 1]!, chain[i]!, links)) overlapCount++;
    }
    connectors.set(key, links);
  }
  const groups: GanttGroup[] = [];
  if (view === 'seiban') {
    for (const seiban of [...new Set([...seibanOrder, ...sorted.map((item) => item.fseiban)])]) {
      const chains = [...parts.entries()].filter(([, chain]) => chain[0]?.item.fseiban === seiban);
      if (!chains.length) continue;
      groups.push({ key: seiban, label: `${seiban} ${chains[0]![1][0]!.item.machineName ?? ''}`, resource: null,
        rows: chains.map(([key, chain]) => ({ key, label: chain[0]!.item.fhinmei || chain[0]!.item.fhincd,
          detail: `${chain[0]!.item.fhincd} · ${processCounts?.get(key) ?? chain.length}工程`, bars: chain,
          flagged: chain.some((bar) => bar.flagged), connectors: connectors.get(key) ?? [] })) });
    }
  } else {
    const alternate = laneAlternation(options);
    for (const resource of sortPlanningBoardResources([...new Set([...resources, ...bars.map((bar) => bar.resource)])], options.category, options.resourceCategories)) {
      let members = bars.filter((bar) => bar.resource === resource);
      if (alternate) {
        const byItem = new Map(members.map(bar => [bar.item.itemId, bar]));
        members = alternate(members.map(bar => bar.item), resource).map(item => byItem.get(item.itemId)!);
      }
      groups.push({ key: resource, label: resource, resource,
        category: options.category === 'all' ? options.resourceCategories?.[resource] : undefined,
        rows: members.map((bar) => ({ key: bar.item.itemId, label: bar.item.fhinmei || bar.item.fhincd,
          detail: `${bar.item.fseiban} · ${bar.item.processOrder}`, bars: [bar], flagged: bar.flagged, connectors: [] })) });
    }
  }
  let start = today - 4; let end = today + scale + 2;
  for (const bar of bars) {
    if (bar.start != null) start = Math.min(start, Math.floor(bar.start) - 1);
    if (bar.end != null) end = Math.max(end, bar.end + 1);
  }
  // Bound DOM and scroll width while keeping today and the chosen scale in range.
  start = Math.max(start, today - (400 - scale - 3));
  end = Math.min(end, start + 400);
  markOperationSplitBars(bars, options.items);
  return { groups, start, end, today, overlapCount };
}

export function shiftedDueDate(due: string, delta: number, today: string): string {
  const original = dateToDay(due);
  const shifted = original + delta;
  // An already overdue bar cannot jump forward merely because it was dragged left.
  return dayToDate(delta < 0 ? Math.max(shifted, Math.min(original, dateToDay(today))) : shifted);
}

// The axis is a JST wall-clock day number, independent of the browser time zone.
export const jstDay = (now: Date): number => (now.getTime() + JST_OFFSET_MS) / DAY_MS;
/** Inverse of {@link jstDay}: epoch milliseconds of a JST day number. */
export const jstDayToMs = (day: number): number => Math.round(day * DAY_MS - JST_OFFSET_MS);

// 8H/10H count working time only: the shift starts at 8:00 and pauses for these breaks (minutes after midnight).
const SHIFT_START_MINUTES = 8 * 60;
const BREAKS_MINUTES: readonly (readonly [number, number])[] = [[10 * 60, 10 * 60 + 10], [12 * 60 + 10, 12 * 60 + 50], [14 * 60 + 50, 15 * 60]];

type WorkingPeriods = readonly { readonly start: number; readonly end: number }[];
// By hours, then [pausing, not pausing] for breaks.
const workingPeriodsCache = new Map<number, [WorkingPeriods?, WorkingPeriods?]>();

/** Working periods of one day as fractions of the day; 24H runs without breaks. The shared result must not be modified. */
export function workingPeriods(hours: number, pausesForBreaks = true): WorkingPeriods {
  let cached = workingPeriodsCache.get(hours);
  if (!cached) workingPeriodsCache.set(hours, cached = []);
  const slot = pausesForBreaks ? 0 : 1;
  return cached[slot] ??= computeWorkingPeriods(hours, pausesForBreaks);
}

function computeWorkingPeriods(hours: number, pausesForBreaks: boolean): { start: number; end: number }[] {
  if (hours >= 24) return [{ start: 0, end: 1 }];
  const periods: { start: number; end: number }[] = [];
  let cursor = SHIFT_START_MINUTES;
  let remaining = hours * 60;
  for (const [breakStart, breakEnd] of BREAKS_MINUTES) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, Math.max(0, breakStart - cursor));
    if (take > 0) periods.push({ start: cursor, end: cursor + take });
    remaining -= take;
    cursor = Math.max(cursor + take, breakEnd);
  }
  if (remaining > 0) periods.push({ start: cursor, end: cursor + remaining });
  if (!pausesForBreaks) return [{ start: SHIFT_START_MINUTES / 1440, end: periods[periods.length - 1]!.end / 1440 }];
  return periods.map((period) => ({ start: period.start / 1440, end: period.end / 1440 }));
}

export const WORK_EPSILON = 1e-10;

/** The working period that contains `time`, or the next one after it. */
function workingPeriodFrom(time: number, hours: number, pausesForBreaks: boolean): { start: number; end: number } {
  const day = Math.floor(time + WORK_EPSILON);
  for (const offset of [0, 1]) {
    for (const period of workingPeriods(hours, pausesForBreaks)) {
      const start = day + offset + period.start;
      const end = day + offset + period.end;
      if (time < end - WORK_EPSILON) return { start: Math.max(time, start), end };
    }
  }
  return { start: day + 1, end: day + 1 };
}

export function nextWorkingStart(time: number, hours: number, pausesForBreaks: boolean): number {
  return workingPeriodFrom(time, hours, pausesForBreaks).start;
}

export function placeForward(time: number, minutes: number, hours: number, pausesForBreaks: boolean) {
  const start = nextWorkingStart(time, hours, pausesForBreaks);
  let cursor = start;
  let remaining = minutes / 1440;
  const segments: { start: number; end: number }[] = [];
  while (remaining > WORK_EPSILON) {
    const period = workingPeriodFrom(cursor, hours, pausesForBreaks);
    const take = Math.min(remaining, period.end - period.start);
    segments.push({ start: period.start, end: period.start + take });
    cursor = period.start + take;
    remaining -= take;
  }
  return { start, end: cursor, segments };
}

// Op bars of one piece chain only through the bar holding its last op.
const lastOpNo = (items: readonly GrindingPlanningBoardItem[], pieceId: string | undefined) => Math.max(...items.filter((item) => item.pieceId === pieceId).map((item) => item.opRange?.toOpNo ?? 0));

export function forwardPlanningBoardPredecessors(items: readonly GrindingPlanningBoardItem[]) {
  const parts = new Map<string, GrindingPlanningBoardItem[]>();
  let processCounts: Map<string, number> | undefined;
  for (const item of items) {
    const key = planningBoardPartKey(item);
    if (item.kind === 'piece') (processCounts ??= new Map()).set(key, 0);
    const chain = parts.get(key);
    if (chain) chain.push(item);
    else parts.set(key, [item]);
  }
  const predecessors = new Map<string, string[]>();
  for (const [key, chain] of parts) {
    chain.sort(comparePlanningBoardChainOrder);
    const processes = processCounts?.has(key) ? planningBoardProcessGroups(chain, (item) => item) : undefined;
    if (processes) {
      (processCounts ??= new Map()).set(key, processes.length);
      for (let i = 1; i < processes.length; i++) {
        const previous: string[] = [];
        for (const item of processes[i - 1]!) if (!item.opRange || item.opRange.toOpNo >= lastOpNo(processes[i - 1]!, item.pieceId)) previous.push(item.itemId);
        for (const item of processes[i]!) predecessors.set(item.itemId, previous);
      }
    } else {
      for (let i = 1; i < chain.length; i++) predecessors.set(chain[i]!.itemId, [chain[i - 1]!.itemId]);
    }
  }
  return { parts, predecessors, processCounts };
}

export function pendingForwardBar(item: GrindingPlanningBoardBar, resource: string, allocation: PlanningBoardAllocation): GanttBar {
  return {
    item, resource, due: resolveGrindingPlanningBoardDueDate(item, allocation), partKey: planningBoardPartKey(item),
    start: null, end: null, unknown: requiredMinutesUnknown(item),
    tone: 'planned', overlaps: [], flagged: false, arrivalPending: true
  };
}

export function buildForwardPlanningBoardGanttLayout(options: GanttLayoutOptions, capture?: ForwardCapture): GanttLayout {
  const { allocation, view, seibanOrder, resources, scale } = options;
  const now = jstDay(options.now ?? new Date());
  const today = Math.floor(now);
  const active = activePlanningBoardItem(options);
  const sorted = sortGrindingPlanningBoardItems(options.items.filter((item) => !item.isCompleted && active(item)), seibanOrder, 'resource', allocation, options);
  const mixed: GrindingPlanningBoardBar[] = [...sorted, ...(view === 'resource' ? (options.testBars ?? []).filter((item) => !item.isCompleted && !item.deletedAt) : [])];
  const visible = (item: GrindingPlanningBoardBar) => forwardVisible(item, options);
  const schedulingItems = mixed.filter(visible);
  const { parts, predecessors, processCounts } = forwardPlanningBoardPredecessors(schedulingItems.filter((item): item is GrindingPlanningBoardItem => item.kind !== 'test'));
  const allLanes = new Map<string, GrindingPlanningBoardBar[]>();
  for (const item of mixed) {
    const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
    const queue = allLanes.get(resource);
    if (queue) queue.push(item);
    else allLanes.set(resource, [item]);
  }
  const stored = new Map<string, GrindingPlanningBoardBar[]>();
  const mixedLanes = new Map<string, GrindingPlanningBoardBar[]>();
  const blocks = new Map<string, AlternateBlock>();
  const alternate = laneAlternation(options);
  const alternated = new Set<string>();
  const countingHeads = new Map<string, GrindingPlanningBoardBar | undefined>();
  for (const [resource, queue] of allLanes) {
    if (queue.some((item) => item.kind === 'test')) {
      if (capture) stored.set(resource, queue.slice());
      if (allocation === 'alternate') sortMixedPlanningBoardLane(queue);
      else {
        // Original allocation places tests by slot. Siblings sharing a placement
        // still occupy the original lot's slot for test insertion.
        const slots: GrindingPlanningBoardBar[][] = [];
        for (const item of queue) {
          if (item.kind === 'test') continue;
          const lastSlot = slots.at(-1);
          const first = lastSlot?.[0];
          if (lastSlot && item.kind === 'piece' && item.parentItemId && first?.kind === 'piece' &&
            first.parentItemId === item.parentItemId && first.alternateRank === item.alternateRank) lastSlot.push(item);
          else slots.push([item]);
        }
        // Every band numbers its bars from 1, so count only the bars a test shares its numbers with.
        const { enteredFirst, testBand } = planningBoardTestBarBand(queue);
        const normalRanks = slots.flatMap(([item]) => planningBoardRankBand(item!, enteredFirst) === testBand && item!.alternateRank != null
          ? [item!.alternateRank] : []).sort((a, b) => a - b);
        const tests = queue.filter((item): item is GrindingPlanningBoardTestBar => item.kind === 'test')
          .sort((a, b) => a.alternateRank - b.alternateRank);
        let preceding = 0;
        tests.forEach((test, i) => {
          while (preceding < normalRanks.length && normalRanks[preceding]! < test.alternateRank) preceding++;
          slots.splice(preceding + i, 0, [test]);
        });
        queue.splice(0, queue.length, ...slots.flat());
      }
    }
    // Automatic completion on the server uses stored ranks for mounted work.
    const countingHead = () => firstCountingPlanningBoardBar(queue, bar => bar.mountedResourceCd === resource);
    const order = options.laneOrder?.[resource];
    const storedHead = alternate && order ? countingHead() : undefined;
    if (order) {
      const ranks = new Map(order.map((id, index) => [id, index]));
      queue.sort((a, b) => (ranks.get(a.itemId) ?? Infinity) - (ranks.get(b.itemId) ?? Infinity));
    }
    const block = capture && alternate ? { checked: new Set<string>(), block: [] } : undefined;
    const reordered = alternate?.(queue, resource, block);
    if (block) blocks.set(resource, block);
    if (reordered && reordered !== queue) {
      if (capture) mixedLanes.set(resource, queue);
      allLanes.set(resource, [...reordered]);
      alternated.add(resource);
    }
    countingHeads.set(resource, order && alternated.has(resource) ? storedHead : countingHead());
  }
  const lanes = new Map([...allLanes].map(([resource, queue]) => [resource,
    options.arrivalFilterEnabled ? queue.filter(visible) : queue]));
  const scheduled = new Map<string, GanttBar>();
  const isPlaced = (item: GrindingPlanningBoardBar) => scheduled.has(item.itemId);
  scheduleForward(options, now, lanes, countingHeads, createForwardReadiness(predecessors, lanes, now, isPlaced),
    isPlaced, bar => scheduled.set(bar.item.itemId, bar));
  const bars = options.laneOrder ? [...scheduled.values()] : schedulingItems.map((item) => scheduled.get(item.itemId)!);
  if (!options.laneOrder && alternated.size) {
    const placed = new Map<string, GanttBar[]>();
    for (const resource of alternated) placed.set(resource, []);
    for (const bar of scheduled.values()) placed.get(bar.resource)?.push(bar);
    for (let i = bars.length - 1; i >= 0; i--) {
      const lane = placed.get(bars[i]!.resource);
      if (lane) bars[i] = lane.pop()!;
    }
  }
  const byResource = new Map<string, GanttBar[]>();
  for (const bar of bars) {
    const lane = byResource.get(bar.resource);
    if (lane) lane.push(bar);
    else byResource.set(bar.resource, [bar]);
  }
  // Keep pending items in their ranked slots while arrived items follow actual scheduling (including fillers).
  const forwardQueue = options.arrivalFilterEnabled ? [...allLanes].flatMap(([resource, queue]) => {
    const byId = new Map(queue.map((item): [string, GanttBar] => [item.itemId, scheduled.get(item.itemId) ?? pendingForwardBar(item, resource, allocation)]));
    const visibleOrder = [...byResource.get(resource) ?? []].sort((a, b) => a.start! - b.start!)
      .map((bar) => bar.item.itemId);
    return mergeVisibleResourceOrder(queue.map((item) => item.itemId), visibleOrder).map((id) => byId.get(id)!);
  }) : undefined;
  if (alternated.size) (forwardQueue ?? bars).forEach((bar, index) => {
    if (alternated.has(bar.resource)) bar.alternateIndex = index;
  });
  const row = (key: string, label: string, detail: string, members: GanttBar[]): GanttRow => ({
    key, label, detail, bars: members, flagged: false,
    connectors: waitConnectors(members)
  });
  const groups: GanttGroup[] = view === 'resource'
    ? sortPlanningBoardResources([...new Set([...resources, ...bars.map((bar) => bar.resource)])], options.category, options.resourceCategories).map((resource) => ({
      key: resource, label: resource, resource,
        category: options.category === 'all' ? options.resourceCategories?.[resource] : undefined,
      rows: [row(resource, resource, '', byResource.get(resource) ?? [])]
    }))
    : [...new Set([...seibanOrder, ...sorted.map((item) => item.fseiban)])].flatMap((seiban) => {
      const chains = [...parts.entries()].map(([key, chain]) => [key, chain.filter((item) => isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled)))] as const)
        .filter(([, chain]) => chain[0]?.fseiban === seiban);
      return chains.length ? [{ key: seiban, label: `${seiban} ${chains[0]![1][0]!.machineName ?? ''}`, resource: null,
        rows: chains.map(([key, chain]) => row(key, chain[0]!.fhinmei || chain[0]!.fhincd,
          `${chain[0]!.fhincd} · ${processCounts?.get(key) ?? chain.length}工程`, chain.map((item) => scheduled.get(item.itemId)!))) }] : [];
    });
  markOperationSplitBars([...bars, ...(forwardQueue ?? [])], options.items);
  capture?.({ stored, mixedLanes, blocks, allLanes, lanes, predecessors, scheduled, bars, parts, countingHeads });
  return { groups, start: bars.reduce((start, bar) => bar.start == null ? start : Math.min(start, Math.floor(bar.start)), today), today, now, mode: 'forward', overlapCount: 0, forwardQueue,
    end: forwardLayoutEnd(today, scale, Math.max(...bars.map((bar) => bar.end!))),
    lateCount: bars.filter((bar) => bar.tone === 'late').length,
    completedOnly: forwardCompletedOnly(options, mixed.length) };
}

export const forwardVisible = (item: GrindingPlanningBoardBar, options: GanttLayoutOptions) =>
  item.kind === 'test' || isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled));

export const forwardHours = (options: GanttLayoutOptions, resource: string) => options.dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS;

export function forwardCountingStart(item: GrindingPlanningBoardBar, resource: string) {
  if (item.mountedResourceCd !== resource || !item.countingStartedAt) return;
  const start = jstDay(new Date(item.countingStartedAt));
  if (Number.isFinite(start)) return start;
}

export function forwardSetup(item: GrindingPlanningBoardBar, previous: GrindingPlanningBoardBar | undefined, values?: ReadonlyMap<string, number>) {
  return planningBoardUnitSetupMinutes(item, previous?.kind === 'test' ? undefined : previous?.fhincd, previous?.kind === 'piece' ? previous.pieceId : undefined, values);
}

export const forwardDuration = (item: GrindingPlanningBoardBar, setup: number, unknown = requiredMinutesUnknown(item)) =>
  unknown ? 0 : ganttRequiredMinutes(item)! + setup;

export function placeForwardBar(item: GrindingPlanningBoardBar, resource: string, previous: GrindingPlanningBoardBar | undefined,
  head: GrindingPlanningBoardBar | undefined, values: ReadonlyMap<string, number> | undefined, hours: number, pausesForBreaks: boolean,
  cursor: number, ready: number, countingStart: number | undefined, allocation: PlanningBoardAllocation, dueDay = dateToDay) {
  const countingMinutes = countingStart === undefined ? undefined : item.kind === 'test' ? item.minutes : planningBoardMountMinutes(item, values);
  const unknown = countingMinutes === null || requiredMinutesUnknown(item);
  const setup = forwardSetup(item, previous, values);
  // The physical machine runs on wall-clock time, including breaks. Until the server completes it,
  // the head stays visible up to the next working moment instead of falling behind "now".
  const wallClock = countingStart !== undefined && countingMinutes != null;
  const mountedHead = head === item && item.mountedResourceCd === resource;
  const end = wallClock ? Math.max(countingStart + countingMinutes / 1440, cursor) : cursor;
  const timing = wallClock ? { start: countingStart, end, segments: [{ start: countingStart, end }] }
    : placeForward(Math.max(cursor, ready), forwardDuration(item, setup, unknown), hours, pausesForBreaks);
  const due = resolveGrindingPlanningBoardDueDate(item, allocation);
  return { item, resource, due, unknown, ...timing, partKey: planningBoardPartKey(item),
    ...forwardLateness(timing.end, due ? dueDay(due) : null), overlaps: [], flagged: false,
    ...(isUnitPiece(item) ? buildUnitSegments(item, timing.segments, setup) : {}),
    ...(mountedHead ? { mountedHead: true } : {}),
    ...(wallClock && (item.kind !== 'test' || mountedHead) ? { mountedHeadMinutes: countingMinutes } : {}),
    ...(!wallClock && ready > cursor + READY_EPSILON ? { waitFrom: cursor, predecessorEnd: ready } : {}) };
}

export function scheduleForward(
  options: GanttLayoutOptions, now: number, lanes: Map<string, GrindingPlanningBoardBar[]>,
  countingHeads: Map<string, GrindingPlanningBoardBar | undefined>, readiness: ReturnType<typeof createForwardReadiness>,
  isPlaced: (item: GrindingPlanningBoardBar) => boolean, put: (bar: GanttBar, ahead: boolean) => void,
  skip?: (resource: string, head: number, cursor: number, part?: string, piece?: string) => { count: number; bar: GanttBar } | undefined
) {
  const heads = new Map<string, number>();
  const cursors = new Map<string, number>();
  const previous = new Map<string, GrindingPlanningBoardBar>();
  const setupByResource = unitSetupMinutesByResource(options.resourceMinutes);
  const { isReady, readyAt } = readiness;
  const dueDays = new Map<string, number>();
  const dueDay = (due: string) => {
    let day = dueDays.get(due);
    if (day === undefined) dueDays.set(due, day = dateToDay(due));
    return day;
  };
  let remaining = 0;
  for (const queue of lanes.values()) remaining += queue.length;
  const advance = (resource: string, item: GrindingPlanningBoardBar, end: number) => {
    previous.set(resource, item);
    cursors.set(resource, Math.max(now, end));
  };
  const place = (item: GrindingPlanningBoardBar, resource: string, ahead = false, countingStart?: number) => {
    const hours = forwardHours(options, resource);
    const pausesForBreaks = !options.runsThroughBreaks?.has(resource);
    const cursor = nextWorkingStart(cursors.get(resource) ?? now, hours, pausesForBreaks);
    const bar = placeForwardBar(item, resource, previous.get(resource), countingHeads.get(resource), setupByResource.get(resource),
      hours, pausesForBreaks, cursor, readyAt(item), countingStart, options.allocation, dueDay);
    readiness.placed(item, bar.end);
    put(bar, ahead);
    advance(resource, item, bar.end);
    remaining--;
  };
  for (const [resource, queue] of lanes) {
    const head = countingHeads.get(resource);
    if (!head || !queue.includes(head)) continue;
    const start = forwardCountingStart(head, resource);
    if (start !== undefined) place(head, resource, true, start);
  }
  // Resolve resource heads only after their predecessors. Each pass schedules work, so it is bounded.
  while (remaining > 0) {
    let progressed = false;
    for (const [resource, queue] of lanes) {
      let head = heads.get(resource) ?? 0;
      while (head < queue.length) {
        const prev = skip && previous.get(resource);
        const last = skip?.(resource, head, cursors.get(resource) ?? now, prev?.kind === 'test' ? undefined : prev?.fhincd,
          prev?.kind === 'piece' ? prev.pieceId : undefined);
        if (last) {
          head += last.count;
          remaining -= last.count;
          advance(resource, last.bar.item, last.bar.end!);
          progressed = true;
          continue;
        }
        const item = queue[head]!;
        if (!isPlaced(item)) {
          if (!isReady(item)) break;
          const ready = readyAt(item);
          // A bar not waiting on predecessors is ready at "now", which never exceeds the cursor.
          const cursor = ready > now ? nextWorkingStart(cursors.get(resource) ?? now, forwardHours(options, resource), !options.runsThroughBreaks?.has(resource)) : now;
          if (ready > cursor + READY_EPSILON) {
            const filler = readiness.filler(resource, head, cursor);
            if (filler) {
              place(filler, resource, true); progressed = true;
              continue;
            }
          }
          place(item, resource); progressed = true;
        }
        head++;
      }
      heads.set(resource, head);
    }
    if (!progressed) {
      // Conflicting ranks can put a successor ahead of its own predecessor (also across resources).
      // Process precedence takes priority over test slots and explicit preview orders.
      let candidate: { resource: string; item: GrindingPlanningBoardBar } | undefined;
      for (const [resource, queue] of lanes) {
        for (let index = heads.get(resource) ?? 0; index < queue.length; index++) {
          const item = queue[index]!;
          if (isPlaced(item)) continue;
          if (isReady(item)) {
            candidate = { resource, item };
            break;
          }
        }
        if (candidate) break;
      }
      // Last resort if a predecessor can never be placed: keep every bar on the chart.
      if (!candidate) {
        for (const [resource, queue] of lanes) {
          const item = queue.slice(heads.get(resource) ?? 0).find((entry) => !isPlaced(entry));
          if (item) { candidate = { resource, item }; break; }
        }
      }
      if (!candidate) break;
      place(candidate.item, candidate.resource, true);
    }
  }
}
