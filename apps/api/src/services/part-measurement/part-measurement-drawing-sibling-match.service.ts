import { Prisma } from '@prisma/client';

import { prisma } from '../../lib/prisma.js';
import {
  decodePartMeasurementDrawingDimensionMapPayload,
  PART_MEASUREMENT_DRAWING_DIMENSION_MAP_PAYLOAD_ENCODING,
  PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION
} from './part-measurement-drawing-dimension-map-payload.js';
import { getPartMeasurementDrawingDimensionMapService } from './part-measurement-drawing-dimension-map.service.js';
import { getPartMeasurementDrawingOcrService } from './part-measurement-drawing-ocr.service.js';
import {
  FINAL_NO_MATCH_METHOD, prefilterDrawingSiblings, SIBLING_MATCH_VERSION
} from './part-measurement-drawing-sibling-match.js';

import { drawingSiblingSelectionDeps, selectDrawingSiblings } from './part-measurement-drawing-sibling-selection.js';

export class PartMeasurementDrawingSiblingMatchService {
  constructor(
    private readonly deps = drawingSiblingSelectionDeps,
    private readonly drawingOcrService = getPartMeasurementDrawingOcrService(),
    private readonly dimensionMapService = getPartMeasurementDrawingDimensionMapService()
  ) {}

  async match(visualTemplateId: string) {
    const { drawingImageFingerprint } = await this.drawingOcrService.getCurrentStatus(visualTemplateId);
    const map = await this.dimensionMapService.getCompletedPayload(visualTemplateId, drawingImageFingerprint);
    if (!map) return null;
    const key = { visualTemplateId, drawingImageFingerprint, matchVersion: SIBLING_MATCH_VERSION };
    const where = { visualTemplateId_drawingImageFingerprint_matchVersion: key };
    const existing = await prisma.partMeasurementDrawingSiblingMatch.findUnique({ where });
    const retryLegacyNoMatch = existing?.status === 'NO_MATCH' && existing.method !== FINAL_NO_MATCH_METHOD &&
      existing.lastError === null && Array.isArray(existing.siblings) && existing.siblings.length === 0;
    if (existing && existing.status !== 'PENDING' && !retryLegacyNoMatch) return existing;
    const target = await prisma.partMeasurementVisualTemplate.findUniqueOrThrow({ where: { id: visualTemplateId } });
    // Fetch compressed maps together; never issue a per-candidate DB request.
    const visuals = await prisma.partMeasurementVisualTemplate.findMany({
      where: { id: { not: visualTemplateId }, isActive: true,
        businessTemplates: { some: { isActive: true, items: { some: { markerXRatio: { not: null }, markerYRatio: { not: null } } } } } },
      select: { id: true, name: true, drawingImageRelativePath: true, dimensionMaps: {
        where: { analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 1,
        select: { status: true, payloadCompressed: true, payloadEncoding: true }
      } }
    });
    const decoded = await Promise.all(visuals.map(async (visual) => {
      const latest = visual.dimensionMaps[0];
      if (latest?.status !== 'COMPLETED' || !latest.payloadCompressed ||
        latest.payloadEncoding !== PART_MEASUREMENT_DRAWING_DIMENSION_MAP_PAYLOAD_ENCODING) return [];
      try {
        const payload = await decodePartMeasurementDrawingDimensionMapPayload(latest.payloadCompressed);
        return Array.isArray(payload.dimensions) && payload.image ? [{ ...visual, map: payload }] : [];
      } catch { return []; }
    }));
    const row = existing ?? await prisma.partMeasurementDrawingSiblingMatch.upsert({
      where, create: { ...key, status: 'PENDING', method: 'dgx-vision', siblings: [], attempts: 0 }, update: {}
    });
    if (row.status !== 'PENDING' && !retryLegacyNoMatch) return row;
    const persist = async ({ failedAttempt, ...decision }: Awaited<ReturnType<typeof selectDrawingSiblings>>) => {
      // Older empty-pool results look like a clean negative. Mark new final negatives so backfill retries them only once.
      const method = decision.status === 'NO_MATCH' && decision.lastError === null
        ? FINAL_NO_MATCH_METHOD : decision.method;
      try {
        return await prisma.partMeasurementDrawingSiblingMatch.update({
          where: {
            id: row.id, status: row.status, attempts: row.attempts,
            ...(retryLegacyNoMatch && { method: row.method, lastError: null, siblings: { equals: [] } })
          },
          data: { ...decision, method, ...(failedAttempt && { attempts: { increment: 1 } }) }
        });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
          return prisma.partMeasurementDrawingSiblingMatch.findUnique({ where });
        }
        throw error;
      }
    };
    const pool = decoded.flat();
    let candidates: typeof pool = [];
    try {
      if (this.deps.enabled()) candidates = await prefilterDrawingSiblings(target, pool, this.deps);
    } catch (error) {
      // An unreadable target image is recorded like a failed vision attempt instead of being re-picked forever.
      return persist({
        status: row.attempts >= 2 ? 'NO_MATCH' : 'PENDING', method: 'dgx-vision', siblings: [],
        lastError: (error instanceof Error ? error.message : String(error)).slice(0, 2000),
        failedAttempt: true
      });
    }
    return persist(await selectDrawingSiblings(target, candidates, row.attempts + 1, this.deps));
  }
}
