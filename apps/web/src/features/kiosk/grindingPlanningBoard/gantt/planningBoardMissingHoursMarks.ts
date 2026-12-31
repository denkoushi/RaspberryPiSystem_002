import { dateToDay, forwardLateness, isNormalGanttBar, waitConnectors, type GanttBar, type GanttLayout, type GanttRow, type NormalGanttBar } from './planningBoardGanttLayout';

type MissingHoursMark = NormalGanttBar & { missingHoursMark: true; start: number; end: number };
export const isMissingHoursMark = (bar: GanttBar): bar is MissingHoursMark =>
  'missingHoursMark' in bar && bar.missingHoursMark === true;

/** Which of two bars of one part carries its chips and triangle: an order before a tag, then the earlier one. */
export const precedesAsPartBar = (a: { missing: boolean; start: number }, b: { missing: boolean; start: number }) =>
  a.missing !== b.missing ? b.missing : a.start < b.start;

type WorkingStart = (resource: string, time: number) => number;
type Placement = { row: GanttRow; marks: MissingHoursMark[]; delta: number; lastEnd: number; tail?: number };
const cache = new WeakMap<GanttBar[], Placement>();

export const laterOrder = (due: string | null, orderDue: string | null) => !!due && (!orderDue || orderDue > due);

export function missingHoursMark(bar: NormalGanttBar, hasOrders: boolean, anchor: number | null | undefined, tail: () => number): MissingHoursMark {
  // A lane without orders has nothing to line up with: keep the place, only draw it as a tag.
  const end = !hasOrders ? bar.start! : anchor ?? tail();
  const mark: MissingHoursMark = { ...bar, missingHoursMark: true, start: end, end, segments: [],
    ...forwardLateness(end, bar.due ? dateToDay(bar.due) : null) };
  delete mark.waitFrom;
  delete mark.predecessorEnd;
  return mark;
}

function placeRow(row: GanttRow, resource: string, workingStart: WorkingStart): Placement | undefined {
  const cached = cache.get(row.bars);
  if (cached && (cached.tail === undefined || cached.tail === workingStart(resource, cached.lastEnd))) return cached;
  const missing = row.bars.filter(isNormalGanttBar).filter(bar => bar.item.standardHoursMissing && bar.start != null && !bar.arrivalPending);
  if (!missing.length) return;
  const orders = row.bars.filter(bar => isNormalGanttBar(bar) && !bar.item.standardHoursMissing && bar.start != null && bar.end != null);
  const lastEnd = orders.reduce((end, bar) => Math.max(end, bar.end!), -Infinity);
  const before = new Map<GanttBar | undefined, MissingHoursMark[]>();
  let tail: number | undefined;
  let delta = 0;
  const marks = missing.map((bar): MissingHoursMark => {
    let anchor: GanttBar | undefined;
    if (bar.due) for (const order of orders) {
      if (laterOrder(bar.due, order.due) && (!anchor || order.start! < anchor.start!)) anchor = order;
    }
    const mark = missingHoursMark(bar, !!orders.length, anchor?.start, () => tail ??= workingStart(resource, lastEnd));
    delta += Number(mark.tone === 'late') - Number(bar.tone === 'late');
    const bucket = before.get(anchor) ?? [];
    bucket.push(mark);
    before.set(anchor, bucket);
    return mark;
  });
  const removed = new Set<GanttBar>(missing);
  const bars = row.bars.filter(bar => !removed.has(bar)).flatMap(bar => [...(before.get(bar) ?? []), bar]).concat(before.get(undefined) ?? []);
  const connectors = waitConnectors(bars);
  const result = { row: { ...row, bars, connectors }, marks, delta, lastEnd, tail };
  cache.set(row.bars, result);
  return result;
}

export function replaceForwardQueue(queue: GanttLayout['forwardQueue'], replacements: ReadonlyMap<string, GanttBar>) {
  return queue?.map(bar => bar.arrivalPending ? bar : replacements.get(bar.item.itemId) ?? bar);
}

export function placeMissingHoursMarks(layout: GanttLayout, workingStart: WorkingStart): GanttLayout {
  if (layout.mode !== 'forward') return layout;
  const replacements = new Map<string, MissingHoursMark>();
  let lateCount = layout.lateCount ?? 0;
  const groups = layout.groups.map(group => {
    const resource = group.resource;
    if (!resource) return group;
    const rows = group.rows.map(row => {
      const placed = placeRow(row, resource, workingStart);
      if (!placed) return row;
      lateCount += placed.delta;
      for (const mark of placed.marks) replacements.set(mark.item.itemId, mark);
      return placed.row;
    });
    return rows.some((row, i) => row !== group.rows[i]) ? { ...group, rows } : group;
  });
  if (!replacements.size) return layout;
  const forwardQueue = replaceForwardQueue(layout.forwardQueue, replacements);
  return { ...layout, groups, lateCount, forwardQueue };
}
