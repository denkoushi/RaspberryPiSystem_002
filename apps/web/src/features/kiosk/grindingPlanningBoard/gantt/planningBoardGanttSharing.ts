import type { GanttLayout } from './planningBoardGanttLayout';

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

export function sharePlanningBoardGanttLayout(previous: GanttLayout | null, next: GanttLayout): GanttLayout {
  if (!previous || previous === next) return next;
  const oldGroups = new Map(previous.groups.map((group) => [group.key, group]));
  const groups = next.groups.map((group) => {
    const old = oldGroups.get(group.key);
    if (!old) return group;
    const oldRows = new Map(old.rows.map((row) => [row.key, row]));
    const rows = group.rows.map((row) => {
      const before = oldRows.get(row.key);
      return before && sameGanttValue(before, row, true) ? before : row;
    });
    return old.label === group.label && old.resource === group.resource && old.category === group.category &&
      old.rows.length === rows.length && rows.every((row, index) => row === old.rows[index]) ? old : { ...group, rows };
  });
  return previous.start === next.start && previous.end === next.end && previous.today === next.today &&
    previous.now === next.now && previous.mode === next.mode && previous.overlapCount === next.overlapCount &&
    previous.lateCount === next.lateCount && previous.completedOnly === next.completedOnly &&
    sameGanttValue(previous.forwardQueue, next.forwardQueue) &&
    groups.length === previous.groups.length && groups.every((group, index) => group === previous.groups[index])
    ? previous : { ...next, groups };
}

export function sameGanttDetails<T>(next: ReadonlyMap<string, T>, previous: ReadonlyMap<string, T>) {
  if (next === previous) return true;
  if (next.size !== previous.size) return false;
  for (const [key, value] of next) if (!sameGanttValue(value, previous.get(key))) return false;
  return true;
}
