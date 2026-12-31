import { READY_EPSILON, forwardCountingStart } from '../planningBoardForwardFillers';

import { rankOf } from './lane';
import { select } from './tree';
import { expand, place, skip, working } from './window';

import type { Compare, Lane } from './lane';
import type { Entry, Link, Machine, Stats, Tree } from './tree';
import type { IndexedBar, Query, Run } from './window';
import type { GanttBar } from '../planningBoardGanttLayout';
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

// A leaf is numbered by its rank and a branch by the boundary between its halves, so a tree of n rows uses 2n slots.
const slot = (tree: Tree, rank: number) => tree.left ? 2 * (rank + tree.left.size) - 1 : 2 * rank;
const TIMED = 1, DONE = 2, SPLIT = 4;

// Opening a gate or removing a run changes the minimum ready time only along its path to the root.
function pending(root: Tree, now: number) {
  const times = new Float64Array(2 * root.size), flags = new Uint8Array(2 * root.size);
  const path: Tree[] = [], ranks: number[] = [];
  function earliest(tree: Tree, rank: number) {
    const i = slot(tree, rank);
    return flags[i]! & TIMED ? times[i]! : tree.free ? now : Infinity;
  }
  const isDone = (tree: Tree, rank: number) => flags[slot(tree, rank)]! & DONE;
  function open(at: number, time: number, stats: Stats) {
    if (flags[2 * at]! & DONE) return;
    for (let node = root, rank = 0; ;) {
      stats.nodes++;
      const i = slot(node, rank);
      times[i] = Math.min(earliest(node, rank), time);
      flags[i]! |= TIMED;
      if (!node.left) return;
      if (at < rank + node.left.size) node = node.left;
      else { rank += node.left.size; node = node.right!; }
    }
  }
  function remove(pick: Picked, stats: Stats) {
    let node = root, rank = 0, depth = 0;
    while (node !== pick.tree) {
      stats.nodes++;
      path[depth] = node;
      ranks[depth++] = rank;
      if (pick.rank < rank + node.left!.size) node = node.left!;
      else { rank += node.left!.size; node = node.right!; }
    }
    const i = slot(node, rank);
    flags[i] = TIMED | DONE;
    times[i] = Infinity;
    while (depth--) {
      const parent = path[depth]!, from = ranks[depth]!, left = parent.left!, right = parent.right!;
      const middle = from + left.size, j = 2 * middle - 1, before = flags[j]!;
      const time = Math.min(earliest(left, from), earliest(right, middle));
      const done = isDone(left, from) && isDone(right, middle);
      // Nothing above changes either.
      if (!done && before & SPLIT && times[j] === time) return;
      times[j] = time;
      flags[j] = done ? TIMED | SPLIT | DONE : TIMED | SPLIT;
    }
  }
  function head(stats: Stats): Picked | undefined {
    if (isDone(root, 0)) return;
    for (let tree = root, rank = 0; ;) {
      stats.nodes++;
      if (!tree.left || (!tree.event && !(flags[slot(tree, rank)]! & SPLIT))) return { tree, rank };
      if (isDone(tree.left, rank)) { rank += tree.left.size; tree = tree.right!; }
      else tree = tree.left;
    }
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
      const at = earliest(tree, rank);
      if (rank >= fence || at === Infinity || at > limit) return;
      if (!tree.left) return { tree, rank };
      return search(tree.left, rank) ?? search(tree.right!, rank + tree.left.size);
    }
    return search(root, 0);
  }
  return { head, candidate, open, remove, earliest };
}

// Kept with the tree, so only an edited lane is looked through again.
const ranksByTree = new WeakMap<Tree, Map<Entry, number>>();
function waitingRanks(root: Tree, stats: Stats) {
  const found = new Map<Entry, number>();
  ranksByTree.set(root, found);
  function visit(tree: Tree, rank: number) {
    if (!tree.waits) return;
    stats.nodes++;
    if (!tree.left) { found.set(tree.first, rank); return; }
    visit(tree.left, rank);
    visit(tree.right!, rank + tree.left.size);
  }
  visit(root, 0);
  return found;
}
// A window needs few ranks and searches for them. A walk to the tail soon costs more than listing the lane once.
function waitingRank(state: State, row: Entry, stats: Stats) {
  const tree = state.lane.tree!;
  let ranks = ranksByTree.get(tree);
  if (!ranks) {
    const before = stats.nodes;
    if (state.searched < tree.size) {
      const rank = rankOf(state.lane, row, stats);
      state.searched += 1 + stats.nodes - before;
      return rank;
    }
    ranks = waitingRanks(tree, stats);
  }
  return ranks.get(row)!;
}

type Placing = { machine: Machine; cursor: number; prev?: Bar; head: boolean; ready: number; counting?: number; bar: GanttBar };
// The last bar of each row. Most rows start as before when another row moves.
const placings = new WeakMap<Entry, Placing>();
function placeOnce(machine: Machine, row: Entry, cursor: number, prev: Bar | undefined, head: Entry | undefined, ready: number, counting?: number) {
  const last = placings.get(row);
  if (last && last.cursor === cursor && last.prev === prev && last.ready === ready && last.machine === machine &&
      last.head === (row === head) && last.counting === counting) return last.bar;
  const bar = place(machine, row, cursor, prev, head, ready, counting);
  placings.set(row, { machine, cursor, prev, head: row === head, ready, counting, bar });
  return bar;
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
  queue: ReturnType<typeof pending>; searched: number; later: Map<number, Entry[]>;
  runs: Recorded[]; recorded: (Recorded | undefined)[];
};
type Gate = { end: number; turn: number; remaining: number; index: number };
type Read = (resource: string, query: Request, cost: Stats, bars: IndexedBar[]) => void;

function traversal(lanes: Lane[], now: number, initial: Stats, complete: Map<string, Read>): Read {
  let stats = initial, progress = 0;
  const signals = new Set<Entry>(), gates = new Map<Link, Gate>();
  const states = lanes.map((lane, order): State => ({
    lane, order, pass: 0, offset: 0, cursor: working(lane.machine, now),
    queue: pending(lane.tree!, now), searched: 0, later: new Map(), runs: [], recorded: new Array(2 * lane.tree!.size)
  }));
  const byResource = new Map(states.map(state => [state.lane.machine.resource, state]));
  function gate(link: Link) {
    if (!gates.has(link)) gates.set(link, { end: now, turn: -1, remaining: link.previous.length, index: 0 });
    return gates.get(link)!;
  }
  function open(state: State, row: Entry) {
    state.queue.open(waitingRank(state, row, stats), gate(row.wait!).end, stats);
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
    const placed = tree.left ? undefined : placeOnce(machine, row, cursor, prev, lane.raw?.counting, time, counting);
    state.offset += tree.size;
    state.cursor = placed ? working(machine, Math.max(now, placed.end!)) : skip(machine, tree, cursor, prev, stats);
    state.prev = tree.last.item;
    const run = { ...pick, start: placed?.start ?? cursor, prev, placed, offset, through: state.cursor };
    state.runs.push(run);
    state.recorded[slot(tree, pick.rank)] = run;
    if (state.offset === lane.tree!.size) complete.set(machine.resource, read);
    state.queue.remove(pick, stats);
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
      if (wait && queue.earliest(head.tree, head.rank) === Infinity) resolve(state, wait);
      const time = queue.earliest(head.tree, head.rank);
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
        function find(tree: Tree, from: number): Recorded | undefined {
          stats.nodes++;
          const run = recorded[slot(tree, from)];
          if (run || !tree.left) return run;
          const middle = from + tree.left.size;
          return rank < middle ? find(tree.left, from) : find(tree.right!, middle);
        }
        let run = find(lane.tree!, 0);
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
  function walked(resource: string, stats: Stats) {
    let current = opened.get(resource);
    if (!current) {
      const lanes = (groups ??= components(board)).get(resource)!;
      current = walk(lanes, board.now, stats);
      for (const lane of lanes) opened.set(lane.machine.resource, current);
    }
    return current;
  }
  // The same object in two versions means the same bars, as long as the clock stands still.
  function source(resource: string, stats: Stats): object | undefined {
    const lane = board.lanes.get(resource);
    return lane?.tree?.waits ? walked(resource, stats) : lane;
  }
  function read(resource: string, request: Request, stats: Stats) {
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
    } else walked(resource, stats).read(resource, request, stats, bars);
    return bars;
  }
  return Object.assign(read, { source });
}
