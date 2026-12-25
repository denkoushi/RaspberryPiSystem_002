import { createHash } from 'node:crypto';

import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { env } from '../../config/env.js';
import { logger } from '../../lib/logger.js';
import { PartMeasurementDrawingStorage } from '../../lib/part-measurement-drawing-storage.js';
import { prisma } from '../../lib/prisma.js';
import { getInferenceRuntime } from '../inference/inference-runtime.js';
import { InferenceUnavailableError } from '../inference/ports/multi-image-vision-completion.port.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';
import { BaselineWorkerError, DrawingBaselinePlacementWorkerClient } from './drawing-baseline-placement-worker.client.js';
import {
  BASELINE_PLACEMENT_RANKING_METHOD, BASELINE_PLACEMENT_VERSION, baselineProposalListSchema,
  baselineRunKey, createBaselinePlacementRunIfMissing
} from './part-measurement-drawing-baseline-placement-import.js';
import { PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION as analysisVersion } from './part-measurement-drawing-dimension-map-payload.js';
import { getPartMeasurementDrawingDimensionMapService } from './part-measurement-drawing-dimension-map.service.js';

const log = logger.child({ component: 'partMeasurementDrawingBaselinePlacement' });
const hour = 3_600_000;
const day = 24 * hour;
const timeInTokyo = (ms: number) => (ms + 9 * hour) % day;

// The model side failed (timeout, HTTP error, empty reply, wrong model name). It says nothing about the drawing.
class ModelCallError extends Error {}

type Target = {
  visualTemplateId: string;
  drawingImageRelativePath: string;
  drawingImageFingerprint: string;
  mapId: string;
  attemptCount: number;
};

const coordinate = z.number().finite();
const box = z.tuple([coordinate, coordinate, coordinate, coordinate]);
const count = z.number().int().nonnegative().nullable();
const resultSchema = z.object({
  proposals: baselineProposalListSchema,
  evidence: z.object({
    views: z.array(z.object({
      view: z.string(), roi: box.nullable(), closed: z.boolean(), note: z.string(),
      dangling: count, bridges: count, ink_bad: count, components: count, n_main: count, n_circles: count
    })),
    outlineBoxes: z.array(box),
    holes: z.array(z.array(z.tuple([coordinate, coordinate, z.array(coordinate)]))),
    invalidReplies: z.array(z.string()),
    brokenViews: z.array(z.string())
  })
});

// Drawings that failed before come last, so one that always fails cannot hold back the others.
// A reverted image reuses its older map, so every completed map is a candidate; computeOne keeps only the current image.
async function findTargets(now: Date): Promise<Target[]> {
  return prisma.$queryRaw<Target[]>`
    SELECT vt."id" AS "visualTemplateId", vt."drawingImageRelativePath", m."drawingImageFingerprint",
           m."id" AS "mapId", COALESCE(f."attemptCount", 0) AS "attemptCount"
    FROM "PartMeasurementVisualTemplate" vt
    JOIN "PartMeasurementDrawingDimensionMap" m
      ON m."visualTemplateId" = vt."id" AND m."analysisVersion" = ${analysisVersion} AND m."status" = 'COMPLETED'
    LEFT JOIN "PartMeasurementDrawingBaselineFailure" f
      ON f."visualTemplateId" = vt."id" AND f."drawingImageFingerprint" = m."drawingImageFingerprint"
      AND f."analysisVersion" = ${analysisVersion} AND f."placementVersion" = ${BASELINE_PLACEMENT_VERSION}
      AND f."resolvedAt" IS NULL
    WHERE vt."isActive" AND (f."visualTemplateId" IS NULL OR f."nextAttemptAt" <= ${now})
      AND NOT EXISTS (
        SELECT 1 FROM "PartMeasurementDrawingPlacementRun" r
        WHERE r."visualTemplateId" = vt."id" AND r."drawingImageFingerprint" = m."drawingImageFingerprint"
          AND r."rankingMethod" = ${BASELINE_PLACEMENT_RANKING_METHOD}
      )
    ORDER BY (f."visualTemplateId" IS NOT NULL), m."createdAt" ASC, m."id" ASC
  `;
}

export class PartMeasurementDrawingBaselinePlacementService {
  constructor(
    private readonly worker: Pick<DrawingBaselinePlacementWorkerClient, 'compute'> = new DrawingBaselinePlacementWorkerClient(),
    private readonly now = Date.now
  ) {}

  async backfill({ signal }: { signal?: AbortSignal } = {}) {
    if (!env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED) return null;
    const timeoutMs = env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_TIMEOUT_MS;
    const start = this.now();
    const deadline = start + env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_RUN_MS;
    const canStart = (now: number) => {
      const local = timeInTokyo(now);
      return !signal?.aborted && now + timeoutMs <= deadline && (local >= 5 * hour || local + timeoutMs <= 3 * hour);
    };
    const counts = { scanned: 0, created: 0, exists: 0, stale: 0, failed: 0, deferred: 0, lowMemory: 0 };
    const targets = canStart(start) ? await findTargets(new Date(start)) : [];
    for (const target of targets) {
      if (counts.scanned - counts.stale - counts.lowMemory >= env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT) break;
      if (!canStart(this.now())) break;
      counts.scanned++;
      try {
        // eslint-disable-next-line no-await-in-loop
        const outcome = await this.computeOne(target, timeoutMs, signal);
        counts[outcome]++;
      } catch (error) {
        if (signal?.aborted || (error instanceof BaselineWorkerError && error.code === 'aborted')) break;
        if (error instanceof InferenceDeferredError || error instanceof InferenceUnavailableError) {
          counts.deferred++;
          break;
        }
        // Not started and no attempt used; a smaller drawing behind it may still fit.
        if (error instanceof BaselineWorkerError && (error.code === 'memory' || error.code === 'memory-none')) {
          log.warn({ visualTemplateId: target.visualTemplateId, detail: error.message }, 'baseline computation short of memory');
          counts.lowMemory++;
          if (error.code === 'memory-none') break;
          continue;
        }
        if (error instanceof ModelCallError
          || (error instanceof BaselineWorkerError && (error.code === 'spawn' || error.code === 'memory-running'))) {
          log.warn({ visualTemplateId: target.visualTemplateId, detail: String(error.message).slice(0, 300) }, 'baseline computation unavailable');
          // eslint-disable-next-line no-await-in-loop
          await this.recordFailure(target, 'unavailable');
          counts.deferred++;
          break;
        }
        const reason = error instanceof BaselineWorkerError && error.code === 'timeout' ? 'timeout' : 'compute-failed';
        log.warn({ reason, detail: String(error).slice(0, 300) }, 'baseline computation failed');
        // eslint-disable-next-line no-await-in-loop
        await this.recordFailure(target, reason);
        counts.failed++;
      }
    }
    log.info(counts, 'baseline placement finished');
    return counts;
  }

  private async recordFailure(target: Target,
    reasonCode: 'image-too-large' | 'outline-not-closed' | 'invalid-result' | 'timeout' | 'compute-failed' | 'unavailable',
    checks?: Prisma.InputJsonObject
  ) {
    const now = this.now();
    const key = baselineRunKey(target.visualTemplateId, target.drawingImageFingerprint);
    // Only failures of the drawing itself use up its attempts.
    const attemptCount = target.attemptCount + (reasonCode === 'unavailable' ? 0 : 1);
    const retry = attemptCount < 3 && reasonCode !== 'image-too-large' && reasonCode !== 'outline-not-closed';
    const failure = {
      reasonCode, checks: checks ?? Prisma.DbNull, attemptCount, lastFailedAt: new Date(now), resolvedAt: null,
      nextAttemptAt: retry ? new Date(now + day - timeInTokyo(now)) : null
    };
    await prisma.partMeasurementDrawingBaselineFailure.upsert({
      where: { visualTemplateId_drawingImageFingerprint_analysisVersion_placementVersion: key },
      create: { ...key, ...failure }, update: failure
    });
    return 'failed' as const;
  }

  private async computeOne(target: Target, timeoutMs: number, signal?: AbortSignal) {
    const started = this.now();
    const drawing = await PartMeasurementDrawingStorage.readDrawing(target.drawingImageRelativePath);
    const fingerprint = createHash('sha256').update(drawing.buffer).digest('hex');
    if (fingerprint !== target.drawingImageFingerprint) return 'stale' as const;
    const map = await getPartMeasurementDrawingDimensionMapService().getCompletedPayload(target.visualTemplateId, fingerprint);
    if (!map) throw new Error('dimension map unreadable');
    signal?.throwIfAborted();
    if (map.image.width * map.image.height > env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_PIXELS) {
      return this.recordFailure(target, 'image-too-large');
    }
    const models = new Set<string>();
    let askCount = 0;
    const controller = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const raw = await this.worker.compute({
      image: drawing.buffer, dimensionMap: { image: map.image, dimensions: map.dimensions }, timeoutMs, signal,
      ask: async ({ system, text, images }) => {
        askCount++;
        const response = await getInferenceRuntime().createMultiImageVisionCompletionPort().completeMany({
          background: true, temperature: 0, maxTokens: 8192, systemText: system, userText: text,
          images: images.map((imageBytes) => ({ imageBytes, mimeType: 'image/jpeg' })),
          timeoutMs: 240_000, signal: requestSignal
        }).catch((error: unknown) => {
          if (error instanceof InferenceDeferredError || error instanceof InferenceUnavailableError) throw error;
          throw new ModelCallError(String(error));
        });
        models.add(response.modelName);
        return response.rawText;
      }
    }).finally(() => controller.abort());
    signal?.throwIfAborted();
    const parsed = resultSchema.safeParse(raw);
    if (!parsed.success) {
      log.warn({ issue: parsed.error.issues[0]?.path }, 'invalid baseline result');
      return this.recordFailure(target, 'invalid-result');
    }
    const { proposals, evidence } = parsed.data;
    if (!evidence.views.some(view => view.closed)) {
      const reason = evidence.brokenViews.length ? 'compute-failed'
        : evidence.invalidReplies.length ? 'invalid-result' : 'outline-not-closed';
      return this.recordFailure(target, reason, evidence);
    }
    return createBaselinePlacementRunIfMissing(target, proposals, {
      ...evidence, analysisVersion, placementVersion: BASELINE_PLACEMENT_VERSION,
      modelNames: [...models], askCount, durationMs: this.now() - started
    }, signal);
  }
}

let instance: PartMeasurementDrawingBaselinePlacementService | undefined;
export function getPartMeasurementDrawingBaselinePlacementService() {
  return instance ??= new PartMeasurementDrawingBaselinePlacementService();
}
