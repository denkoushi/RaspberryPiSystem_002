type BuildRequest<C> = {
  /** Arrival order. A request reads after it arrives, so its context is fresh enough for every earlier arrival. */
  order: number;
  token: string;
  context: C;
};
type Slot<C, T> = BuildRequest<C> & { promise: Promise<T> };
type Lane<C, T> = { running?: Slot<C, T>; waiting?: Slot<C, T> };

export function createBuildLimiter(limit: number) {
  const pending: Array<() => void> = [];
  let running = 0;
  return {
    acquire: () => {
      if (running < limit) running += 1;
      // A finishing build hands its permit over, so `running` stays unchanged.
      else return new Promise<void>((resolve) => pending.push(resolve));
    },
    release: () => {
      const next = pending.shift();
      if (next) next();
      else running -= 1;
    }
  };
}

/**
 * Bounds board payload builds: per key one running and one waiting build. Queues may share one limiter.
 *
 * A schedule import advances the generation about once a second. Without a bound every request started its own
 * build, and the abandoned builds piled up until the API ran out of heap (2026-12-23).
 *
 * A request joins a running build only for the exact same token. Otherwise it joins the build that has not started
 * yet, so the data it receives is always read after the request arrived.
 */
export function createPayloadBuildQueue<C, T>({ acquire, release }: ReturnType<typeof createBuildLimiter>) {
  const lanes = new Map<string, Lane<C, T>>();

  function enqueue(key: string, request: BuildRequest<C>, build: (context: C, immediate: boolean) => Promise<T>): { promise: Promise<T>; shared: boolean; immediate?: boolean } {
    const lane = lanes.get(key) ?? {};
    lanes.set(key, lane);
    if (lane.running?.token === request.token) return { promise: lane.running.promise, shared: true };
    if (lane.waiting) {
      // The last arrival also covers the earlier ones. A retry or a slow earlier request must not replace it.
      if (request.order > lane.waiting.order) Object.assign(lane.waiting, request);
      return { promise: lane.waiting.promise, shared: true };
    }
    const slot = { ...request } as Slot<C, T>;
    const previous = lane.running?.promise;
    lane.waiting = slot;
    let immediate = true;
    slot.promise = (async () => {
      if (previous) {
        immediate = false;
        await previous.catch(() => undefined);
      }
      const permit = acquire();
      if (permit) {
        immediate = false;
        await permit;
      }
      lane.waiting = undefined;
      lane.running = slot;
      try {
        return await build(slot.context, immediate);
      } finally {
        release();
        lane.running = undefined;
        if (!lane.waiting) lanes.delete(key);
      }
    })();
    return { promise: slot.promise, shared: false, immediate };
  }
  return Object.assign(enqueue, { runningToken: (key: string) => lanes.get(key)?.running?.token, waitingToken: (key: string) => lanes.get(key)?.waiting?.token });
}

export function needsFullBoard(requested: readonly string[] | undefined, selected: number, total: number) {
  return !requested || selected * 4 > total;
}
