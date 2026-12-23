import { canSyncNow, subscribeCanSync } from './networkGate';

// Each lane runs its jobs one at a time. The drawing lane keeps an inspection drawing save from waiting
// for the bulk local-data download; the two never write the same records.
type SyncLane = 'main' | 'drawing';
type SyncJob = { name: string; run: () => Promise<unknown>; hasPendingWork?: () => boolean | Promise<boolean>; lane?: SyncLane };
const jobs = new Map<string, SyncJob>();
const listeners = new Set<() => void>();
let started = false;
let explicitlyStarted = false;
let retained = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let unsubscribe: (() => void) | undefined;
let timerVersion = 0;
const lanes: Record<SyncLane, { serial: Promise<void>; running?: Promise<void>; requested: boolean }> = {
  main: { serial: Promise.resolve(), requested: false },
  drawing: { serial: Promise.resolve(), requested: false }
};
const laneNames = Object.keys(lanes) as SyncLane[];

export function runSyncOperation<T>(operation: () => Promise<T>, name: SyncLane = 'main'): Promise<T> {
  const lane = lanes[name];
  const result = lane.serial.then(operation);
  lane.serial = result.then(() => undefined, () => undefined);
  return result;
}

export function subscribeSync(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifySyncListeners() {
  listeners.forEach((listener) => listener());
}

async function scheduleNext() {
  const version = ++timerVersion;
  clearTimeout(timer);
  const pending = await Promise.all([...jobs.values()].map(async (job) => {
    try { return await job.hasPendingWork?.() ?? false; } catch { return false; }
  }));
  if (!started || version !== timerVersion) return;
  timer = setTimeout(() => requestSync('timer'), pending.some(Boolean) ? 30_000 : 30 * 60_000);
}

export function registerSyncJob(job: SyncJob) {
  jobs.set(job.name, job);
  if (started) requestSync('register');
  return () => { if (jobs.get(job.name) === job) jobs.delete(job.name); };
}

export function requestSync(reason: string) {
  if (!started) return;
  if (!canSyncNow()) { void scheduleNext(); return; }
  for (const name of laneNames) {
    // The timer set by one lane must not make the other, still busy lane repeat its pass.
    if (reason === 'timer' && lanes[name].running) continue;
    requestLane(name);
  }
}

function requestLane(name: SyncLane) {
  const lane = lanes[name];
  lane.requested = true;
  if (lane.running) return;
  clearTimeout(timer);
  ++timerVersion;
  lane.running = Promise.resolve().then(async () => {
    while (started && lane.requested && canSyncNow()) {
      lane.requested = false;
      for (const job of [...jobs.values()]) {
        if (!started || !canSyncNow()) break;
        if ((job.lane ?? 'main') !== name || jobs.get(job.name) !== job) continue;
        try {
          await runSyncOperation(() => started && canSyncNow() && jobs.get(job.name) === job ? job.run() : Promise.resolve(), name);
        } catch { /* A job owns its retry/backoff policy. */ }
        notifySyncListeners();
      }
    }
  }).finally(() => {
    lane.running = undefined;
    // A request that arrived after the loop's last check must run now, not wait for the timer.
    if (started && lane.requested && canSyncNow()) requestLane(name);
    else void scheduleNext();
  });
}

const onVisibility = () => { if (document.visibilityState === 'visible') requestSync('visible'); };
function startScheduler() {
  if (started) return;
  started = true;
  let previous = canSyncNow();
  unsubscribe = subscribeCanSync(() => {
    const next = canSyncNow();
    if (next && !previous) requestSync('network');
    previous = next;
  });
  document.addEventListener('visibilitychange', onVisibility);
  requestSync('start');
}

function stopScheduler() {
  started = false;
  laneNames.forEach((name) => { lanes[name].requested = false; });
  ++timerVersion;
  clearTimeout(timer);
  unsubscribe?.();
  unsubscribe = undefined;
  document.removeEventListener('visibilitychange', onVisibility);
}

export function start() {
  explicitlyStarted = true;
  startScheduler();
}

export function stop() {
  explicitlyStarted = false;
  if (!retained) stopScheduler();
}

export function retainSyncScheduler() {
  retained += 1;
  startScheduler();
  return () => {
    retained -= 1;
    if (!retained && !explicitlyStarted) stopScheduler();
  };
}

export function resetSyncSchedulerForTests() {
  retained = 0;
  stop();
  jobs.clear();
  listeners.clear();
}
