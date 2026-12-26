import { performance } from 'node:perf_hooks';

import { logger } from '../../lib/logger.js';

export function isGrindingPlanningBoardPerformanceLogEnabled(): boolean {
  const value = process.env.GRINDING_PLANNING_BOARD_PERF_LOG?.trim().toLowerCase();
  return value === 'true' || value === '1';
}

export type GrindingPlanningBoardPerformance = {
  measure<T>(phase: string, work: () => Promise<T>): Promise<T>;
  flush(fields?: Record<string, unknown>): void;
};

/** これより長くかかった読み取りは、設定に関係なく記録する。 */
const SLOW_MS = 2000;

/** 製番ボード 1 リクエストの段階別時間を 1 行で記録する（計測時か、遅いときだけ）。 */
export function createGrindingPlanningBoardPerformance(route: string): GrindingPlanningBoardPerformance {
  const enabled = isGrindingPlanningBoardPerformanceLogEnabled();
  const startedAt = performance.now();
  const phasesMs: Record<string, number> = {};
  return {
    async measure(phase, work) {
      const phaseStartedAt = performance.now();
      try {
        return await work();
      } finally {
        phasesMs[phase] = Math.round((phasesMs[phase] ?? 0) + performance.now() - phaseStartedAt);
      }
    },
    flush(fields) {
      const totalMs = Math.round(performance.now() - startedAt);
      if (!enabled && totalMs < SLOW_MS) return;
      logger.info(
        { component: 'grindingPlanningBoardPerformance', route, totalMs, phasesMs, ...fields },
        '[grinding-planning-board-performance]'
      );
    }
  };
}
