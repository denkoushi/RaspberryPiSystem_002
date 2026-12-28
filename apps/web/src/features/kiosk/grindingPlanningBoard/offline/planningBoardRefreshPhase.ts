// One random phase per page load; it is never redrawn, so restarts and failures keep every slot where it was.
const pagePhase = Math.random();
let testPhaseMs: number | undefined;

export function setPlanningBoardRefreshPhaseForTest(phaseMs?: number) {
  testPhaseMs = phaseMs;
}

export function planningBoardRefreshSlot(key: string) {
  switch (key) {
    case 'board': return 0;
    case 'load': return 1 / 2;
    case 'shelf': return 1 / 4;
    default: return 3 / 4;
  }
}

export function schedulePlanningBoardRefresh(tick: () => void, intervalMs: number, slot: number, phaseMs?: number) {
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const schedule = (previous = 0) => {
    const phase = phaseMs ?? testPhaseMs ?? Math.floor(pagePhase * intervalMs);
    const offset = (phase + Math.floor(slot * intervalMs)) % intervalMs;
    const now = performance.now();
    // An early callback has already consumed its scheduled slot.
    const after = Math.max(now, previous);
    const next = offset + (Math.floor((after - offset) / intervalMs) + 1) * intervalMs;
    timer = setTimeout(() => {
      tick();
      if (!stopped) schedule(next);
    }, Math.ceil(next - now));
  };
  schedule();
  return () => { stopped = true; clearTimeout(timer); };
}
