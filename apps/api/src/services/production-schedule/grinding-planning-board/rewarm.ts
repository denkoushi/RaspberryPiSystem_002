import { PRODUCTION_SCHEDULE_PLANTS, type GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import { logger } from '../../../lib/logger.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { hasTerminalReads, readPlanningPayload } from './read.js';
import type { ReusablePlanningPayload } from './shared.js';
import { fallbackPlanningSnapshotStore, reusablePlanningPayloads } from './state.js';

const MAX_PLANNING_REWARM_ENTRIES = 3;
const TERMINAL_READ_WAIT_MS = 5_000;
const TERMINAL_READ_POLL_MS = 50;
type PlanningRewarm = { promise: Promise<void>; timer?: ReturnType<typeof setTimeout>; running: boolean; rerun: boolean; category?: GrindingPlanningBoardCategory; finish: () => void };
const planningRewarms = new WeakMap<LeaderboardShellSnapshotStore, Map<string, PlanningRewarm>>();

const isCompletedList = (entry: ReusablePlanningPayload) => entry.request.completionFilter === 'complete';

async function waitForTerminalReads(deadline: number, pending: PlanningRewarm): Promise<void> {
  while (hasTerminalReads() && !pending.rerun && Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, TERMINAL_READ_POLL_MS));
  }
}

async function rewarmPlanningPayloads(siteKey: string, store: LeaderboardShellSnapshotStore, pending: PlanningRewarm): Promise<void> {
  const candidates = [...(reusablePlanningPayloads.get(store)?.entries() ?? [])]
    .filter(([, entry]) => entry.siteKey === siteKey && entry.expiresAtMs > Date.now())
    .sort((a, b) => b[1].lastUsedAtMs - a[1].lastUsedAtMs);
  // The startup warmup alone fills the board slots, so the last used single-seiban completed list gets its own.
  // Each plant has its own slots, so terminals on one plant do not push the other plant's boards out.
  const entries = PRODUCTION_SCHEDULE_PLANTS.flatMap((plant) => {
    const onPlant = candidates.filter(([, entry]) => entry.request.plant === plant);
    return [
      ...onPlant.filter(([, entry]) => !isCompletedList(entry)).slice(0, MAX_PLANNING_REWARM_ENTRIES),
      ...onPlant.filter(([, entry]) => isCompletedList(entry) && entry.request.requestedFseibans?.length === 1).slice(0, 1)
    ];
  });
  // The saving terminal reads its own list next.
  const saved = candidates.find(([, entry]) => entry.request.category === pending.category && !isCompletedList(entry))?.[1];
  entries.sort(([, a], [, b]) => Number(b === saved) - Number(a === saved));
  // One limit for the whole round, so steady reading cannot stall the rewarm.
  let deadline: number | undefined;
  for (const [index, [previousFingerprint, entry]] of entries.entries()) {
    if (index > 0) {
      deadline ??= Date.now() + TERMINAL_READ_WAIT_MS;
      await waitForTerminalReads(deadline, pending);
      // The next save would discard what is left of this round.
      if (pending.rerun) return;
    }
    try {
      const { requestedFseibans, ...request } = entry.request;
      const { context } = await readPlanningPayload({ siteKey, ...request, fseibans: requestedFseibans, snapshotStore: store }, createGrindingPlanningBoardPerformance('grinding-planning-board/rewarm'), entry.lastUsedAtMs);
      if (previousFingerprint !== context.cacheKey && context.reusablePayloads.get(previousFingerprint) === entry) {
        context.reusablePayloads.delete(previousFingerprint);
      }
    } catch (error) {
      logger.debug({ err: error, siteKey }, 'Grinding planning board rewarm failed');
    }
  }
}

export function scheduleGrindingPlanningBoardRewarm(params: { siteKey: string; snapshotStore?: LeaderboardShellSnapshotStore; delayMs?: number; category?: GrindingPlanningBoardCategory }): Promise<void> {
  const store = params.snapshotStore ?? fallbackPlanningSnapshotStore;
  let sites = planningRewarms.get(store);
  if (!sites) {
    sites = new Map();
    planningRewarms.set(store, sites);
  }
  const existing = sites.get(params.siteKey);
  if (existing?.running) {
    existing.rerun = true;
    existing.category = params.category ?? existing.category;
    return existing.promise;
  }
  if (existing?.timer) clearTimeout(existing.timer);
  let finish!: () => void;
  const pending: PlanningRewarm = existing ?? { promise: new Promise<void>((resolve) => { finish = resolve; }), running: false, rerun: false, finish };
  pending.category = params.category ?? pending.category;
  // A rescheduled timer uses the same completion promise, including follow-up runs.
  const run = async () => {
    pending.running = true;
    try {
      do {
        pending.rerun = false;
        await rewarmPlanningPayloads(params.siteKey, store, pending);
      } while (pending.rerun);
    } catch (error) {
      logger.debug({ err: error, siteKey: params.siteKey }, 'Grinding planning board rewarm failed');
    } finally {
      sites.delete(params.siteKey);
      pending.finish();
    }
  };
  pending.timer = setTimeout(() => { void run(); }, params.delayMs ?? 200);
  sites.set(params.siteKey, pending);
  return pending.promise;
}
