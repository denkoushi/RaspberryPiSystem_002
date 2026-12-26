// Copied verbatim from a94d411e apps/web/src/features/kiosk/grindingPlanningBoard/gantt/planningBoardGanttLayout.ts
// (markOperationSplitBars, the working-time helpers and buildForwardPlanningBoardGanttLayout), before the scheduler's readiness gates.
// Test-only answer key (.cursor/rules/02-core-architecture.mdc). The PR that changes one of these rules on purpose deletes this copy and the differential test.
import { GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS, firstCountingPlanningBoardBar, ganttRequiredMinutes, isUnitPiece, planningBoardMountMinutes, planningBoardRankBand, planningBoardTestBarBand, planningBoardUnitSetupMinutes, requiredMinutesUnknown, unitSetupMinutesByResource } from '@raspi-system/shared-types';

import { isVisibleByArrival } from '../../../../isVisibleByArrival';
import { mergeVisibleResourceOrder } from '../../../mergeVisibleResourceOrder';
import {
  sortMixedPlanningBoardLane,
  sortPlanningBoardResources,
  resolveGrindingPlanningBoardDueDate,
  activePlanningBoardItem,
  resolveGrindingPlanningBoardResource,
  sortGrindingPlanningBoardItems
} from '../../../sortGrindingPlanningBoardItems';
import { laneAlternation } from '../../planningBoardAlternateOrder';
import { NO_PREDECESSORS, dateToDay, forwardPlanningBoardPredecessors, jstDay, planningBoardPartKey } from '../../planningBoardGanttLayout';
import { buildUnitSegments } from '../../planningBoardUnitSegments';

import type { GanttBar, GanttGroup, GanttLayout, GanttLayoutOptions, GanttRow } from '../../planningBoardGanttLayout';
import type { GrindingPlanningBoardBar, GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

function markOperationSplitBars(bars: GanttBar[], items: readonly GrindingPlanningBoardItem[]) {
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

// 8H/10H count working time only: the shift starts at 8:00 and pauses for these breaks (minutes after midnight).
const SHIFT_START_MINUTES = 8 * 60;
const BREAKS_MINUTES: readonly (readonly [number, number])[] = [[10 * 60, 10 * 60 + 10], [12 * 60 + 10, 12 * 60 + 50], [14 * 60 + 50, 15 * 60]];

/** Working periods of one day as fractions of the day; 24H runs without breaks. */
function workingPeriods(hours: number, pausesForBreaks = true): { start: number; end: number }[] {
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

/** The working period that contains `time`, or the next one after it. */
function workingPeriodFrom(time: number, hours: number, pausesForBreaks: boolean): { start: number; end: number } {
  const day = Math.floor(time + 1e-10);
  for (const offset of [0, 1]) {
    for (const period of workingPeriods(hours, pausesForBreaks)) {
      const start = day + offset + period.start;
      const end = day + offset + period.end;
      if (time < end - 1e-10) return { start: Math.max(time, start), end };
    }
  }
  return { start: day + 1, end: day + 1 };
}

function nextWorkingStart(time: number, hours: number, pausesForBreaks: boolean): number {
  return workingPeriodFrom(time, hours, pausesForBreaks).start;
}

function placeForward(time: number, minutes: number, hours: number, pausesForBreaks: boolean) {
  const start = nextWorkingStart(time, hours, pausesForBreaks);
  let cursor = start;
  let remaining = minutes / 1440;
  const segments: { start: number; end: number }[] = [];
  while (remaining > 1e-10) {
    const period = workingPeriodFrom(cursor, hours, pausesForBreaks);
    const take = Math.min(remaining, period.end - period.start);
    segments.push({ start: period.start, end: period.start + take });
    cursor = period.start + take;
    remaining -= take;
  }
  return { start, end: cursor, segments };
}

export function legacyBuildForwardPlanningBoardGanttLayout(options: GanttLayoutOptions): GanttLayout {
  const { allocation, view, seibanOrder, resources, dailyHoursByResource, scale } = options;
  const now = jstDay(options.now ?? new Date());
  const today = Math.floor(now);
  const active = activePlanningBoardItem(options);
  const sorted = sortGrindingPlanningBoardItems(options.items.filter((item) => !item.isCompleted && active(item)), seibanOrder, 'resource', allocation, options);
  const mixed: GrindingPlanningBoardBar[] = [...sorted, ...(view === 'resource' ? (options.testBars ?? []).filter((item) => !item.isCompleted && !item.deletedAt) : [])];
  const visible = (item: GrindingPlanningBoardBar) => item.kind === 'test' || isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled));
  const schedulingItems = mixed.filter(visible);
  const { parts, predecessors, processCounts } = forwardPlanningBoardPredecessors(schedulingItems.filter((item): item is GrindingPlanningBoardItem => item.kind !== 'test'));
  const allLanes = new Map<string, GrindingPlanningBoardBar[]>();
  for (const item of mixed) {
    const resource = resolveGrindingPlanningBoardResource(item, allocation) ?? '未設定';
    const queue = allLanes.get(resource);
    if (queue) queue.push(item);
    else allLanes.set(resource, [item]);
  }
  const alternate = laneAlternation(options);
  const alternated = new Set<string>();
  const countingHeads = new Map<string, GrindingPlanningBoardBar | undefined>();
  for (const [resource, queue] of allLanes) {
    if (queue.some((item) => item.kind === 'test')) {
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
    const reordered = alternate?.(queue, resource);
    if (reordered && reordered !== queue) {
      allLanes.set(resource, [...reordered]);
      alternated.add(resource);
    }
    countingHeads.set(resource, order && alternated.has(resource) ? storedHead : countingHead());
  }
  const lanes = new Map([...allLanes].map(([resource, queue]) => [resource,
    queue.filter(visible)]));
  const heads = new Map<string, number>();
  const scheduled = new Map<string, GanttBar>();
  const cursors = new Map<string, number>();
  const previousParts = new Map<string, string>();
  const previousPieceIds = new Map<string, string | undefined>();
  const setupByResource = unitSetupMinutesByResource(options.resourceMinutes);
  const isReady = (item: GrindingPlanningBoardBar) => {
    for (const id of predecessors.get(item.itemId) ?? NO_PREDECESSORS) if (!scheduled.has(id)) return false;
    return true;
  };
  const readyAt = (item: GrindingPlanningBoardBar) => {
    let ready = now;
    for (const id of predecessors.get(item.itemId) ?? NO_PREDECESSORS) ready = Math.max(ready, scheduled.get(id)?.end ?? now);
    return ready;
  };
  const place = (item: GrindingPlanningBoardBar, resource: string, countingStart?: number) => {
    const hours = dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS;
    const pausesForBreaks = !options.runsThroughBreaks?.has(resource);
    const cursor = nextWorkingStart(cursors.get(resource) ?? now, hours, pausesForBreaks);
    const ready = readyAt(item);
    const countingMinutes = countingStart !== undefined
      ? (item.kind === 'test' ? item.minutes : planningBoardMountMinutes(item, setupByResource.get(resource))) : undefined;
    const unknown = countingMinutes === null || requiredMinutesUnknown(item);
    const setup = planningBoardUnitSetupMinutes(item, previousParts.get(resource), previousPieceIds.get(resource), setupByResource.get(resource));
    // The physical machine runs on wall-clock time, including breaks. Until the server completes it,
    // the head stays visible up to the next working moment instead of falling behind "now".
    const wallClock = countingStart !== undefined && countingMinutes != null;
    const mountedHead = countingHeads.get(resource) === item && item.mountedResourceCd === resource;
    let timing;
    if (wallClock) {
      const end = Math.max(countingStart + countingMinutes / 1440, cursor);
      timing = { start: countingStart, end, segments: [{ start: countingStart, end }] };
    } else {
      timing = placeForward(Math.max(cursor, ready), unknown ? 0 : ganttRequiredMinutes(item)! + setup, hours, pausesForBreaks);
    }
    if (item.kind === 'test') previousParts.delete(resource);
    else previousParts.set(resource, item.fhincd);
    previousPieceIds.set(resource, item.kind === 'piece' ? item.pieceId : undefined);
    const due = resolveGrindingPlanningBoardDueDate(item, allocation);
    const lateDays = due ? Math.max(0, Math.ceil(timing.end - dateToDay(due) - 1 - 1e-10)) : 0;
    scheduled.set(item.itemId, { item, resource, due, unknown, ...timing,
      partKey: planningBoardPartKey(item), tone: lateDays > 0 ? 'late' : 'planned', lateDays,
      overlaps: [], flagged: false,
      ...(isUnitPiece(item) ? buildUnitSegments(item, timing.segments, setup) : {}),
      ...(mountedHead ? { mountedHead: true } : {}),
      ...(wallClock && (item.kind !== 'test' || mountedHead) ? { mountedHeadMinutes: countingMinutes } : {}),
      ...(!wallClock && ready > cursor + 1e-10 ? { waitFrom: cursor, predecessorEnd: ready } : {}) });
    cursors.set(resource, Math.max(now, timing.end));
  };
  for (const [resource, queue] of lanes) {
    const head = countingHeads.get(resource);
    if (!head || !queue.includes(head) || head.mountedResourceCd !== resource || !head.countingStartedAt) continue;
    const start = jstDay(new Date(head.countingStartedAt));
    if (Number.isFinite(start)) place(head, resource, start);
  }
  // Resolve resource heads only after their predecessors. Each pass schedules work, so it is bounded.
  while (scheduled.size < schedulingItems.length) {
    let progressed = false;
    for (const [resource, queue] of lanes) {
      let head = heads.get(resource) ?? 0;
      while (head < queue.length) {
        const item = queue[head]!;
        if (!scheduled.has(item.itemId)) {
          if (!isReady(item)) break;
          const hours = dailyHoursByResource[resource] ?? GRINDING_PLANNING_BOARD_DEFAULT_RESOURCE_DAILY_HOURS;
          const cursor = nextWorkingStart(cursors.get(resource) ?? now, hours, !options.runsThroughBreaks?.has(resource));
          if (readyAt(item) > cursor + 1e-10) {
            let filler: GrindingPlanningBoardBar | undefined;
            for (let index = head + 1; index < queue.length; index++) {
              const candidate = queue[index]!;
              if (candidate.kind === 'test') break;
              if (scheduled.has(candidate.itemId)) continue;
              if (isReady(candidate) && readyAt(candidate) <= cursor + 1e-10) {
                filler = candidate;
                break;
              }
            }
            if (filler) {
              place(filler, resource); progressed = true;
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
          if (scheduled.has(item.itemId)) continue;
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
          const item = queue.slice(heads.get(resource) ?? 0).find((entry) => !scheduled.has(entry.itemId));
          if (item) { candidate = { resource, item }; break; }
        }
      }
      if (!candidate) break;
      place(candidate.item, candidate.resource);
    }
  }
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
  // Keep pending items in their ranked slots while arrived items follow actual scheduling (including fillers).
  const forwardQueue = options.arrivalFilterEnabled ? [...allLanes].flatMap(([resource, queue]) => {
    const byId = new Map(queue.map((item): [string, GanttBar] => [item.itemId, scheduled.get(item.itemId) ?? {
      item, resource, due: resolveGrindingPlanningBoardDueDate(item, allocation), partKey: planningBoardPartKey(item),
      start: null, end: null, unknown: requiredMinutesUnknown(item),
      tone: 'planned', overlaps: [], flagged: false, arrivalPending: true
    }]));
    const visibleOrder = bars.filter((bar) => bar.resource === resource).sort((a, b) => a.start! - b.start!)
      .map((bar) => bar.item.itemId);
    return mergeVisibleResourceOrder(queue.map((item) => item.itemId), visibleOrder).map((id) => byId.get(id)!);
  }) : undefined;
  if (alternated.size) (forwardQueue ?? bars).forEach((bar, index) => {
    if (alternated.has(bar.resource)) bar.alternateIndex = index;
  });
  const row = (key: string, label: string, detail: string, members: GanttBar[]): GanttRow => ({
    key, label, detail, bars: members, flagged: false,
    connectors: members.filter((bar) => bar.waitFrom != null).map((bar) => ({ start: bar.waitFrom!, end: bar.start! }))
  });
  const groups: GanttGroup[] = view === 'resource'
    ? sortPlanningBoardResources([...new Set([...resources, ...bars.map((bar) => bar.resource)])], options.category, options.resourceCategories).map((resource) => ({
      key: resource, label: resource, resource,
        category: options.category === 'all' ? options.resourceCategories?.[resource] : undefined,
      rows: [row(resource, resource, '', bars.filter((bar) => bar.resource === resource))]
    }))
    : [...new Set([...seibanOrder, ...sorted.map((item) => item.fseiban)])].flatMap((seiban) => {
      const chains = [...parts.entries()].map(([key, chain]) => [key, chain.filter((item) => isVisibleByArrival(item, Boolean(options.arrivalFilterEnabled)))] as const)
        .filter(([, chain]) => chain[0]?.fseiban === seiban);
      return chains.length ? [{ key: seiban, label: `${seiban} ${chains[0]![1][0]!.machineName ?? ''}`, resource: null,
        rows: chains.map(([key, chain]) => row(key, chain[0]!.fhinmei || chain[0]!.fhincd,
          `${chain[0]!.fhincd} · ${processCounts?.get(key) ?? chain.length}工程`, chain.map((item) => scheduled.get(item.itemId)!))) }] : [];
    });
  markOperationSplitBars([...bars, ...(forwardQueue ?? [])], options.items);
  return { groups, start: bars.reduce((start, bar) => bar.start == null ? start : Math.min(start, Math.floor(bar.start)), today), today, now, mode: 'forward', overlapCount: 0, forwardQueue,
    end: Math.min(today + 400, Math.max(today + scale + 2, ...bars.map((bar) => Math.ceil(bar.end!) + 1))),
    lateCount: bars.filter((bar) => bar.tone === 'late').length,
    completedOnly: (options.items.length > 0 || (options.testBars?.length ?? 0) > 0) && mixed.length === 0 };
}
