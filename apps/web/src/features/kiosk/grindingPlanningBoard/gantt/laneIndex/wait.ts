import { READY_EPSILON, forwardCountingStart } from '../planningBoardForwardFillers';

import { rankOf } from './lane';
import { select } from './tree';
import { expand, place, skip, working } from './window';

import type { Compare, Lane } from './lane';
import type { Entry, Link, Stats, Tree } from './tree';
import type { IndexedBar, Query, Run } from './window';
import type { GrindingPlanningBoardBar as Bar } from '@raspi-system/shared-types';

export type Board = {
  lanes: Map<string, Lane>; lookup: (id: string, stats: Stats) => Entry | undefined;
  stored: Compare; now: number;
};
type Picked = { tree: Tree; rank: number };
export type Scheduled = Run & { offset: number };
type Recorded = Scheduled & { through: number };
type Request = Query | { runs: Scheduled[] };

function mounted(lane: Lane) {
  const head = lane.raw?.counting;
  if (!head?.visible) return;
  const start = forwardCountingStart(head.item, lane.machine.resource);
  if (start !== undefined) return { head, start };
}

// Unvisited subtrees need no allocation. Opening a gate or removing a run
// changes the minimum ready time only along its path to the root.
function pending(root: Tree, now: number) {
  const done = new Set<Tree>(), split = new Set<Tree>(), times = new Map<Tree, number>();
  const earliest = (tree: Tree) => times.get(tree) ?? (tree.free ? now : Infinity);
  function mark(pick: { rank: number; tree?: Tree }, time: number, stats: Stats, node = root, at = pick.rank) {
    stats.nodes++;
    if (done.has(node)) return;
    if (node === pick.tree || !node.left) {
      if (time === Infinity) done.add(node);
      times.set(node, time);
      return;
    }
    const l = node.left, r = node.right!;
    if (at < l.size) mark(pick, time, stats, l, at);
    else mark(pick, time, stats, r, at - l.size);
    if (time === Infinity) {
      split.add(node);
      if (done.has(l) && done.has(r)) done.add(node);
    }
    times.set(node, Math.min(earliest(l), earliest(r)));
  }
  function head(stats: Stats, tree = root, rank = 0): Picked | undefined {
    stats.nodes++;
    if (done.has(tree)) return;
    if (!tree.left || (!tree.event && !split.has(tree))) return { tree, rank };
    if (done.has(tree.left)) return head(stats, tree.right!, rank + tree.left.size);
    return head(stats, tree.left, rank);
  }
  function nextTest(node: Tree, after: number, stats: Stats, rank = 0): number {
    stats.nodes++;
    if (!node.tests || rank + node.size <= after + 1) return Infinity;
    if (!node.left) return rank;
    const at = nextTest(node.left, after, stats, rank);
    return at < Infinity ? at : nextTest(node.right!, after, stats, rank + node.left.size);
  }
  function candidate(stats: Stats, limit = Infinity, after = -1) {
    stats.candidates++;
    // A test placed ahead of its turn still fences the gap.
    const fence = limit === Infinity ? root.size : nextTest(root, after, stats);
    function search(tree: Tree, rank: number): Picked | undefined {
      stats.nodes++;
      const at = earliest(tree);
      if (rank >= fence || at === Infinity || at > limit) return;
      if (!tree.left) return { tree, rank };
      return search(tree.left, rank) ?? search(tree.right!, rank + tree.left.size);
    }
    return search(root, 0);
  }
  return { head, candidate, mark, earliest };
}

// Waits join lanes in both directions, so that a shared upstream is walked only once.
function components(board: Board) {
  const near = new Map([...board.lanes.keys()].map(key => [key, new Set<string>()]));
  for (const [key, lane] of board.lanes) if (lane.tree) for (const source of lane.upstream.keys()) {
    near.get(key)!.add(source);
    near.get(source)!.add(key);
  }
  const groups = new Map<string, Lane[]>();
  for (const resource of near.keys()) {
    if (groups.has(resource)) continue;
    const keys = new Set([resource]);
    for (const key of keys) for (const next of near.get(key)!) keys.add(next);
    const lanes = [...keys].map(key => board.lanes.get(key)!).sort((a, b) => board.stored(a.first!, b.first!));
    for (const key of keys) groups.set(key, lanes);
  }
  return groups;
}

type State = {
  lane: Lane; order: number; pass: number; offset: number; cursor: number; prev?: Bar;
  queue: ReturnType<typeof pending>; later: Map<number, Entry[]>;
  runs: Recorded[]; recorded: Map<Tree, Recorded>;
};
type Gate = { end: number; turn: number; remaining: number; index: number };
type Read = (resource: string, query: Request, cost: Stats, bars: IndexedBar[]) => void;

function traversal(lanes: Lane[], now: number, initial: Stats, complete: Map<string, Read>): Read {
  let stats = initial, progress = 0;
  const signals = new Set<Entry>(), gates = new Map<Link, Gate>();
  const states = lanes.map((lane, order): State => ({
    lane, order, pass: 0, offset: 0, cursor: working(lane.machine, now),
    queue: pending(lane.tree!, now), later: new Map(), runs: [], recorded: new Map()
  }));
  const byResource = new Map(states.map(state => [state.lane.machine.resource, state]));
  function gate(link: Link) {
    if (!gates.has(link)) gates.set(link, { end: now, turn: -1, remaining: link.previous.length, index: 0 });
    return gates.get(link)!;
  }
  function open(state: State, row: Entry) {
    const rank = rankOf(state.lane, row, stats);
    state.queue.mark({ rank }, gate(row.wait!).end, stats);
  }
  function signal(row: Entry, end: number, turn: number) {
    const link = row.signal!;
    const g = gate(link);
    stats.dependencies++;
    signals.add(row);
    g.end = Math.max(g.end, end);
    g.turn = Math.max(g.turn, turn);
    if (--g.remaining) return;
    for (const next of link.next) {
      const state = byResource.get(next.resource);
      if (!state) continue;
      // Pulling one lane ahead must not expose its signals to an earlier turn.
      const pass = Math.ceil((g.turn - state.order) / states.length);
      if (pass <= state.pass) open(state, next);
      else {
        if (!state.later.has(pass)) state.later.set(pass, []);
        state.later.get(pass)!.push(next);
      }
    }
  }
  function take(state: State, pick: Picked, turn: number, counting?: number) {
    const { lane, cursor, prev, offset } = state;
    const { machine } = lane;
    const { tree } = pick;
    const row = tree.first;
    const time = row.wait ? gate(row.wait).end : now;
    const placed = tree.left ? undefined : place(machine, row, cursor, prev, lane.raw?.counting, time, counting);
    state.offset += tree.size;
    state.cursor = placed ? working(machine, Math.max(now, placed.end!)) : skip(machine, tree, cursor, prev, stats);
    state.prev = tree.last.item;
    const run = { ...pick, start: placed?.start ?? cursor, prev, placed, offset, through: state.cursor };
    state.runs.push(run);
    state.recorded.set(tree, run);
    if (state.offset === lane.tree!.size) complete.set(machine.resource, read);
    state.queue.mark(pick, Infinity, stats);
    if (row.signal) signal(row, placed!.end!, turn);
    progress++;
  }
  for (const state of states) {
    const mount = mounted(state.lane);
    if (mount) {
      const rank = rankOf(state.lane, mount.head, stats);
      take(state, select(state.lane.tree!, rank, stats), -1, mount.start);
    }
  }

  function pull(state: State, source: State, stop: () => boolean) {
    if (state !== source) advance(source, state.pass - Number(source.order > state.order), stop);
  }
  function resolve(state: State, link: Link) {
    const g = gate(link);
    while (g.remaining) {
      stats.dependencies++;
      const row = link.previous[g.index]!;
      if (!signals.has(row)) pull(state, byResource.get(row.resource)!, () => signals.has(row));
      if (!signals.has(row)) break;
      g.index++;
    }
  }
  function advance(state: State, limit: number, stop: () => boolean) {
    const { queue, lane } = state;
    while (state.pass <= limit && state.offset < lane.tree!.size && !stop()) {
      const head = queue.head(stats)!;
      const wait = head.tree.first.wait;
      if (wait && queue.earliest(head.tree) === Infinity) resolve(state, wait);
      const time = queue.earliest(head.tree);
      if (time === Infinity) {
        state.pass++;
        for (const row of state.later.get(state.pass) ?? []) open(state, row);
        state.later.delete(state.pass);
        continue;
      }
      const cutoff = state.cursor + READY_EPSILON;
      let filler: Picked | undefined;
      if (time > cutoff) {
        for (const key of lane.upstream.keys()) {
          const source = byResource.get(key)!;
          pull(state, source, () => source.cursor > cutoff);
        }
        filler = queue.candidate(stats, cutoff, head.rank);
      }
      take(state, filler ?? head, state.pass * states.length + state.order);
    }
  }

  function ensure(main: State, stop: () => boolean) {
    let idle = 0;
    while (main.offset < main.lane.tree!.size && !stop()) {
      const before = progress, pass = main.pass;
      const catchingUp = states.some(s => s.pass > pass);
      advance(main, pass, stop);
      if (progress !== before || catchingUp) { idle = 0; continue; }
      if (++idle < states.length) continue;
      // Drain every lane joined by waits through the same pass. Lanes of another
      // component can delay an escape but cannot change which lane wins inside it.
      for (const state of states) advance(state, pass, () => false);
      idle = 0;
      if (progress !== before) continue;
      const turn = (pass + 1) * states.length - 1;
      for (const state of states) {
        const escape = state.queue.candidate(stats);
        if (escape) {
          take(state, escape, turn);
          break;
        }
      }
      if (progress === before) {
        const first = states.find(s => s.offset < s.lane.tree!.size)!;
        take(first, first.queue.head(stats)!, turn);
      }
    }
  }
  function read(resource: string, query: Request, cost: Stats, bars: IndexedBar[]) {
    stats = cost;
    const state = byResource.get(resource)!;
    const { lane, runs, recorded } = state;
    const emit = (run: Recorded, request: Query) =>
      expand(lane.machine, lane.raw?.counting, run, run.offset, request, stats, bars);
    if ('runs' in query) {
      ensure(state, () => false);
      for (const run of runs) query.runs.push(run);
      return;
    }
    if ('ranks' in query) {
      const requested = new Map<Recorded, Set<number>>();
      for (const rank of query.ranks) {
        function find(tree: Tree, at: number): Recorded | undefined {
          stats.nodes++;
          const run = recorded.get(tree);
          if (run || !tree.left) return run;
          return at < tree.left.size ? find(tree.left, at) : find(tree.right!, at - tree.left.size);
        }
        let run = find(lane.tree!, rank);
        if (!run) {
          ensure(state, () => {
            const last = runs.at(-1);
            return !!last && last.rank <= rank && rank < last.rank + last.tree.size;
          });
          run = runs.at(-1)!;
        }
        if (!requested.has(run)) requested.set(run, new Set());
        requested.get(run)!.add(rank);
      }
      for (const [run, ranks] of requested) emit(run, { ranks });
      return;
    }
    ensure(state, () => 'offset' in query ? state.offset >= query.end : state.cursor >= query.to);
    let lo = 0, hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1, run = runs[mid]!;
      if ('offset' in query ? run.offset + run.tree.size <= query.offset : run.through < query.from) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < runs.length; i++) {
      const run = runs[i]!;
      if ('offset' in query ? run.offset >= query.end : run.start >= query.to) break;
      emit(run, query);
    }
  }
  return read;
}

type Walk = { lanes: Lane[]; now: number; complete: Map<string, Read>; read: Read };
// Holds lanes and no board, so that versions do not chain up.
const walks = new WeakMap<Lane, Walk>();
function walk(lanes: Lane[], now: number, stats: Stats) {
  const saved = walks.get(lanes[0]!);
  if (saved && saved.now === now && saved.lanes.length === lanes.length &&
      lanes.every((lane, i) => saved.lanes[i] === lane)) return saved;
  const complete = new Map<string, Read>();
  const next = { lanes, now, complete, read: traversal(lanes, now, stats, complete) };
  walks.set(lanes[0]!, next);
  return next;
}

export function reader(board: Board) {
  const opened = new Map<string, Walk>();
  let groups: Map<string, Lane[]> | undefined;
  return (resource: string, request: Request, stats: Stats) => {
    const target = board.lanes.get(resource);
    const bars: IndexedBar[] = [];
    if (!target?.tree) return bars;
    if ('from' in request ? request.from >= request.to : 'offset' in request && (request.offset < 0 ||
        request.offset >= target.tree.size || request.end <= request.offset)) return bars;
    const saved = opened.get(resource)?.complete.get(resource);
    if (saved) saved(resource, request, stats, bars);
    else if (!target.tree.waits && !mounted(target)) {
      const run = { tree: target.tree, rank: 0, start: working(target.machine, board.now) };
      if ('runs' in request) request.runs.push({ ...run, offset: 0 });
      else expand(target.machine, target.raw?.counting, run, 0, request, stats, bars);
    } else {
      const lanes = (groups ??= components(board)).get(resource)!;
      let current = opened.get(resource);
      if (!current) {
        current = walk(lanes, board.now, stats);
        for (const lane of lanes) opened.set(lane.machine.resource, current);
      }
      current.read(resource, request, stats, bars);
    }
    return bars;
  };
}
