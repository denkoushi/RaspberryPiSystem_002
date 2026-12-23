type Slot<C, T> = { context: C; token: string; promise: Promise<T> };
type Lane<C, T> = { running?: Slot<C, T>; waiting?: Slot<C, T> };

/**
 * Bounds board payload builds: per key one running and one waiting build, and `limit` running builds in total.
 *
 * A schedule import advances the generation about once a second. Without a bound every request started its own
 * build, and the abandoned builds piled up until the API ran out of heap (2026-12-23).
 *
 * A request joins a running build only for the exact same token. Otherwise it joins the build that has not started
 * yet, so the data it receives is always read after the request arrived.
 */
export function createPayloadBuildQueue<C, T>(limit: number) {
  const lanes = new Map<string, Lane<C, T>>();
  const pendingPermits: Array<() => void> = [];
  let running = 0;

  const acquire = async () => {
    if (running < limit) running += 1;
    // A finishing build hands its permit over, so `running` stays unchanged.
    else await new Promise<void>((resolve) => pendingPermits.push(resolve));
  };
  const release = () => {
    const next = pendingPermits.shift();
    if (next) next();
    else running -= 1;
  };

  return function enqueue(key: string, token: string, context: C, build: (context: C) => Promise<T>): { promise: Promise<T>; shared: boolean } {
    const lane = lanes.get(key) ?? {};
    lanes.set(key, lane);
    if (lane.running?.token === token) return { promise: lane.running.promise, shared: true };
    if (lane.waiting) {
      // The latest request has the newest generation, which also covers the earlier ones.
      lane.waiting.context = context;
      lane.waiting.token = token;
      return { promise: lane.waiting.promise, shared: true };
    }
    const slot = { context, token } as Slot<C, T>;
    const previous = lane.running?.promise;
    lane.waiting = slot;
    slot.promise = (async () => {
      await previous?.catch(() => undefined);
      await acquire();
      lane.waiting = undefined;
      lane.running = slot;
      try {
        return await build(slot.context);
      } finally {
        release();
        lane.running = undefined;
        if (!lane.waiting) lanes.delete(key);
      }
    })();
    return { promise: slot.promise, shared: false };
  };
}
