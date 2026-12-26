import type { GrindingPlanningBoardBar } from '@raspi-system/shared-types';

/** A bar is ready for a cursor when its ready time is no later than the cursor plus this tolerance. */
export const READY_EPSILON = 1e-10;

class MinHeap<T> {
  readonly items: T[] = [];
  constructor(private readonly before: (a: T, b: T) => boolean) {}
  get top(): T | undefined { return this.items[0]; }
  push(value: T) {
    const { items } = this;
    let child = items.length;
    items.push(value);
    while (child > 0) {
      const parent = (child - 1) >> 1;
      if (!this.before(value, items[parent]!)) break;
      items[child] = items[parent]!;
      child = parent;
    }
    items[child] = value;
  }
  pop(): T | undefined {
    const { items } = this;
    const last = items.pop();
    if (!items.length || last === undefined) return last;
    const top = items[0]!;
    let at = 0;
    for (let child = 1; child < items.length; child = 2 * at + 1) {
      if (child + 1 < items.length && this.before(items[child + 1]!, items[child]!)) child++;
      if (!this.before(items[child]!, last)) break;
      items[at] = items[child]!;
      at = child;
    }
    items[at] = last;
    return top;
  }
}

// Bars wait on one shared predecessor list; the gate counts how many of them are still unplaced.
type Gate = { remaining: number; ready: number; waiters: { lane: FillerLane; index: number }[] };
// `ready` holds lane indexes of bars that can fill a gap now; `waiting` holds bars whose gate opened but whose ready time is later.
type FillerLane = { queue: readonly GrindingPlanningBoardBar[]; ready: MinHeap<number>; waiting: MinHeap<{ at: number; index: number }>; tests: number[]; testAt: number };

/** Readiness of the forward scheduler without rescanning predecessor lists, and the earliest-ranked bar that can fill a gap. */
export function createForwardReadiness(predecessors: ReadonlyMap<string, readonly string[]>, lanes: ReadonlyMap<string, readonly GrindingPlanningBoardBar[]>,
  now: number, isPlaced: (item: GrindingPlanningBoardBar) => boolean) {
  const gateOf = new Map<string, Gate>();
  const countedIn = new Map<string, Gate>();
  const gates = new Map<readonly string[], Gate>();
  for (const [id, ids] of predecessors) {
    let gate = gates.get(ids);
    if (!gate) {
      gate = { remaining: 0, ready: now, waiters: [] };
      gates.set(ids, gate);
      for (const predecessor of ids) if (!countedIn.has(predecessor)) { countedIn.set(predecessor, gate); gate.remaining++; }
    }
    gateOf.set(id, gate);
  }
  const fillerLanes = new Map<string, FillerLane>();
  for (const [resource, queue] of lanes) {
    const lane: FillerLane = { queue, ready: new MinHeap<number>((a, b) => a < b), waiting: new MinHeap((a, b) => a.at < b.at), tests: [], testAt: 0 };
    queue.forEach((item, index) => {
      const gate = gateOf.get(item.itemId);
      if (item.kind === 'test') lane.tests.push(index);
      else if (gate) gate.waiters.push({ lane, index });
      else lane.ready.items.push(index);
    });
    fillerLanes.set(resource, lane);
  }
  const open = (gate: Gate) => { for (const { lane, index } of gate.waiters) lane.waiting.push({ at: gate.ready, index }); };
  for (const gate of gates.values()) if (gate.remaining === 0) open(gate);
  return {
    isReady: (item: GrindingPlanningBoardBar) => (gateOf.get(item.itemId)?.remaining ?? 0) === 0,
    readyAt: (item: GrindingPlanningBoardBar) => gateOf.get(item.itemId)?.ready ?? now,
    /** Call once when a bar is placed. */
    placed(item: GrindingPlanningBoardBar, end: number) {
      const gate = countedIn.get(item.itemId);
      if (!gate) return;
      gate.ready = Math.max(gate.ready, end);
      if (--gate.remaining === 0) open(gate);
    },
    /** The lowest-ranked unplaced bar after `head` that is ready by `cursor`, never past the next test bar. */
    filler(resource: string, head: number, cursor: number): GrindingPlanningBoardBar | undefined {
      const lane = fillerLanes.get(resource)!;
      while (lane.testAt < lane.tests.length && lane.tests[lane.testAt]! <= head) lane.testAt++;
      while (lane.waiting.top && lane.waiting.top.at <= cursor + READY_EPSILON) lane.ready.push(lane.waiting.pop()!.index);
      while (lane.ready.top !== undefined && isPlaced(lane.queue[lane.ready.top]!)) lane.ready.pop();
      const index = lane.ready.top;
      return index !== undefined && index < (lane.tests[lane.testAt] ?? Infinity) ? lane.queue[index] : undefined;
    }
  };
}
