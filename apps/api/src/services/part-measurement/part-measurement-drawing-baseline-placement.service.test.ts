import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';

import { InferenceUnavailableError } from '../inference/ports/multi-image-vision-completion.port.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';
import { BaselineWorkerError } from './drawing-baseline-placement-worker.client.js';
import { PartMeasurementDrawingBaselinePlacementService } from './part-measurement-drawing-baseline-placement.service.js';

const mocks = vi.hoisted(() => ({
  env: {
    INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED: true,
    INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT: 10,
    INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_TIMEOUT_MS: 1200000,
    INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_RUN_MS: 2400000,
    INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_MAX_PIXELS: 100
  },
  prisma: {
    $queryRaw: vi.fn(), $transaction: vi.fn(),
    partMeasurementDrawingPlacementRun: { findFirst: vi.fn(), create: vi.fn() },
    partMeasurementDrawingDimensionMap: { findFirst: vi.fn() },
    partMeasurementDrawingBaselineFailure: { updateMany: vi.fn(), upsert: vi.fn() },
    partMeasurementDrawingPlacementProposal: { createMany: vi.fn() }
  },
  readDrawing: vi.fn(), getCompletedPayload: vi.fn(), completeMany: vi.fn()
}));
vi.mock('../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../../lib/logger.js', () => ({ logger: { child: () => ({ warn: vi.fn(), info: vi.fn() }) } }));
vi.mock('../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('../../lib/part-measurement-drawing-storage.js', () => ({ PartMeasurementDrawingStorage: mocks }));
vi.mock('./part-measurement-drawing-ocr.service.js', () => ({}));
vi.mock('./part-measurement-drawing-dimension-map.service.js', () => ({ getPartMeasurementDrawingDimensionMapService: () => mocks }));
vi.mock('../inference/inference-runtime.js', () => ({ getInferenceRuntime: () => ({ createMultiImageVisionCompletionPort: () => mocks }) }));

const db = mocks.prisma;
const runs = db.partMeasurementDrawingPlacementRun;
const failures = db.partMeasurementDrawingBaselineFailure;
const buffer = Buffer.from('synthetic');
const drawingImageFingerprint = createHash('sha256').update(buffer).digest('hex');
const target = { visualTemplateId: 'a', drawingImageRelativePath: 'sample', drawingImageFingerprint, mapId: 'm', attemptCount: 0 };
const view = { view: 'a', roi: null, closed: true, note: '', dangling: 0, bridges: 0, ink_bad: 0, components: 1, n_main: 1, n_circles: 0 };
const evidence = { views: [{ ...view, closed: false }, view], holes: [], outlineBoxes: [], invalidReplies: ['bad reply'], brokenViews: [] as string[] };
const result = { proposals: [], evidence };
const compute = vi.fn();
const at = (time: string) => Date.parse('2026-01-01T' + time + '+09:00');
let now: number;
const service = new PartMeasurementDrawingBaselinePlacementService({ compute }, () => now);

beforeEach(() => {
  vi.resetAllMocks();
  now = at('01:00');
  mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED = true;
  mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT = 10;
  db.$queryRaw.mockResolvedValueOnce([target]).mockResolvedValue([target]);
  db.$transaction.mockImplementation(fn => fn(db));
  mocks.readDrawing.mockResolvedValue({ buffer });
  mocks.getCompletedPayload.mockResolvedValue({ image: { width: 10, height: 10 }, dimensions: [] });
  db.partMeasurementDrawingDimensionMap.findFirst.mockResolvedValue({ id: 'm', drawingImageFingerprint, status: 'COMPLETED' });
  runs.create.mockResolvedValue({ id: 'run' });
  compute.mockResolvedValue(result);
});

it('does not read when disabled', async () => {
  mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED = false;
  expect(await service.backfill()).toBeNull();
  expect(db.$queryRaw).not.toHaveBeenCalled();
});

it('considers every completed map of active drawings, excludes all baseline versions and respects durable retry dates', async () => {
  await service.backfill();
  const [parts, analysis, failureAnalysis, version, date, method] = db.$queryRaw.mock.calls[0];
  const sql = parts.join('?');
  expect(sql).toContain('m."status" = \'COMPLETED\'');
  expect(sql).toContain('vt."isActive"');
  expect(sql).toContain('f."resolvedAt" IS NULL');
  expect(sql).toContain('f."visualTemplateId" IS NULL OR f."nextAttemptAt" <= ?');
  expect(sql).toContain('r."drawingImageFingerprint" = m."drawingImageFingerprint"');
  expect(sql).toContain('r."rankingMethod" = ?');
  expect(sql).not.toMatch(/r\."(analysisVersion|placementVersion|proposalCount)"/);
  expect(sql).toContain('ORDER BY (f."visualTemplateId" IS NOT NULL), m."createdAt" ASC');
  expect(sql).not.toContain('LIMIT');
  expect([failureAnalysis, version, date, method]).toEqual([analysis, 'baseline-v2', new Date(now), 'baseline']);
});

it('relays unlabeled images and saves checks for mixed views even without proposals', async () => {
  mocks.completeMany.mockResolvedValue({ rawText: 'reply', modelName: 'test' });
  compute.mockImplementation(async ({ ask }) => {
    const question = { system: 'rules', text: 'q', images: [buffer] };
    expect(await ask(question)).toBe('reply');
    await ask(question);
    return result;
  });
  expect(await service.backfill()).toMatchObject({ created: 1 });
  expect(mocks.completeMany.mock.calls[0][0]).toEqual({
    background: true, temperature: 0, maxTokens: 8192, systemText: 'rules', userText: 'q',
    images: [{ imageBytes: buffer, mimeType: 'image/jpeg' }], timeoutMs: 240000, signal: expect.any(AbortSignal)
  });
  expect(db.$queryRaw.mock.calls[1][0].join('?')).toContain('"isActive" = TRUE FOR UPDATE');
  expect(runs.create.mock.calls[0][0].data).toMatchObject({
    proposalCount: 0, rankingMethod: 'baseline', outlineEvidence: {
      ...evidence, modelNames: ['test'], askCount: 2, durationMs: 0, placementVersion: 'baseline-v2', analysisVersion: expect.any(String)
    }
  });
  expect(failures.updateMany.mock.calls[0][0].data.resolvedAt).toBeInstanceOf(Date);
});

it.each(['inactive', 'path', 'map', 'exists'])('rechecks %s under lock', async mode => {
  if (mode === 'inactive') db.$queryRaw.mockResolvedValue([]);
  if (mode === 'path') db.$queryRaw.mockResolvedValue([{ drawingImageRelativePath: 'other' }]);
  if (mode === 'map') db.partMeasurementDrawingDimensionMap.findFirst.mockResolvedValue(null);
  if (mode === 'exists') runs.findFirst.mockResolvedValue({ id: 'old' });
  expect(await service.backfill()).toMatchObject({ [mode === 'exists' ? 'exists' : 'stale']: 1 });
  expect(runs.create).not.toHaveBeenCalled();
  expect(failures.upsert).not.toHaveBeenCalled();
});

it('passes over maps of replaced images without charging the limit or an attempt', async () => {
  mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT = 1;
  db.$queryRaw.mockReset().mockResolvedValueOnce([{ ...target, drawingImageFingerprint: 'replaced' }, target, target])
    .mockResolvedValue([target]);
  expect(await service.backfill()).toMatchObject({ scanned: 2, stale: 1, created: 1, failed: 0 });
  expect(compute).toHaveBeenCalledTimes(1);
  expect(failures.upsert).not.toHaveBeenCalled();
});

it('passes over drawings short of memory without charging the limit or an attempt', async () => {
  mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_LIMIT = 1;
  db.$queryRaw.mockReset().mockResolvedValueOnce([target, target, target]).mockResolvedValue([target]);
  compute.mockRejectedValueOnce(new BaselineWorkerError('memory'));
  expect(await service.backfill()).toMatchObject({ scanned: 2, lowMemory: 1, created: 1, failed: 0 });
  expect(compute).toHaveBeenCalledTimes(2);
  expect(failures.upsert).not.toHaveBeenCalled();
});

it('ends the run when no drawing fits in memory', async () => {
  db.$queryRaw.mockReset().mockResolvedValue([target, target]);
  compute.mockRejectedValue(new BaselineWorkerError('memory-none'));
  expect(await service.backfill()).toMatchObject({ scanned: 1, lowMemory: 1, failed: 0 });
  expect(failures.upsert).not.toHaveBeenCalled();
});

it.each(['02:40:01', '03:00', '04:59:59'])('does not start at %s JST', async time => {
  now = at(time);
  expect(await service.backfill()).toMatchObject({ scanned: 0 });
  expect(compute).not.toHaveBeenCalled();
});

it.each(['02:40', '05:00'])('allows %s JST and stops before next drawing at the run deadline', async time => {
  now = at(time);
  db.$queryRaw.mockReset().mockResolvedValueOnce([target, target]).mockResolvedValue([target]);
  compute.mockImplementation(async () => { now += 1200001; return result; });
  expect(await service.backfill()).toMatchObject({ scanned: 1, created: 1 });
});

it.each([new InferenceDeferredError(), new InferenceUnavailableError(), new BaselineWorkerError('aborted')])(
  'stops without charging an attempt on %s', async error => {
    db.$queryRaw.mockReset().mockResolvedValue([target, target]);
    compute.mockRejectedValue(error);
    expect(await service.backfill()).toMatchObject({ scanned: 1, failed: 0 });
    expect(failures.upsert).not.toHaveBeenCalled();
  }
);

it.each(['model', 'spawn', 'memory-running'] as const)('waits for the next night without using up an attempt when the %s side fails', async side => {
  db.$queryRaw.mockReset().mockResolvedValue([{ ...target, attemptCount: 2 }, target]);
  if (side === 'model') {
    mocks.completeMany.mockRejectedValue(new DOMException('timed out', 'AbortError'));
    compute.mockImplementation(async ({ ask }) => { await ask({ system: 's', text: 't', images: [] }); return result; });
  } else compute.mockRejectedValue(new BaselineWorkerError(side));
  expect(await service.backfill()).toMatchObject({ scanned: 1, failed: 0, deferred: 1 });
  expect(failures.upsert.mock.calls[0][0].update).toMatchObject({
    reasonCode: 'unavailable', attemptCount: 2, nextAttemptAt: new Date(at('24:00'))
  });
});

it('ignores cancellation during computation', async () => {
  const controller = new AbortController();
  compute.mockImplementation(async () => { controller.abort(); return result; });
  await service.backfill({ signal: controller.signal });
  expect(failures.upsert).not.toHaveBeenCalled();
  expect(runs.create).not.toHaveBeenCalled();
});

it.each(['timeout', 'exit', 'worker'] as const)('retries %s the next night and stops after three attempts', async code => {
  db.$queryRaw.mockReset().mockResolvedValue([target, { ...target, attemptCount: 2 }]);
  compute.mockRejectedValue(new BaselineWorkerError(code, 'private detail'));
  expect(await service.backfill()).toMatchObject({ failed: 2 });
  expect(failures.upsert.mock.calls[0][0].create).toMatchObject({
    reasonCode: code === 'timeout' ? 'timeout' : 'compute-failed', attemptCount: 1, nextAttemptAt: new Date(at('24:00'))
  });
  expect(failures.upsert.mock.calls[1][0].update).toMatchObject({ attemptCount: 3, nextAttemptAt: null });
});

it.each(['image-too-large', 'outline-not-closed', 'invalid-result', 'compute-failed'])('records %s without a run', async reasonCode => {
  if (reasonCode === 'image-too-large') mocks.getCompletedPayload.mockResolvedValue({ image: { width: 11, height: 10 } });
  if (reasonCode === 'outline-not-closed') compute.mockResolvedValue({ proposals: [], evidence: { ...evidence, views: [evidence.views[0]], invalidReplies: [] } });
  if (reasonCode === 'invalid-result') compute.mockResolvedValue({ proposals: [{}], evidence: { views: 'bad' } });
  if (reasonCode === 'compute-failed') mocks.getCompletedPayload.mockResolvedValue(null);
  expect(await service.backfill()).toMatchObject({ failed: 1 });
  if (reasonCode === 'image-too-large' || reasonCode === 'compute-failed') expect(compute).not.toHaveBeenCalled();
  expect(failures.upsert.mock.calls[0][0].create).toMatchObject({
    reasonCode, nextAttemptAt: ['image-too-large', 'outline-not-closed'].includes(reasonCode) ? null : expect.any(Date)
  });
  expect(runs.create).not.toHaveBeenCalled();
});

it.each([
  ['the model replied invalidly', 'invalid-result', []],
  ['a calculation broke', 'compute-failed', ['v1_front']]
])('retries an unclosed outline when %s', async (_, reasonCode, brokenViews) => {
  compute.mockResolvedValue({ proposals: [], evidence: { ...evidence, views: [evidence.views[0]], brokenViews } });
  expect(await service.backfill()).toMatchObject({ failed: 1 });
  expect(failures.upsert.mock.calls[0][0].create).toMatchObject({ reasonCode, nextAttemptAt: expect.any(Date) });
});
