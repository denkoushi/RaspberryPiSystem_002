import { isUnitPiece } from '@raspi-system/shared-types';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { resolveGrindingPlanningBoardResource } from '../sortGrindingPlanningBoardItems';

import { buildChangedLayout } from './changedLayout';
import { buildPlanningBoardGanttLayout, dateToDay } from './planningBoardGanttLayout';
import { sameGanttValue } from './planningBoardGanttSharing';
import { buildUnitSegments } from './planningBoardUnitSegments';

import type { ChangedLayout, LayoutMove } from './changedLayout';
import type { GanttBar, GanttLayout, GanttLayoutOptions, GanttRow } from './planningBoardGanttLayout';

type Edit = { id: number; move?: LayoutMove };
type History = { id: number; index: ChangedLayout; move: LayoutMove };
type Indexed = {
  index: ChangedLayout;
  history: History[];
  slots: Map<string, number>;
  templates: Map<string, GanttBar>;
};
type Version = {
  options: GanttLayoutOptions;
  scope: string;
  indexed?: Indexed;
  layout: GanttLayout;
  deferred?: symbol;
  layoutItems?: GanttLayoutOptions['items'];
};

function prepare(options: GanttLayoutOptions, layout: GanttLayout) {
  if (options.allocation !== 'alternate' || options.alternatePartKeys?.length ||
    (options.category === 'all' && Object.values(options.processStates ?? {}).some(state => state.alternatePartKeys.length))) return;
  const result = buildChangedLayout(options);
  if (!result.ok) return;
  const slots = new Map(options.items.map((item, i) => [item.itemId, i]));
  const templates = new Map<string, GanttBar>();
  for (const group of layout.groups) for (const row of group.rows) for (const bar of row.bars) {
    templates.set(bar.item.itemId, bar);
  }
  return { index: result.index, history: [], slots, templates };
}

const RANK_FIELDS = new Set(['alternateRank', 'itemRevision', 'version']);
/** An order may renumber every bar of its lanes. Any other change needs a new index. */
function onlyRenumbered(before: GanttLayoutOptions['items'], after: GanttLayoutOptions['items'], movedId: string) {
  return after.every((item, i) => {
    const old = before[i]!;
    if (old === item || item.itemId === movedId) return old.itemId === item.itemId;
    const keys = Object.keys(item) as (keyof typeof item)[];
    return keys.length === Object.keys(old).length && keys.every(key => RANK_FIELDS.has(key) || sameGanttValue(old[key], item[key]));
  });
}

/** The full layout is the reference: an index that disagrees with it is not used again. */
function agrees({ index }: Indexed, layout: GanttLayout) {
  return layout.groups.every(({ rows }) => rows.every(({ key, bars }) => {
    const placed = new Map(index.window(key, 0, index.size(key)).bars.map(bar => [bar.itemId, bar]));
    return placed.size === bars.length && bars.every(({ item, start, end }) => {
      const bar = placed.get(item.itemId);
      return bar?.start === start && bar?.end === end;
    });
  }));
}

function advance(base: Indexed, edit: Edit, before: GanttLayoutOptions, options: GanttLayoutOptions): Indexed | undefined {
  const last = base.history.at(-1);
  const move = edit.move ?? (last?.id === edit.id ? last.move : undefined);
  if (!move) return;
  const item = options.items[base.slots.get(move.itemId)!];
  if (!item || item.itemId !== move.itemId || item.isCompleted || item.mountedResourceCd ||
    base.templates.get(move.itemId)?.item.mountedResourceCd ||
    resolveGrindingPlanningBoardResource(item, options.allocation) !== (edit.move ? move.target : move.source)) return;
  if (!onlyRenumbered(before.items, options.items, move.itemId)) return;
  if (!edit.move) return { ...base, index: last!.index, history: base.history.slice(0, -1) };
  const next = base.index.move(move);
  if (!next.ok) return;
  // The view reads both tails to size its rows. An order the index cannot finish goes to the full layout instead.
  try { for (const lane of [move.source, move.target]) next.index.window(lane, next.index.size(lane) - 1, 1); }
  catch { return; }
  return { ...base, index: next.index, history: [...base.history.slice(-9), { id: edit.id, index: base.index, move }] };
}

function reader({ index, templates, slots }: Indexed, options: GanttLayoutOptions, today: number, deferred = false) {
  const tests = new Map(options.testBars?.map((bar, i) => [bar.itemId, i] as const));
  return {
    deferred,
    end(resource: string) {
      const tail = index.window(resource, index.size(resource) - 1, 1).bars[0];
      return Math.min(today + 400, Math.max(today + 3, Math.ceil(tail?.end ?? today) + 1));
    },
    row(row: GanttRow, start: number, end: number, dayWidth: number): GanttRow {
      // Unknown work occupies 70 pixels even though it consumes no working time.
      const result = index.window(row.key, 0, index.size(row.key), { start: start - 70 / dayWidth, end });
      const ordered = result.bars.map(timing => {
        const { itemId, resource, start, end, segments, setup, waitFrom, predecessorEnd } = timing;
        const template = templates.get(itemId)!;
        const item = options.items[slots.get(itemId)!] ?? template.item;
        const lateDays = template.due ? Math.max(0, Math.ceil(end - dateToDay(template.due) - 1 - 1e-10)) : 0;
        const bar: GanttBar = { ...template, item, resource, start, end, segments, waitFrom, predecessorEnd,
          lateDays, tone: lateDays ? 'late' : 'planned', ...(isUnitPiece(item) ? buildUnitSegments(item, segments, setup) : {}) };
        return { bar, rank: tests.get(itemId) ?? timing.rank };
      });
      // Without a preview the row uses stored order, with tests appended after normal work.
      ordered.sort((a, b) => Number(a.bar.item.kind === 'test') - Number(b.bar.item.kind === 'test') || a.rank - b.rank);
      const bars = ordered.map(entry => entry.bar);
      return { ...row, bars, connectors: bars.flatMap(bar => bar.waitFrom == null ? [] : [{ start: bar.waitFrom, end: bar.start! }]) };
    }
  };
}

export type FoldedRange = ReturnType<typeof reader>;

export function usePlanningBoardGanttLayout(options: GanttLayoutOptions, scope = '') {
  const previous = useRef<Version | null>(null);
  const pending = useRef<Edit | null>(null);
  const [completed, setCompleted] = useState<symbol>();
  const version = useMemo<Version>(() => {
    const before = previous.current;
    const edit = pending.current;
    if (before?.scope === scope) {
      if (edit && before.indexed && options.items !== before.options.items &&
        options.items.length === before.options.items.length &&
        sameGanttValue({ ...before.options, items: undefined }, { ...options, items: undefined })) {
        const indexed = advance(before.indexed, edit, before.options, options);
        if (indexed) return { scope, options, layout: before.layout, layoutItems: before.layoutItems ?? before.options.items, indexed, deferred: Symbol() };
      }
      if (!edit && sameGanttValue(before.options, options)) return before;
    }
    const layout = buildPlanningBoardGanttLayout(options);
    const indexed = scope && options.now && !options.laneOrder ? prepare(options, layout) : undefined;
    return { scope, options, layout, indexed };
  }, [options, scope]);
  const current = useMemo<Version>(() => {
    if (!version.deferred || completed !== version.deferred) return version;
    const layout = buildPlanningBoardGanttLayout(version.options);
    return { scope: version.scope, options: version.options, layout,
      indexed: version.indexed && agrees(version.indexed, layout) ? version.indexed : prepare(version.options, layout) };
  }, [version, completed]);
  useLayoutEffect(() => {
    previous.current = current;
    pending.current = null;
  });
  useLayoutEffect(() => {
    const token = version.deferred;
    if (!token || completed === token) return;
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setCompleted(token)); });
    // A second interaction needs the current queue, shelf and acknowledgement revisions.
    const finish = () => flushSync(() => setCompleted(token));
    const events = ['pointerdown', 'keydown'];
    events.forEach(name => window.addEventListener(name, finish, true));
    return () => {
      cancelAnimationFrame(frame);
      events.forEach(name => window.removeEventListener(name, finish, true));
    };
  }, [version, completed]);
  const foldedRange = useMemo(() => current.indexed && reader(current.indexed, current.options, current.layout.today, Boolean(current.deferred)), [current]);
  const trackOrder = useCallback((id: number, itemId: string, source: string, target: string,
    targetId: string | undefined, placement: 'before' | 'after') => {
    const index = previous.current?.indexed?.index;
    if (!index) return;
    const from = index.position(source, itemId);
    const anchor = targetId == null ? index.size(target) : index.position(target, targetId);
    if (from == null || anchor == null || targetId === itemId) return;
    const to = anchor + Number(targetId != null && placement === 'after') - Number(source === target && from < anchor);
    pending.current = { id, move: { itemId, source, target, from, to } };
  }, []);
  const trackUndo = useCallback((id: number) => { pending.current = { id }; }, []);
  return { layout: current.layout, layoutItems: current.layoutItems ?? options.items, foldedRange, trackOrder, trackUndo };
}
