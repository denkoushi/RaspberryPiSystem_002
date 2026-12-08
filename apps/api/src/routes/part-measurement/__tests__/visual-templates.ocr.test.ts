import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';
import { PartMeasurementDrawingDimensionMapService } from '../../../services/part-measurement/part-measurement-drawing-dimension-map.service.js';
import { registerVisualTemplateRoutes } from '../visual-templates.js';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const url = `/part-measurement/visual-templates/${id}/ocr`;
const drawingOcrService = { getCurrentStatus: vi.fn(), getCandidates: vi.fn() };
const measurementLabelSettingsService = { listSettings: vi.fn() };
const cache = { status: 'COMPLETED', drawingImageFingerprint: 'fingerprint' };

describe('visual template OCR candidates', () => {
  let app: ReturnType<typeof Fastify>;
  let drawingDimensionMapService: PartMeasurementDrawingDimensionMapService;

  beforeEach(async () => {
    vi.resetAllMocks();
    app = Fastify();
    drawingDimensionMapService = new PartMeasurementDrawingDimensionMapService();
    drawingOcrService.getCurrentStatus.mockResolvedValue(cache);
    drawingOcrService.getCandidates.mockResolvedValue({ status: 'COMPLETED', candidates: [], cache });
    registerVisualTemplateRoutes(app, {
      allowView: async () => undefined, drawingOcrService, drawingDimensionMapService, measurementLabelSettingsService
    } as never);
    await app.ready();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it('ranks geometric dimensions first for a label configured as geometric', async () => {
    const dimensions = [
      { kind: 'len', text: '30', nominal: 30, xRatio: 0.5, yRatio: 0.5 },
      { kind: 'gdt', text: '0.02 A', nominal: 0.02, xRatio: 0.6, yRatio: 0.6 }
    ].map((dimension) => ({ upperTolerance: null, lowerTolerance: null, ...dimension }));
    vi.spyOn(drawingDimensionMapService, 'getCompletedPayload')
      .mockResolvedValue({ image: { width: 1600, height: 1000 }, dimensions } as never);
    measurementLabelSettingsService.listSettings.mockResolvedValue([{ label: '同軸確認', toleranceKind: 'geometric' }]);

    const response = await app.inject({
      method: 'POST', url: `${url}/candidates`,
      payload: { xRatio: 0.5, yRatio: 0.5, measurementLabel: '同軸確認', limit: 1 }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      source: 'dimensionMap', candidates: [{ valueText: '0.02', dimensionKind: 'gdt', suggestedLowerTolerance: '-0.02' }]
    });
    expect(drawingOcrService.getCandidates).not.toHaveBeenCalled();
  });

  it('uses OCR when a completed map contains zero dimensions', async () => {
    vi.spyOn(drawingDimensionMapService, 'getCompletedPayload')
      .mockResolvedValue({ image: { width: 1600, height: 1000 }, dimensions: [] } as never);
    vi.spyOn(prisma.partMeasurementDrawingDimensionMap, 'findFirst')
      .mockResolvedValue({ dimensionCount: 0, finishedAt: new Date() } as never);

    const status = await app.inject({ method: 'GET', url });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ dimensionMap: { status: 'none', dimensionCount: 0 } });
    const response = await app.inject({
      method: 'POST', url: `${url}/candidates`, payload: { xRatio: 0.5, yRatio: 0.5 }
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ source: 'ocr' });
    expect(drawingOcrService.getCandidates).toHaveBeenCalledOnce();
  });

  it('passes the callout tip to OCR when there is no map', async () => {
    vi.spyOn(drawingDimensionMapService, 'getCompletedPayload').mockResolvedValue(null);
    const payload = { xRatio: 0.5, yRatio: 0.5, calloutTipXRatio: 0.2, calloutTipYRatio: 0.3 };

    const response = await app.inject({ method: 'POST', url: `${url}/candidates`, payload });

    expect(response.statusCode).toBe(200);
    expect(drawingOcrService.getCandidates).toHaveBeenCalledWith(id, expect.objectContaining(payload));
  });
});
