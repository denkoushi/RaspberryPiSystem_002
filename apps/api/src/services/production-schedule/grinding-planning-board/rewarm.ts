import { PRODUCTION_SCHEDULE_PLANTS, type GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import { logger } from '../../../lib/logger.js';
import { createGrindingPlanningBoardPerformance } from '../grinding-planning-board-performance.js';
import type { LeaderboardShellSnapshotStore } from '../leaderboard/leaderboard-shell-snapshot.store.js';
import { readPlanningPayload, terminalReadActivity } from './read.js';
import type { ReusablePlanningPayload } from './shared.js';
import { fallbackPlanningSnapshotStore, reusablePlanningPayloads } from './state.js';

const MAX_PLANNING_REWARM_ENTRIES = 3;
const TERMINAL_READ_WAIT_MS = 15_000;
const TERMINAL_READ_POLL_MS = 50;
const TERMINAL_READ_QUIET_MS = 500;
const TERMINAL_READ_AFTER_SAVE_MS = 4_000;
type PlanningRewarm = { promise: Promise<void>; timer?: ReturnType<typeof setTimeout>; running: boolean; rerun: boolean; savedAt: number; category?: GrindingPlanningBoardCategory; finish: () => void };
const planningRewarms = new WeakMap<LeaderboardShellSnapshotStore, Map<string, PlanningRewarm>>();

const isCompletedList = (entry: ReusablePlanningPayload) => entry.request.completionFilter === 'complete';

// The saving terminal reads back a while after its save, so an idle server is not enough to start another list.
function terminalReadsSettled(savedAt: number): boolean {
  const { running, lastEndedAt, endedReadStartedAt } = terminalReadActivity();
  const now = Date.now();
  return running === 0 && now - lastEndedAt >= TERMINAL_READ_QUIET_MS
    && (endedReadStartedAt > savedAt || now - savedAt >= TERMINAL_READ_AFTER_SAVE_MS);
}

async function waitForTerminalReads(deadline: number, pending: PlanningRewarm): Promise<void> {
  while (!terminalReadsSettled(pending.savedAt) && !pending.rerun && Date.now() < deadline) {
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
  for (const [previousFingerprint, entry] of entries) {
    if (entry !== saved) {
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
    existing.savedAt = Date.now();
    existing.category = params.category ?? existing.category;
    return existing.promise;
  }
  if (existing?.timer) clearTimeout(existing.timer);
  let finish!: () => void;
  const pending: PlanningRewarm = existing ?? { promise: new Promise<void>((resolve) => { finish = resolve; }), running: false, rerun: false, savedAt: 0, finish };
  pending.savedAt = Date.now();
  // An automatic save has no category and must not hide the list a terminal is about to read.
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
