import type { Prisma } from '@prisma/client';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardLoadResponse } from '@raspi-system/shared-types';
import { readAsOf } from './read-as-of.js';
import type { readPlanningSnapshotGenerationDetails } from './state.js';
import type { LeaderboardGenerationParts } from '../leaderboard/leaderboard-shell-snapshot-generation.js';
import type { LoadSource } from './load-source.js';

// One process-local source for readAsOf's singleton client and production dashboard.
// Never publish a transaction's source or compact results until COMMIT succeeds.
type Summaries = Record<GrindingPlanningBoardCategory, GrindingPlanningBoardLoadResponse>;
type Entry = {
  key: string;
  created: number;
  source: LoadSource;
  summaries: Map<string, Summaries>;
};
let current: Entry | undefined;
let order = 0;
let published = 0;
const pending = new Map<string, Promise<Entry | undefined>>();

export function loadSourceKey(generation: Awaited<ReturnType<typeof readPlanningSnapshotGenerationDetails>>) {
  const { leaderboardGeneration, rowEditFingerprint, rowPresenceKey, pieceSetFingerprint } = generation.components;
  // Keep the first JSON number as text: the sum of hashes can exceed Number.MAX_SAFE_INTEGER.
  const progress = rowEditFingerprint.split(',', 1)[0];
  let rows: unknown = leaderboardGeneration;
  if (leaderboardGeneration.startsWith('{')) {
    const g: LeaderboardGenerationParts = JSON.parse(leaderboardGeneration);
    if (g.rowsRevision != null) rows = [g.rowsRevision, g.progressCount, g.progressUpdatedAt,
      g.externalCompletionCount, g.externalCompletionUpdatedAt, g.orderSupplementCount, g.orderSupplementUpdatedAt];
  }
  return JSON.stringify([rows, progress, rowPresenceKey, pieceSetFingerprint]);
}

export type LoadRead = {
  get(key: string, summaryKey: string, cacheOnly: boolean, build: () => Promise<LoadSource>,
    summarize: (source: LoadSource) => Promise<Summaries>): Promise<Summaries | undefined>;
};

export async function readWithLoadSource<T>(read: (client: Prisma.TransactionClient, access: LoadRead) => Promise<T>) {
  let entry: Entry | undefined;
  let finish: ((value?: Entry) => void) | undefined;
  let publishSummary: (() => void) | undefined;
  const sequence = ++order;
  try {
    const result = await readAsOf(client => read(client, {
      async get(key, summaryKey, cacheOnly, build, summarize) {
        if (current?.key === key && Date.now() - current.created < 43_200_000) {
          entry = current;
        }
        if (!entry && !cacheOnly) {
          const running = pending.get(key);
          if (running) entry = await running;
        }
        const hit = entry?.summaries.get(summaryKey);
        if (hit || cacheOnly) return hit;
        if (!entry) {
          if (!pending.has(key)) {
            pending.set(key, new Promise<Entry | undefined>(resolve => {
              finish = value => {
                pending.delete(key);
                resolve(value);
              };
            }));
          }
          entry = { key, created: Date.now(), source: await build(), summaries: new Map() };
        }
        const value = await summarize(entry.source);
        const summaries = entry.summaries;
        publishSummary = () => {
          summaries.set(summaryKey, value);
          if (summaries.size > 128) summaries.delete(summaries.keys().next().value!);
        };
        return value;
      }
    }));
    if (entry && sequence >= published) {
      published = sequence;
      current = entry;
    }
    if (entry === current) publishSummary?.();
    finish?.(entry);
    return result;
  } catch (error) {
    finish?.();
    throw error;
  }
}
