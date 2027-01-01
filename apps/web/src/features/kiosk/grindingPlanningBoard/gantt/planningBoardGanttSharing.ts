import type { LaneIndex } from './laneIndex';
import type { GanttBar, GanttLayout, GanttRow } from './planningBoardGanttLayout';

// Only the view reuses these rows. Write actions receive the current item via the view's event bridge.
// Acknowledgement metadata does not change any pixels or hit targets.
// Layout data is ordered JSON, apart from the clock and the break settings.
export function sameGanttValue(a: unknown, b: unknown, row = false, item = false): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameGanttValue(a[i], b[i], row)) return false;
    return true;
  }
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const key of a) if (!b.has(key)) return false;
    return true;
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(right);
  let index = 0;
  for (const key of Object.keys(left)) {
    if (ignored(left, key, item)) continue;
    while (index < keys.length && ignored(right, keys[index]!, item)) index++;
    if (keys[index++] !== key || !sameGanttValue(left[key], right[key], row && !item, row && !item && key === 'item')) return false;
  }
  while (index < keys.length) if (!ignored(right, keys[index++]!, item)) return false;
  return true;
}

function ignored(value: Record<string, unknown>, key: string, item: boolean) {
  return value[key] === undefined || (item && (key === 'version' || key === 'itemRevision'));
}

const numbered = new WeakMap<GanttBar, GanttBar>();
/** The same bar under the same number is the same object, so that nothing has to be compared again. */
export function withAlternateIndex(bar: GanttBar, alternateIndex: number) {
  if (bar.alternateIndex === alternateIndex) return bar;
  let next = numbered.get(bar);
  if (next?.alternateIndex !== alternateIndex) numbered.set(bar, next = { ...bar, alternateIndex });
  return next;
}

export const indexedLayouts = new WeakMap<GanttLayout, {
  index: LaneIndex;
  token: (key: string) => object | undefined;
  window: (key: string) => Pick<GanttRow, 'bars' | 'connectors'>;
  queueKeys?: string[];
  saved: (key: string) => GanttBar[];
  savedIds: (key: string) => string[];
  project: (groups: GanttLayout['groups'], pane?: boolean, shared?: boolean) => GanttLayout;
}>();

export function projectGanttLayout(layout: GanttLayout, groups: GanttLayout['groups'], pane = false) {
  const indexed = indexedLayouts.get(layout);
  if (indexed) return indexed.project(groups, pane);
  if (!pane) return { ...layout, groups };
  return { ...layout, groups, forwardQueue: layout.forwardQueue?.filter(bar => bar.resource === groups[0]!.resource) };
}

function sameIndexedLayout(previous: GanttLayout, next: GanttLayout) {
  const a = indexedLayouts.get(previous), b = indexedLayouts.get(next)!;
  if (previous.now !== next.now || previous.start !== next.start || previous.end !== next.end ||
    previous.completedOnly !== next.completedOnly || previous.mode !== next.mode || previous.groups.length !== next.groups.length) return false;
  const unchanged = (key: string) => a && a.token(key) === b.token(key);
  if (a) for (const { key } of next.groups) {
    if (unchanged(key)) continue;
    if (a.index.size(key) !== b.index.size(key)) return false;
    const id = b.index.changedItem(key);
    // The saved queue is compared exactly, so its lanes may be ruled out as strictly.
    if (id && !sameGanttValue({ item: a.index.input(id) }, { item: b.index.input(id) }, !b.queueKeys?.includes(key))) return false;
  }
  for (const [i, group] of next.groups.entries()) {
    const old = previous.groups[i]!;
    const key = group.resource!;
    if (key !== old.resource || group.category !== old.category || group.label !== old.label || old.rows.length !== 1) return false;
    if (!unchanged(key)) {
      const row = a ? a.window(key) : old.rows[0]!;
      const current = b.window(key);
      if (!sameGanttValue(row.bars, current.bars, true) || !sameGanttValue(row.connectors, current.connectors)) return false;
    }
  }
  if (!a) return sameGanttValue(previous.forwardQueue, b.queueKeys?.flatMap(b.saved));
  return sameGanttValue(a.queueKeys, b.queueKeys) &&
    !b.queueKeys?.some(key => !unchanged(key) && !sameGanttValue(a.saved(key), b.saved(key)));
}

export function sharePlanningBoardGanttLayout(previous: GanttLayout | null, next: GanttLayout): GanttLayout {
  if (!previous || previous === next) return next;
  const indexed = indexedLayouts.get(next);
  if (indexed) return sameIndexedLayout(previous, next) ? previous : indexed.project(next.groups, false, true);
  const prior = indexedLayouts.get(previous);
  const oldGroups = new Map(previous.groups.map((group) => [group.key, group]));
  const groups = next.groups.map((group) => {
    const old = oldGroups.get(group.key);
    if (!old) return group;
    const oldRows = new Map(old.rows.map((row) => [row.key, row]));
    const rows = group.rows.map((row) => {
      const before = oldRows.get(row.key);
      if (prior && before) {
        const data = prior.window(row.key);
        return sameGanttValue(data.bars, row.bars, true) && sameGanttValue(data.connectors, row.connectors) ? before : row;
      }
      return before && sameGanttValue(before, row, true) ? before : row;
    });
    return old.label === group.label && old.resource === group.resource && old.category === group.category &&
      old.rows.length === rows.length && rows.every((row, index) => row === old.rows[index]) ? old : { ...group, rows };
  });
  return previous.start === next.start && previous.end === next.end && previous.today === next.today &&
    previous.now === next.now && previous.mode === next.mode && previous.overlapCount === next.overlapCount &&
    previous.lateCount === next.lateCount && previous.completedOnly === next.completedOnly &&
    sameGanttValue(prior ? prior.queueKeys?.flatMap(prior.saved) : previous.forwardQueue, next.forwardQueue) &&
    groups.length === previous.groups.length && groups.every((group, index) => group === previous.groups[index])
    ? previous : { ...next, groups };
}

export function sameGanttDetails<T>(next: ReadonlyMap<string, T>, previous: ReadonlyMap<string, T>) {
  if (next === previous) return true;
  if (next.size !== previous.size) return false;
  for (const [key, value] of next) if (!sameGanttValue(value, previous.get(key))) return false;
  return true;
}
