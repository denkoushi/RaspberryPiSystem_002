import { planningBoardMountMinutes } from '@raspi-system/shared-types';

import { counts, duration } from './changedLayoutTree';
import { predecessorEnd, skip, working } from './changedLayoutWindow';
import { READY_EPSILON } from './planningBoardForwardFillers';
import { jstDay, placeForward } from './planningBoardGanttLayout';

import type { Entry, Gate, Machine, Stats, Tree } from './changedLayoutTree';
import type { Run } from './changedLayoutWindow';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Lane = { machine: Machine; tree?: Tree; upstream: ReadonlySet<string>; pendingOrder: number };
type Picked = { tree: Tree; rank: number };

export function mounted(lane: Lane) {
  const head = lane.tree?.counting;
  const item = head?.item;
  if (item?.mountedResourceCd !== lane.machine.resource || !item.countingStartedAt) return;
  const start = jstDay(new Date(item.countingStartedAt));
  if (Number.isFinite(start)) return { head, start };
}

export function independent(tree: Tree, end: number, stats: Stats): boolean {
  stats.nodes++;
  if (!tree.waits || end <= 0) return true;
  if (!tree.left || tree.size <= end) return false;
  return independent(tree.left, end, stats) && independent(tree.right!, end - tree.left.size, stats);
}

// Only machines that can unblock the requested lane participate in a pass.
function sources(lanes: ReadonlyMap<string, Lane>, resource: string) {
  const keys = new Set([resource]);
  for (const key of keys) for (const source of lanes.get(key)!.upstream) keys.add(source);
  const order = (lane: Lane) => Math.min(lane.tree?.order ?? Infinity, lane.pendingOrder);
  return [...keys].map(key => lanes.get(key)!).filter(lane => lane.tree).sort((a, b) => order(a) - order(b));
}

// Holes from gap fillers are local to this traversal. Skip whole untouched
// subtrees between gates, and never use a test or cross its slot as a filler.
function pending(root: Tree, ready: (entry: Entry) => number, epoch: () => number, stats: Stats) {
  const done = new Set<Tree>(), split = new Set<Tree>();
  function find(test: (tree: Tree) => boolean, tree = root, rank = 0): Picked | undefined {
    stats.nodes++;
    if (done.has(tree)) return;
    if (!split.has(tree) && test(tree)) return { tree, rank };
    if (!tree.left) return;
    return find(test, tree.left, rank) ?? find(test, tree.right!, rank + tree.left.size);
  }
  function take({ tree, rank }: Picked, node = root): boolean {
    stats.nodes++;
    if (tree !== node) {
      split.add(node);
      const l = node.left!, r = node.right!;
      if (rank < l.size) {
        if (!take({ tree, rank }, l) || !done.has(r)) return false;
      } else if (!take({ tree, rank: rank - l.size }, r) || !done.has(l)) return false;
    }
    done.add(node);
    return true;
  }
  function nextTest(node: Tree, after: number, rank = 0): number {
    stats.nodes++;
    if (!node.test || rank + node.size <= after + 1) return Infinity;
    if (!node.left) return rank;
    const at = nextTest(node.left, after, rank);
    return at < Infinity ? at : nextTest(node.right!, after, rank + node.left.size);
  }
  // A failed search stays valid until another gate opens or the cursor advances.
  const blocked = new Map<Tree, { epoch: number; limit: number }>();
  function candidate(limit: number, after = -1) {
    // Even a test placed earlier by a deadlock escape still fences its slot.
    const fence = limit === Infinity ? root.size : nextTest(root, after);
    function search(tree: Tree, rank: number): Picked | undefined {
      stats.nodes++;
      if (rank >= fence || done.has(tree)) return;
      const saved = blocked.get(tree);
      if (saved && saved.epoch === epoch() && saved.limit >= limit) return;
      if (tree.left) {
        const hit = search(tree.left, rank) ?? search(tree.right!, rank + tree.left.size);
        if (hit) return hit;
      } else {
        stats.candidates++;
        const at = ready(tree.first);
        if (Number.isFinite(at) && at <= limit) return { tree, rank };
      }
      if (rank + tree.size <= fence) blocked.set(tree, { epoch: epoch(), limit });
    }
    return search(root, 0);
  }
  return {
    take, candidate,
    head: () => find(t => !t.event || !t.left),
    counting: (entry: Entry) => {
      let tree = root, rank = 0;
      while (tree.left) {
        stats.nodes++;
        if (tree.left.counting === entry) tree = tree.left;
        else { rank += tree.left.size; tree = tree.right!; }
      }
      return { tree, rank };
    }
  };
}

type Observed = Map<string, Map<number, number>>;
type GateState = { remaining: number; end: number; checked: number };

// An independent source completes on its first turn. Resolve only the
// predecessor IDs actually queried, including the ones checked for fillers.
function* schedule(lanes: ReadonlyMap<string, Lane>, target: string, now: number, stats: Stats,
  serials: ReadonlyMap<string, number>, observed: Observed): Generator<Run> {
  const gates = new Map<Gate, GateState>();
  const complete: Lane[] = [];
  function gateFor(ids: Gate) {
    let gate = gates.get(ids);
    if (!gate) {
      gate = { remaining: ids.length, end: now, checked: 0 };
      gates.set(ids, gate);
    }
    return gate;
  }
  function ready({ wait }: Entry) {
    if (!wait?.length) return now;
    const gate = gateFor(wait);
    while (gate.remaining && gate.checked < complete.length) {
      const { machine, tree } = complete[gate.checked++]!;
      for (const id of wait) {
        const serial = serials.get(id)!;
        const end = predecessorEnd(machine, tree!, serial, now, stats);
        if (end === undefined) continue;
        gate.remaining--;
        gate.end = Math.max(gate.end, end);
        observed.get(machine.resource)!.set(serial, end);
      }
    }
    return gate.remaining ? Infinity : gate.end;
  }
  let epoch = 0;
  const states = sources(lanes, target).map(lane => ({
    lane, queue: pending(lane.tree!, ready, () => epoch, stats), cursor: working(lane.machine, now), prev: undefined as Bar | undefined
  }));
  function* place(state: typeof states[number], pick: Picked, counting?: number): Generator<Run> {
    const { lane: { machine }, cursor, prev } = state;
    const { tree } = pick;
    const { item, signal, wait } = tree.first;
    const minutes = counting === undefined ? null :
      item.kind === 'test' ? item.minutes : planningBoardMountMinutes(item, machine.setup);
    const wall = counting !== undefined && minutes !== null;
    const at = ready(tree.first);
    const readyAt = Number.isFinite(at) ? at : (wait && gates.get(wait)?.end) ?? now;
    const start = wall ? counting : working(machine, Math.max(cursor, readyAt));
    const mountedEnd = wall ? Math.max(start + minutes / 1440, cursor) : undefined;
    if (wait || signal) stats.dependencies++;
    if (machine.resource === target) yield { ...pick, start, prev, mountedEnd,
      ...(!wall && readyAt > cursor + READY_EPSILON ? { waitFrom: cursor, predecessorEnd: readyAt } : {}) };
    if (signal || mountedEnd !== undefined) {
      const end = mountedEnd ?? placeForward(start, duration(machine, item, prev), machine.hours, machine.pauses).end;
      state.cursor = working(machine, end);
      if (signal) {
        const gate = gateFor(signal);
        if (--gate.remaining === 0) epoch++;
        gate.end = Math.max(gate.end, end);
      }
    } else state.cursor = skip(machine, tree, start, prev, stats);
    state.prev = tree.last.item;
    state.queue.take(pick);
  }
  for (const state of states) {
    const mount = mounted(state.lane);
    if (mount) yield* place(state, state.queue.counting(mount.head!)!, mount.start);
  }
  while (true) {
    let progress = false;
    for (const state of states) {
      const { machine, tree } = state.lane;
      if (machine.resource !== target && !tree!.waits && !mounted(state.lane)) {
        if (!observed.has(machine.resource)) {
          epoch++;
          complete.push(state.lane);
          observed.set(machine.resource, new Map());
          progress = true;
        }
        continue;
      }
      for (let head = state.queue.head(); head; head = state.queue.head()) {
        const time = ready(head.tree.first);
        if (!Number.isFinite(time)) break;
        const limit = state.cursor + READY_EPSILON;
        const filler = time > limit && !head.tree.test ? state.queue.candidate(limit, head.rank) : undefined;
        yield* place(state, filler ?? head);
        progress = true;
      }
    }
    if (progress) continue;
    for (const state of states) {
      if (observed.has(state.lane.machine.resource)) continue;
      const escape = state.queue.candidate(Infinity);
      if (!escape) continue;
      yield* place(state, escape);
      progress = true;
      break;
    }
    if (!progress) return;
  }
}

// Resume at the last requested window. Earlier scroll positions use the run index.
export function scheduleRuns(lanes: ReadonlyMap<string, Lane>, target: string, now: number, serials: ReadonlyMap<string, number>) {
  const stats = counts(), observed: Observed = new Map();
  const stream = schedule(lanes, target, now, stats, serials, observed);
  const runs: (Run & { offset: number })[] = [];
  let size = 0;
  function read(from: number, end: number, interval?: { start: number; end: number }) {
    while (size < end) {
      const next = stream.next();
      if (next.done) throw new Error('Incomplete forward schedule');
      runs.push({ ...next.value, offset: size });
      size += next.value.tree.size;
    }
    let lo = 0, hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (interval ? (runs[mid + 1]?.start ?? Infinity) <= interval.start : runs[mid]!.offset + runs[mid]!.tree.size <= from) lo = mid + 1;
      else hi = mid;
    }
    const result = [];
    for (let i = lo; i < runs.length && runs[i]!.offset < end; i++) {
      const run = runs[i]!;
      if (interval && (run.waitFrom ?? run.start) >= interval.end) break;
      result.push(run);
    }
    return result;
  }
  return { read, stats, observed, size: () => size, dirty: new Set<string>() };
}

// The old pass is valid through its recorded horizon if every observed
// completion (including rejected candidates) is unchanged.
export function unchanged(reader: ReturnType<typeof scheduleRuns>, lanes: ReadonlyMap<string, Lane>, now: number, stats: Stats) {
  for (const key of reader.dirty) {
    const lane = lanes.get(key)!;
    for (const [serial, end] of reader.observed.get(key) ?? []) {
      if (predecessorEnd(lane.machine, lane.tree!, serial, now, stats) !== end) return false;
    }
  }
  return true;
}
