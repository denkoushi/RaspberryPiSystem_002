vi.mock('../../config/env/load-dotenv.js', () => ({}));
import { describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env.js';
import { leaderboardShellSnapshotStore } from '../../services/production-schedule/leaderboard/kiosk-leaderboard-snapshot-store.js';
import { createGrindingPlanningBoardStartupWarmup } from '../../services/production-schedule/grinding-planning-board/startup-warmup.js';

const knowledge = vi.hoisted(() => ({
  documents: { initialize: vi.fn() }, ensureReferenceData: vi.fn(),
  worker: { start: vi.fn(), stop: vi.fn() }, procedureWorker: { start: vi.fn(), stop: vi.fn() }, procedureBoardWorker: { start: vi.fn(), stop: vi.fn() },
}));
vi.mock('../../services/knowledge/knowledge-runtime.js', () => ({ getKnowledgeRuntime: () => knowledge }));
vi.mock('../../services/production-schedule/grinding-planning-board/startup-warmup.js', () => ({
  createGrindingPlanningBoardStartupWarmup: vi.fn(() => ({ start: vi.fn(), stop: vi.fn() }))
}));
const weeklySummary = vi.hoisted(() => ({ start: vi.fn(async () => {}), stop: vi.fn(async () => {}) }));
vi.mock('../../services/reports/weekly-summary/weekly-summary.scheduler.js', () => ({ weeklySummaryScheduler: weeklySummary }));
import {
  SchedulerStartupCleanupError,
  SchedulerStepStateAmbiguousError,
} from '../scheduler-errors.js';
import {
  buildPostListenSchedulerDefinitions,
  startSchedulerStepGroup,
  stopSchedulerStepGroup,
  type SchedulerStepDefinition,
} from '../start-post-listen-schedulers.js';

function trackedSteps(
  names: string[],
  options?: {
    failStartAt?: string;
    failStopNames?: string[];
  }
): {
  definitions: SchedulerStepDefinition[];
  stopOrder: string[];
  startOrder: string[];
} {
  const stopOrder: string[] = [];
  const startOrder: string[] = [];
  const failStop = new Set(options?.failStopNames ?? []);

  const definitions = names.map((name) => ({
    name,
    start: async () => {
      if (options?.failStartAt === name) {
        throw new Error(`${name} failed to start`);
      }
      startOrder.push(name);
    },
    stop: async () => {
      stopOrder.push(name);
      if (failStop.has(name)) {
        throw new Error(`${name} failed to stop`);
      }
    },
  }));

  return { definitions, stopOrder, startOrder };
}

describe('start-post-listen-schedulers fail-closed group', () => {
  it('starts/stops all knowledge workers and cleans them up on startup and later group failure', async () => {
    vi.stubEnv('HERMES_KNOWLEDGE_ENABLED', 'true');
    try {
      const definition = () => buildPostListenSchedulerDefinitions({} as FastifyInstance).find(step => step.name === 'hermes-knowledge')!;
      const workers = [knowledge.worker, knowledge.procedureWorker, knowledge.procedureBoardWorker];
      vi.clearAllMocks();
      await definition().start(); await definition().stop();
      for (const worker of workers) { expect(worker.start).toHaveBeenCalledOnce(); expect(worker.stop).toHaveBeenCalledOnce(); }
      vi.clearAllMocks();
      await expect(startSchedulerStepGroup([definition(), { name: 'later', start: () => { throw new Error('later failed'); }, stop: vi.fn() }])).rejects.toThrow('later failed');
      for (const worker of workers) expect(worker.stop).toHaveBeenCalledOnce();
      vi.clearAllMocks(); knowledge.procedureBoardWorker.start.mockImplementationOnce(() => { throw new Error('board start failed'); });
      await expect(definition().start()).rejects.toThrow('board start failed');
      for (const worker of workers) expect(worker.stop).toHaveBeenCalledOnce();
      vi.clearAllMocks(); knowledge.ensureReferenceData.mockRejectedValueOnce(new Error('reference failed'));
      knowledge.worker.stop.mockRejectedValueOnce(new Error('stop failed'));
      await expect(definition().start()).rejects.toBeInstanceOf(SchedulerStepStateAmbiguousError);
      for (const worker of workers) expect(worker.stop).toHaveBeenCalledOnce();
    } finally { vi.unstubAllEnvs(); }
  });

  it('wires warmup to the kiosk route snapshot store and registers its shutdown', async () => {
    const definition = buildPostListenSchedulerDefinitions({} as FastifyInstance)
      .find((step) => step.name === 'grinding-planning-board-startup-warmup')!;
    expect(createGrindingPlanningBoardStartupWarmup).toHaveBeenCalledWith({
      enabled: env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_ENABLED,
      delayMs: env.GRINDING_PLANNING_BOARD_STARTUP_WARMUP_DELAY_MS,
      snapshotStore: leaderboardShellSnapshotStore
    });
    const warmup = vi.mocked(createGrindingPlanningBoardStartupWarmup).mock.results.at(-1)!.value;
    await definition.start();
    await definition.stop();
    expect(warmup.start).toHaveBeenCalledOnce();
    expect(warmup.stop).toHaveBeenCalledOnce();
  });

  it('includes backup and csv-import in the registered scheduler group', () => {
    const names = buildPostListenSchedulerDefinitions({} as FastifyInstance).map(step => step.name);
    for (const name of ['sessaku-auto-unit-split', 'backup', 'client-network-log-retention', 'watch-camera-retention', 'csv-import', 'security-review-queue', 'advisory-check']) {
      expect(names).toContain(name);
    }
  });

  it('stops started steps in reverse order', async () => {
    const { definitions, stopOrder, startOrder } = trackedSteps(['a', 'b', 'c', 'backup', 'csv-import']);
    const steps = await startSchedulerStepGroup(definitions);
    expect(startOrder).toEqual(['a', 'b', 'c', 'backup', 'csv-import']);

    await stopSchedulerStepGroup(steps);
    expect(stopOrder).toEqual(['csv-import', 'backup', 'c', 'b', 'a']);
  });

  it('collects multiple stop failures into AggregateError while still stopping every step', async () => {
    const { definitions, stopOrder } = trackedSteps(['a', 'b', 'c'], {
      failStopNames: ['a', 'c'],
    });
    const steps = await startSchedulerStepGroup(definitions);

    await expect(stopSchedulerStepGroup(steps)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(AggregateError);
      const aggregate = error as AggregateError;
      expect(aggregate.errors).toHaveLength(2);
      expect(stopOrder).toEqual(['c', 'b', 'a']);
      return true;
    });
  });

  it('throws SchedulerStartupCleanupError when startup rollback cannot prove stop', async () => {
    const { definitions, stopOrder } = trackedSteps(['a', 'b', 'c'], {
      failStartAt: 'c',
      failStopNames: ['a'],
    });

    await expect(startSchedulerStepGroup(definitions)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(SchedulerStartupCleanupError);
      const cleanup = error as SchedulerStartupCleanupError;
      expect(cleanup.causeErrors.length).toBeGreaterThanOrEqual(2);
      expect(stopOrder).toEqual(['b', 'a']);
      return true;
    });
  });

  it('rethrows the original start error when rollback stops cleanly', async () => {
    const { definitions, stopOrder } = trackedSteps(['a', 'b', 'c'], {
      failStartAt: 'c',
    });

    await expect(startSchedulerStepGroup(definitions)).rejects.toThrow('c failed to start');
    expect(stopOrder).toEqual(['b', 'a']);
  });

  it('promotes a step-owned ambiguous startup failure even when prior steps stop cleanly', async () => {
    const { definitions, stopOrder } = trackedSteps(['a', 'b']);
    definitions.push({
      name: 'signage-render',
      start: async () => {
        throw new SchedulerStepStateAmbiguousError('signage-render', [
          new Error('worker readiness failed'),
          new Error('worker stop timed out'),
        ]);
      },
      stop: () => undefined,
    });

    await expect(startSchedulerStepGroup(definitions)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(SchedulerStartupCleanupError);
      const cleanup = error as SchedulerStartupCleanupError;
      expect(cleanup.causeErrors.map((entry) => entry.message)).toEqual([
        'worker readiness failed',
        'worker stop timed out',
      ]);
      expect(stopOrder).toEqual(['b', 'a']);
      return true;
    });
  });
});

const CONDITIONAL_SCHEDULER_NAMES = ['procedure-meeting-transcription', 'hermes-knowledge', 'signage-render', 'part-measurement-drawing-dimension-map'];

const EXPECTED_SCHEDULER_NAMES = [
  'procedure-meeting-transcription',
  'hermes-knowledge',
  'signage-render',
  'part-measurement-drawing-dimension-map',
  'grinding-planning-board-startup-warmup',
  'planning-board-ledger-retention',
  'grinding-planning-board-mount-auto-completion',
  'sessaku-auto-unit-split',
  'procedure-term-learning',
  'advisory-check',
  'security-review-queue',
  'security-review-nightly',
  'procedure-document-feedback',
  'procedure-document-feedback-learning',
  'business-hermes-nightly',
  'fkojunst-mail-superseded-prune',
  'file-storage-integrity-backfill',
  'backup',
  'csv-import',
  'kiosk-document-gmail',
  'procedure-video',
  'weekly-summary',
  'kiosk-document-ocr',
  'work-instruction-gmail',
  'gmail-trash-cleanup',
  'due-management-tuning',
  'alerts-dispatcher',
  'loan-photo-retention',
  'watch-camera-retention',
  'production-schedule-part-name-lookup',
  'client-network-log-retention',
  'client-heartbeat-monitor',
  'system-notice-evaluator',
  'csv-feed-freshness-evaluator',
  'alerts-ingestor',
  'photo-tool-label',
  'procedure-material-image-description',
  'part-measurement-drawing-ocr',
];

function definedSchedulerNames(options: { conditionalEnabled: boolean }): string[] {
  const originalSignageRenderEnabled = env.SIGNAGE_RENDER_ENABLED;
  const originalMeetingEnabled = env.PROCEDURE_MEETING_TRANSCRIBE_ENABLED;
  const flag = options.conditionalEnabled ? 'true' : 'false';
  vi.stubEnv('HERMES_KNOWLEDGE_ENABLED', flag);
  vi.stubEnv('PART_MEASUREMENT_DRAWING_DIMENSION_MAP_ENABLED', flag);
  env.SIGNAGE_RENDER_ENABLED = options.conditionalEnabled;
  env.PROCEDURE_MEETING_TRANSCRIBE_ENABLED = options.conditionalEnabled;
  try {
    return buildPostListenSchedulerDefinitions({} as FastifyInstance).map(step => step.name);
  } finally {
    env.SIGNAGE_RENDER_ENABLED = originalSignageRenderEnabled;
    env.PROCEDURE_MEETING_TRANSCRIBE_ENABLED = originalMeetingEnabled;
    vi.unstubAllEnvs();
  }
}

describe('start-post-listen-schedulers naming contract', () => {
  it('starts and stops the weekly summary worker through the registered scheduler step', async () => {
    const step = buildPostListenSchedulerDefinitions({} as FastifyInstance).find(({ name }) => name === 'weekly-summary')!;
    await step.start();
    await step.stop();
    expect(weeklySummary.start).toHaveBeenCalledOnce();
    expect(weeklySummary.stop).toHaveBeenCalledOnce();
  });

  it('keeps a stable ordered membership for Blue/Green stop guarantees', () => {
    expect(definedSchedulerNames({ conditionalEnabled: true })).toEqual(EXPECTED_SCHEDULER_NAMES);
  });

  it('omits only the environment-gated schedulers when their flags are off', () => {
    expect(definedSchedulerNames({ conditionalEnabled: false })).toEqual(
      EXPECTED_SCHEDULER_NAMES.filter(name => !CONDITIONAL_SCHEDULER_NAMES.includes(name))
    );
  });

  it('registers each scheduler name once', () => {
    const names = definedSchedulerNames({ conditionalEnabled: true });
    expect(new Set(names).size).toBe(names.length);
  });
});
