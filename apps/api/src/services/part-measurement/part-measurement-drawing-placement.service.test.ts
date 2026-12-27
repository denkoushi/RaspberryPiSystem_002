import { Prisma } from '@prisma/client';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  env: { INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED: false, INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED: false, INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED: false },
  warn: vi.fn(),
  vision: { completeMany: vi.fn() },
  readDrawing: vi.fn(),
  prisma: {
    partMeasurementDrawingSiblingMatch: { findUnique: vi.fn() },
    partMeasurementDrawingPlacementRun: { findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    partMeasurementDrawingPlacementProposal: { update: vi.fn(), updateMany: vi.fn() },
    partMeasurementVisualTemplate: { findUnique: vi.fn(), findMany: vi.fn() },
    partMeasurementTemplate: { findMany: vi.fn() },
    partMeasurementTemplateItem: { findMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn()
  },
  ocr: { getCurrentStatus: vi.fn(), getCurrentFingerprint: vi.fn() },
  maps: { getCompletedPayload: vi.fn() }
}));
vi.mock('../../lib/logger.js', () => ({ logger: { child: () => ({ warn: mocks.warn }) } }));
vi.mock('../../config/env.js', () => ({ env: mocks.env }));
vi.mock('../inference/inference-runtime.js', () => ({ getInferenceRuntime: () => ({ createMultiImageVisionCompletionPort: () => mocks.vision }) }));
vi.mock('../../lib/part-measurement-drawing-storage.js', () => ({ PartMeasurementDrawingStorage: { readDrawing: mocks.readDrawing } }));
vi.mock('../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('./part-measurement-drawing-ocr.service.js', () => ({ getPartMeasurementDrawingOcrService: () => mocks.ocr }));
vi.mock('./part-measurement-drawing-dimension-map.service.js', () => ({ getPartMeasurementDrawingDimensionMapService: () => mocks.maps }));

vi.mock('./part-measurement-drawing-sibling-match.service.js', () => ({ PartMeasurementDrawingSiblingMatchService: class {} }));

import { InferenceUnavailableError } from '../inference/ports/multi-image-vision-completion.port.js';
import { InferenceDeferredError } from '../inference/ports/text-completion.port.js';
import { PartMeasurementDrawingPlacementService, currentPlacementVersion, placementVersionFor } from './part-measurement-drawing-placement.service.js';
import { PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION } from './part-measurement-drawing-dimension-map-payload.js';
import type { PlacementCandidate, PlacementSourceItem } from './part-measurement-drawing-placement-transfer.js';

const db = mocks.prisma;
const decimal = (n: number | string) => new Prisma.Decimal(n);
const target = { id: 'target', name: 'スタンド', drawingImageRelativePath: 'target.png' };
const source = { id: 'source', name: '足', drawingImageRelativePath: 'source.png' };
const payload = {
  image: { width: 2000, height: 1000 },
  dimensions: [{ text: '10', nominal: 10, kind: 'len', upperTolerance: null, lowerTolerance: null, depth: null, xRatio: 0.5, yRatio: 0.5 }]
};
const sourceItem = () => ({
  id: 'source-item', sortOrder: 1, measurementPoint: '穴A', decimalPlaces: 3, measurementLabel: '長さ', nominalValue: decimal(10),
  lowerLimit: decimal('9.123456'), upperLimit: decimal('10.987654'), depthMode: 'MEASURED', valueKind: 'NUMERIC',
  markerXRatio: decimal(0.5), markerYRatio: decimal(0.5), calloutTipXRatio: null, calloutTipYRatio: null
});
const proposal = () => ({
  ...sourceItem(), id: 'proposal', status: 'PROPOSED', dimension: { text: '10', xRatio: 0.48, yRatio: 0.52 }
});
const run = (overrides = {}) => ({
  id: 'run', sourceTemplateId: 'template', sourceVisualTemplate: { name: source.name },
  proposals: [proposal()], ...overrides
});
const service = new PartMeasurementDrawingPlacementService();

beforeEach(async () => {
  vi.resetAllMocks();
  mocks.env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED = false;
  mocks.env.INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED = false;
  mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = false;
  mocks.readDrawing.mockResolvedValue({ buffer: await sharp({ create: {
    width: 100, height: 100, channels: 3, background: 'white'
  } }).png().toBuffer() });
  mocks.vision.completeMany.mockResolvedValue({ rawText: '{"items":[{"n":1,"role":"上面図 全幅","target":"D1"}]}' });
  mocks.ocr.getCurrentFingerprint.mockImplementation(async (id) => `${id}-hash`);
  mocks.ocr.getCurrentStatus.mockImplementation(async (id) => ({ drawingImageFingerprint: `${id}-hash` }));
  mocks.maps.getCompletedPayload.mockImplementation(async (id) => id === 'target' ? payload : null);
  db.partMeasurementDrawingSiblingMatch.findUnique.mockResolvedValue({ status: 'MATCHED', siblings: [{ visualTemplateId: 'source', confidence: 0.9 }] });
  db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(null);
  db.partMeasurementVisualTemplate.findUnique.mockResolvedValue(target);
  db.partMeasurementVisualTemplate.findMany.mockResolvedValue([source]);
  db.partMeasurementTemplate.findMany.mockResolvedValue([{
    id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(), items: [sourceItem()]
  }]);
  db.partMeasurementTemplateItem.findMany.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (callback) => callback(db));
  db.partMeasurementDrawingPlacementRun.create.mockResolvedValue(run());
  db.partMeasurementDrawingPlacementRun.deleteMany.mockResolvedValue({ count: 1 });
});

describe('ensureRun', () => {
  it('requires a map for the current fingerprint before looking up or creating a run', async () => {
    mocks.maps.getCompletedPayload.mockResolvedValue(null);
    expect(await service.ensureRun('target', { processGroup: 'CUTTING' })).toEqual({ status: 'map-pending', run: null });
    expect(mocks.maps.getCompletedPayload).toHaveBeenCalledWith('target', 'target-hash');
    expect(db.partMeasurementDrawingPlacementRun.findUnique).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('returns the cached versioned run without re-ranking', async () => {
    const cached = run();
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(cached);
    const reorder = vi.fn();
    expect(await service.ensureRun('target', { processGroup: 'CUTTING', reorder })).toEqual({ status: 'ready', run: cached });
    expect(db.partMeasurementDrawingPlacementRun.findUnique).toHaveBeenCalledWith(expect.objectContaining({
      where: { visualTemplateId_drawingImageFingerprint_analysisVersion_placementVersion: {
        visualTemplateId: 'target', drawingImageFingerprint: 'target-hash',
        analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION, placementVersion: 'transfer-v3:CUTTING'
      } }
    }));
    expect(db.partMeasurementVisualTemplate.findMany).not.toHaveBeenCalled();
    expect(reorder).not.toHaveBeenCalled();
  });

  it.each([null, { status: 'PENDING' }])('waits for sibling matching without running inference', async (match) => {
    db.partMeasurementDrawingSiblingMatch.findUnique.mockResolvedValue(match);
    expect(await service.ensureRun('target', { processGroup: 'CUTTING' })).toEqual({ status: 'map-pending', run: null });
    expect(db.partMeasurementDrawingPlacementRun.findUnique).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('uses only matched visuals and templates of the requested process, irrespective of names', async () => {
    await service.ensureRun('target', { processGroup: 'GRINDING' });
    expect(db.partMeasurementVisualTemplate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ['source'] }, isActive: true }
    }));
    expect(db.partMeasurementTemplate.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ visualTemplateId: { in: ['source'] }, processGroup: 'GRINDING', isActive: true })
    }));
    expect(db.partMeasurementTemplateItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { template: { visualTemplateId: 'target', isActive: true, processGroup: 'GRINDING' } }
    }));
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({ sourceTemplateId: 'template', placementVersion: 'transfer-v3:GRINDING' });
  });

  it('does not fall back to another process when no template is available', async () => {
    db.partMeasurementTemplate.findMany.mockResolvedValue([]);
    await service.ensureRun('target', { processGroup: 'GRINDING' });
    expect(db.partMeasurementTemplate.findMany).toHaveBeenCalledOnce();
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({ sourceTemplateId: null, placementVersion: 'transfer-v3:GRINDING' });
  });

  it('persists NO_MATCH without searching templates', async () => {
    db.partMeasurementDrawingSiblingMatch.findUnique.mockResolvedValue({ status: 'NO_MATCH', siblings: [] });
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementTemplate.findMany).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.sourceTemplateId).toBeNull();
  });

  it('creates the run and proposals atomically and copies Decimal limits without conversion', async () => {
    const original = sourceItem();
    original.upperLimit = decimal('999999999999.123456');
    db.partMeasurementTemplate.findMany.mockResolvedValue([{
      id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(), items: [
        original, { ...sourceItem(), id: 'missing', nominalValue: decimal(99) },
        { ...sourceItem(), id: 'no-nominal', nominalValue: null },
        { ...sourceItem(), id: 'no-marker', markerYRatio: null }
      ]
    }]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.$transaction).toHaveBeenCalledOnce();
    const data = db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      sourceVisualTemplateId: 'source', sourceTemplateId: 'template', rankingMethod: 'position',
      proposalCount: 1, unplacedCount: 1
    });
    expect(data.proposals.create).toHaveLength(2);
    expect(data.proposals.create).toEqual(expect.arrayContaining([
      expect.objectContaining({ measurementPoint: '穴A', decimalPlaces: 3, status: 'PROPOSED' }),
      expect.objectContaining({ measurementPoint: '穴A', decimalPlaces: 3, status: 'UNPLACED' })
    ]));
    expect(data.proposals.create[0].upperLimit).toBe(original.upperLimit);
    expect(data.proposals.create[1]).toMatchObject({
      status: 'UNPLACED', markerXRatio: null, markerYRatio: null, dimension: Prisma.DbNull, candidates: []
    });
    expect(mocks.maps.getCompletedPayload).toHaveBeenCalledWith('source', 'source-hash');
  });

  it('skips existing active target items when creating proposals', async () => {
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ measurementLabel: '長さ', nominalValue: decimal(10) }]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.proposals.create).toEqual([]);
    expect(db.partMeasurementTemplateItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { template: { visualTemplateId: 'target', isActive: true, processGroup: 'CUTTING' } }
    }));
  });

  it('persists the target limits for a position proposal', async () => {
    mocks.maps.getCompletedPayload.mockResolvedValueOnce({
      ...payload, dimensions: [{ ...payload.dimensions[0], text: '10±0.1', lowerTolerance: -0.1, upperTolerance: 0.1 }]
    });
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.proposals.create[0])
      .toMatchObject({ status: 'PROPOSED', lowerLimit: 9.9, upperLimit: 10.1 });
  });

  it('persists an empty no-sibling run and reuses it', async () => {
    db.partMeasurementVisualTemplate.findMany.mockResolvedValue([]);
    const empty = run({ sourceTemplateId: null, sourceVisualTemplate: null, proposals: [] });
    db.partMeasurementDrawingPlacementRun.create.mockResolvedValue(empty);
    expect(await service.ensureRun('target', { processGroup: 'CUTTING' })).toEqual({ status: 'no-sibling', run: empty });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      sourceVisualTemplateId: null, sourceTemplateId: null, proposalCount: 0, unplacedCount: 0, proposals: { create: [] }
    });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(empty);
    expect((await service.ensureRun('target', { processGroup: 'CUTTING' })).status).toBe('no-sibling');
    expect(db.partMeasurementDrawingPlacementRun.create).toHaveBeenCalledOnce();
  });

  it('re-reads the winning run on a concurrent unique violation', async () => {
    const winner = run({ id: 'winner' });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(winner);
    db.$transaction.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '5' }));
    expect(await service.ensureRun('target', { processGroup: 'CUTTING' })).toEqual({ status: 'ready', run: winner });
  });

  it('does not swallow a transaction failure', async () => {
    db.$transaction.mockRejectedValue(new Error('storage failed'));
    await expect(service.ensureRun('target', { processGroup: 'CUTTING' })).rejects.toThrow('storage failed');
  });

  it('records the optional reorder method', async () => {
    await service.ensureRun('target', { processGroup: 'CUTTING', reorder: async (_item, candidates) => candidates });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.rankingMethod).toBe('jev');
  });

  it('supplies the selected source to the provider and stores candidate probabilities', async () => {
    mocks.maps.getCompletedPayload.mockResolvedValue({
      ...payload, dimensions: [...payload.dimensions, { ...payload.dimensions[0], xRatio: 0.8 }]
    });
    const reorder = vi.fn(async (_item: PlacementSourceItem, candidates: PlacementCandidate[]) => candidates.map((candidate, i) => ({
      ...candidate, score: i ? 0.8 : 0.2
    })).reverse());
    const reorderProvider = vi.fn(() => reorder);
    await service.ensureRun('target', { processGroup: 'CUTTING', reorderProvider });
    expect(reorderProvider).toHaveBeenCalledWith('target', {
      sourceVisualTemplateId: 'source', sourceMap: expect.objectContaining({ image: payload.image })
    });
    const data = db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data;
    expect(data.rankingMethod).toBe('jev');
    expect(data.proposals.create[0].candidates.map((candidate: PlacementCandidate) => candidate.score)).toEqual([0.8, 0.2]);
    expect(data.proposals.create[0].dimension.xRatio).toBe(0.8);
  });
});

describe('listForEditor', () => {
  it.each([
    { measurementLabel: 'ネジ穴深さ', valueKind: 'JUDGEMENT', depthMode: 'MEASURED', measurementPoint: 'ネジ穴深さ 管用 正面' },
    { measurementLabel: 'キリ穴深さ', valueKind: 'NUMERIC', depthMode: 'THROUGH', measurementPoint: 'キリ穴深さ 背面' }
  ])('hides saved points without nominals in both tabs ($measurementLabel)', async (fields) => {
    const row = { ...proposal(), ...fields, nominalValue: decimal(0) };
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(run({ proposals: [
      row,
      { ...row, id: 'unplaced', status: 'UNPLACED' },
      { ...row, id: 'other-point', measurementPoint: `${fields.measurementPoint} A` },
      { ...row, id: 'other-value-kind', valueKind: fields.valueKind === 'NUMERIC' ? 'JUDGEMENT' : 'NUMERIC' },
      { ...row, id: 'other-depth-mode', depthMode: fields.depthMode === 'MEASURED' ? 'THROUGH' : 'MEASURED' }
    ] }));
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ ...fields, nominalValue: null }]);

    const result = await service.listForEditor('target', 'CUTTING');
    expect(result.proposals.map(({ id }) => id)).toEqual(['other-point', 'other-value-kind', 'other-depth-mode']);
    expect(result.unplaced).toEqual([]);
    expect(await service.listForEditor('target', 'CUTTING')).toEqual(result);
  });

  it('serializes numeric fields and exposes only pending proposals missing from active items', async () => {
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(run({ proposals: [
      proposal(),
      { ...proposal(), id: 'saved', measurementLabel: '幅' },
      { ...proposal(), id: 'approved', status: 'APPROVED' },
      { ...proposal(), id: 'rejected', status: 'REJECTED' },
      { ...proposal(), id: 'unplaced', status: 'UNPLACED' }
    ] }));
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ measurementLabel: '幅', nominalValue: decimal(10) }]);
    expect(await service.listForEditor('target', 'CUTTING')).toEqual({
      status: 'ready', sourceDrawingName: source.name,
      proposals: [{
        id: 'proposal', sortOrder: 1, measurementPoint: '穴A', decimalPlaces: 3, measurementLabel: '長さ', nominalValue: 10,
        lowerLimit: 9.123456, upperLimit: 10.987654, depthMode: 'measured', valueKind: 'numeric',
        markerXRatio: 0.5, markerYRatio: 0.5, anchorXRatio: 0.48, anchorYRatio: 0.52, dimensionText: '10'
      }],
      unplaced: [{ id: 'unplaced', measurementLabel: '長さ', measurementPoint: '穴A', decimalPlaces: 3, nominalValue: 10,
        lowerLimit: 9.123456, upperLimit: 10.987654, depthMode: 'measured', valueKind: 'numeric', reason: 'no-candidate' }]
    });
  });

  it('returns the empty response while the map is pending', async () => {
    mocks.maps.getCompletedPayload.mockResolvedValue(null);
    expect(await service.listForEditor('target', 'CUTTING')).toEqual({
      status: 'map-pending', sourceDrawingName: null, proposals: [], unplaced: []
    });
  });

  it('handles nullable fields and a deleted source drawing without changing run status', async () => {
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(run({
      sourceVisualTemplate: null, proposals: [{
        ...proposal(), measurementPoint: null, decimalPlaces: 0, depthMode: 'THROUGH', valueKind: 'JUDGEMENT', lowerLimit: null, upperLimit: null, dimension: null
      }]
    }));
    expect(await service.listForEditor('target', 'CUTTING')).toMatchObject({
      status: 'ready', sourceDrawingName: null,
      proposals: [{ measurementPoint: null, decimalPlaces: 0, depthMode: 'through', valueKind: 'judgement', lowerLimit: null, upperLimit: null, dimensionText: null, anchorXRatio: null, anchorYRatio: null }]
    });
  });
});

describe('recordDecisions', () => {
  it('stores final positions only for newly approved rows and preserves original AI positions', async () => {
    const rows = [
      { id: 'approve', visualTemplateId: 'target', status: 'PROPOSED' },
      { id: 'legacy', visualTemplateId: 'target', status: 'PROPOSED' },
      { id: 'reject', visualTemplateId: 'target', status: 'PROPOSED' },
      { id: 'other', visualTemplateId: 'other', status: 'PROPOSED' },
      { id: 'unplaced', visualTemplateId: 'target', status: 'UNPLACED' },
      { id: 'decided', visualTemplateId: 'target', status: 'APPROVED' },
      { id: 'position-only', visualTemplateId: 'target', status: 'PROPOSED' }
    ].map((row) => ({ ...row, markerXRatio: 0.2, markerYRatio: 0.3,
      decidedMarkerXRatio: null, decidedMarkerYRatio: null, decidedAt: null }));
    db.partMeasurementDrawingPlacementProposal.updateMany.mockImplementation(async ({ where, data }) => {
      const selected = rows.filter((row) => row.visualTemplateId === where.visualTemplateId &&
        row.status === where.status && where.id.in.includes(row.id));
      selected.forEach((row) => Object.assign(row, data));
      return { count: selected.length };
    });
    const input = {
      approvedIds: ['approve', 'legacy', 'other', 'unplaced', 'decided'],
      rejectedIds: ['approve', 'reject'],
      approvedPositions: ['approve', 'reject', 'other', 'unplaced', 'decided', 'position-only']
        .map((id) => ({ id, xRatio: 0.8, yRatio: 0.9 }))
    };
    expect(await service.recordDecisions('target', input)).toEqual({ updated: 3 });
    expect(rows[0]).toMatchObject({ status: 'APPROVED', decidedMarkerXRatio: 0.8, decidedMarkerYRatio: 0.9 });
    expect(rows[0].decidedAt).toBeInstanceOf(Date);
    for (const row of rows) {
      expect(row).toMatchObject({ markerXRatio: 0.2, markerYRatio: 0.3 });
    }
    for (const row of rows.slice(1)) {
      expect(row).toMatchObject({ decidedMarkerXRatio: null, decidedMarkerYRatio: null });
    }
    expect(rows.map((row) => row.status)).toEqual([
      'APPROVED', 'APPROVED', 'REJECTED', 'PROPOSED', 'UNPLACED', 'APPROVED', 'PROPOSED'
    ]);
    expect(await service.recordDecisions('target', {
      ...input, approvedPositions: [{ id: 'approve', xRatio: 0.1, yRatio: 0.1 }]
    })).toEqual({ updated: 0 });
    expect(rows[0]).toMatchObject({ decidedMarkerXRatio: 0.8, decidedMarkerYRatio: 0.9 });
  });

  it('scopes decisions, preserves decided rows, and is idempotent (approval wins overlaps)', async () => {
    const rows = [
      { id: 'approve', visualTemplateId: 'target', status: 'PROPOSED', decidedAt: null },
      { id: 'reject', visualTemplateId: 'target', status: 'PROPOSED', decidedAt: null },
      { id: 'other', visualTemplateId: 'other', status: 'PROPOSED', decidedAt: null },
      { id: 'unplaced', visualTemplateId: 'target', status: 'UNPLACED', decidedAt: null },
      { id: 'decided', visualTemplateId: 'target', status: 'REJECTED', decidedAt: null }
    ];
    db.partMeasurementDrawingPlacementProposal.updateMany.mockImplementation(async ({ where, data }) => {
      const selected = rows.filter((row) => row.visualTemplateId === where.visualTemplateId &&
        row.status === where.status && where.id.in.includes(row.id));
      selected.forEach((row) => Object.assign(row, data));
      return { count: selected.length };
    });
    const decisions = { approvedIds: ['approve', 'other', 'unplaced', 'decided'], rejectedIds: ['reject', 'approve'] };
    expect(await service.recordDecisions('target', decisions)).toEqual({ updated: 2 });
    const decidedAt = rows[0].decidedAt;
    expect(decidedAt).toBeInstanceOf(Date);
    expect(await service.recordDecisions('target', decisions)).toEqual({ updated: 0 });
    expect(rows.map((row) => row.status)).toEqual(['APPROVED', 'REJECTED', 'PROPOSED', 'UNPLACED', 'REJECTED']);
    expect(rows[0].decidedAt).toBe(decidedAt);
  });
});

describe('backfill', () => {
  it('matches sequentially before creating process-specific runs and continues after failures', async () => {
    db.$queryRaw.mockResolvedValueOnce([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }])
      .mockResolvedValueOnce([{ id: 'a', processGroup: 'CUTTING' }, { id: 'a', processGroup: 'GRINDING' }, { id: 'd', processGroup: 'CUTTING' }]);
    const events: string[] = [];
    const matcher = { match: vi.fn(async (id) => {
      events.push(`${id}-start`);
      await Promise.resolve();
      events.push(`${id}-end`);
      if (id === 'b') throw new Error('bad map');
      return { status: id === 'c' ? 'PENDING' : id === 'd' ? 'NO_MATCH' : 'MATCHED', method: id === 'a' ? 'jev-vision' : 'name' };
    }) };
    const worker = new PartMeasurementDrawingPlacementService(undefined, undefined, matcher as never);
    const ensure = vi.spyOn(worker, 'ensureRun').mockImplementation(async (id) => {
      events.push(`${id}-run`);
      return { status: id === 'd' ? 'no-sibling' : 'ready', run: run() as never };
    });
    const provider = vi.fn();
    expect(await worker.backfill(4, provider)).toEqual({ scanned: 4, matched: 1, noMatch: 1, deferred: 1, jev: 1,
      ready: 2, noSibling: 1, mapPending: 0, failed: 1 });
    expect(events).toEqual(['a-start', 'a-end', 'b-start', 'b-end', 'c-start', 'c-end', 'd-start', 'd-end', 'a-run', 'a-run', 'd-run']);
    expect(ensure).toHaveBeenCalledWith('a', { processGroup: 'GRINDING', reorderProvider: provider });
    const siblingSql = db.$queryRaw.mock.calls[0][0].join('');
    expect(siblingSql).toContain(`s."status" = 'NO_MATCH' AND s."siblings" = '[]'::jsonb AND s."lastError" IS NULL`);
    expect(siblingSql).toContain('s."method" <>');
    expect(db.$queryRaw.mock.calls[0]).toContain('dgx-vision-final-no-match');
    const sql = db.$queryRaw.mock.calls[1][0].join('');
    expect(sql).toContain('r."drawingImageFingerprint" = m."drawingImageFingerprint"');
    expect(sql).toContain('r."placementVersion" = versions."placementVersion"');
    expect(sql).toContain(`r."rankingMethod" NOT IN ('semantic-failed', 'semantic-failed-chunked') OR EXISTS`);
    expect(sql).not.toContain('semantic-failed-stream');
    expect(sql).toContain('proposal."runId" = r."id" AND proposal."decidedAt" IS NOT NULL');
  });
});


describe('semantic placement', () => {
  beforeEach(() => {
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = true;
    mocks.maps.getCompletedPayload.mockImplementation(async (id) => id === 'target' ? {
      ...payload, dimensions: [{ ...payload.dimensions[0], text: '20', nominal: 20 }]
    } : null);
  });

  it.each(['semantic-failed', 'semantic-failed-chunked'])('rebuilds an undecided %s through backfill in one transaction', async (rankingMethod) => {
    const old = run({ rankingMethod, proposals: [{ ...proposal(), decidedAt: null }] });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(old);
    db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'target', processGroup: 'CUTTING' }]);
    expect(await service.backfill(1)).toMatchObject({ ready: 1, failed: 0 });
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(db.partMeasurementDrawingPlacementRun.deleteMany).toHaveBeenCalledWith({ where: {
      id: old.id, rankingMethod: { in: ['semantic-failed', 'semantic-failed-chunked'] }, proposals: { none: { decidedAt: { not: null } } }
    } });
    expect(db.partMeasurementDrawingPlacementRun.create).toHaveBeenCalledOnce();
    expect(db.partMeasurementDrawingPlacementRun.deleteMany.mock.invocationCallOrder[0])
      .toBeLessThan(db.partMeasurementDrawingPlacementRun.create.mock.invocationCallOrder[0]);
  });

  it.each([
    { rankingMethod: 'semantic-failed', decidedAt: new Date(), allowInference: true },
    { rankingMethod: 'semantic-failed-chunked', decidedAt: new Date(), allowInference: true },
    { rankingMethod: 'semantic-failed-stream', decidedAt: null, allowInference: true },
    { rankingMethod: 'semantic-failed-chunked', decidedAt: null, allowInference: false },
    { rankingMethod: 'semantic-failed', decidedAt: null, allowInference: false }
  ])('keeps a cached run with %j', async ({ rankingMethod, decidedAt, allowInference }) => {
    const old = run({ rankingMethod, proposals: [{ ...proposal(), decidedAt }] });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(old);
    expect((await service.ensureRun('target', { processGroup: 'CUTTING', allowInference })).run).toBe(old);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });

  it('keeps a decision made while inference was running', async () => {
    const old = run({ rankingMethod: 'semantic-failed', proposals: [{ ...proposal(), decidedAt: null }] });
    const decided = run({ ...old, proposals: [{ ...proposal(), decidedAt: new Date() }] });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValueOnce(old).mockResolvedValueOnce(decided);
    db.partMeasurementDrawingPlacementRun.deleteMany.mockResolvedValue({ count: 0 });
    expect((await service.ensureRun('target', { processGroup: 'CUTTING' })).run).toBe(decided);
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
  });

  it('returns the winner of a concurrent legacy replacement on P2002', async () => {
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValueOnce(run({ rankingMethod: 'semantic-failed', proposals: [] }))
      .mockResolvedValueOnce(run({ id: 'winner' }));
    db.partMeasurementDrawingPlacementRun.create.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('duplicate', { code: 'P2002', clientVersion: '5' }));
    expect((await service.ensureRun('target', { processGroup: 'CUTTING' })).run?.id).toBe('winner');
  });

  it('rethrows a short unavailable call after earlier chunks took more than the timeout', async () => {
    db.partMeasurementTemplate.findMany.mockResolvedValue([{
      id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(),
      items: Array.from({ length: 17 }, (_, i) => ({ ...sourceItem(), id: `item-${i}` }))
    }]);
    const unavailable = new InferenceUnavailableError();
    mocks.vision.completeMany.mockResolvedValueOnce({ rawText: '{"items":[]}' })
      .mockResolvedValueOnce({ rawText: '{"items":[]}' }).mockRejectedValueOnce(unavailable);
    const now = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValueOnce(60_000).mockReturnValue(120_000);
    try {
      await expect(service.ensureRun('target', { processGroup: 'CUTTING' })).rejects.toBe(unavailable);
    } finally {
      now.mockRestore();
    }
    expect(mocks.vision.completeMany).toHaveBeenCalledTimes(3);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('persists target values and general-tolerance limits atomically, without calling JEV', async () => {
    const reorderProvider = vi.fn();
    const reorder = vi.fn();
    await service.ensureRun('target', { processGroup: 'CUTTING', reorder, reorderProvider });
    expect(db.$transaction).toHaveBeenCalledOnce();
    expect(reorderProvider).not.toHaveBeenCalled();
    expect(reorder).not.toHaveBeenCalled();
    expect(mocks.readDrawing.mock.calls).toEqual([['source.png'], ['target.png']]);
    const data = db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ placementVersion: 'semantic-v1:CUTTING', rankingMethod: 'semantic', proposalCount: 1, unplacedCount: 0 });
    expect(data.proposals.create[0]).toMatchObject({
      status: 'PROPOSED', nominalValue: 20, measurementLabel: '長さ', measurementPoint: '穴A', decimalPlaces: 3
    });
    expect(data.proposals.create[0].lowerLimit).toBeCloseTo(19.8);
    expect(data.proposals.create[0].upperLimit).toBeCloseTo(20.2);
  });

  it.each([
    { text: 'M6深12.5', nominal: 6, depth: 12.5, expectedCall: 'M6' },
    { text: 'M8深16', nominal: 8, depth: 16, expectedCall: 'M8' },
    { text: '2-Ｍ３．５深10', nominal: 3.5, depth: 10, expectedCall: 'M3.5' },
    { text: 'Rc1/4深16', nominal: null, depth: 16, expectedCall: 'M6' }
  ])('copies the target depth and readable metric thread call ($text)', async ({ text, nominal, depth, expectedCall }) => {
    const item = { ...sourceItem(), measurementLabel: 'ネジ穴深さ',
      measurementPoint: 'ネジ穴深さ M6 正面 深さ 10 治具10', nominalValue: decimal(10) };
    db.partMeasurementTemplate.findMany.mockResolvedValue([{
      id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(), items: [item]
    }]);
    mocks.maps.getCompletedPayload.mockResolvedValue({
      ...payload, dimensions: [{ ...payload.dimensions[0], text, kind: 'thread', nominal, depth }]
    });

    await service.ensureRun('target', { processGroup: 'CUTTING' });

    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.proposals.create).toEqual([
      expect.objectContaining({ status: 'PROPOSED', nominalValue: depth, measurementPoint: `ネジ穴深さ ${expectedCall} 正面 深さ ${depth} 治具10` })
    ]);
  });

  it.each([
    [{ valueKind: 'JUDGEMENT', depthMode: 'MEASURED', measurementLabel: 'ネジ穴深さ', measurementPoint: 'ネジ穴深さ 管用' },
      { text: 'Rc1/4', kind: 'thread', nominal: null }],
    [{ valueKind: 'NUMERIC', depthMode: 'THROUGH', measurementLabel: 'キリ穴深さ', measurementPoint: 'キリ穴深さ' },
      { text: 'φ6', kind: 'hole', nominal: 6 }]
  ])('copies a point with no nominal (%j)', async (kind, dimension) => {
    db.partMeasurementTemplate.findMany.mockResolvedValue([{
      id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(), items: [{
        ...sourceItem(), ...kind, nominalValue: null, lowerLimit: null, upperLimit: null
      }]
    }]);
    mocks.maps.getCompletedPayload.mockResolvedValue({
      ...payload, dimensions: [{ ...payload.dimensions[0], ...dimension }]
    });

    await service.ensureRun('target', { processGroup: 'CUTTING' });

    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.proposals.create).toEqual([
      expect.objectContaining({ ...kind, status: 'PROPOSED', nominalValue: 0, lowerLimit: null, upperLimit: null })
    ]);

    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ ...kind, nominalValue: null }]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[1][0].data.proposals.create).toEqual([]);
  });

  it('chooses the first valid sibling and its newest template, irrespective of value matches', async () => {
    db.partMeasurementDrawingSiblingMatch.findUnique.mockResolvedValue({ status: 'MATCHED', siblings: [
      { visualTemplateId: 'empty', confidence: 0.99 }, { visualTemplateId: 'first', confidence: 0.95 },
      { visualTemplateId: 'source', confidence: 0.9 }
    ] });
    db.partMeasurementVisualTemplate.findMany.mockResolvedValue([
      source, { ...source, id: 'first', drawingImageRelativePath: 'first.png' }, { ...source, id: 'empty' }
    ]);
    db.partMeasurementTemplate.findMany.mockResolvedValue([
      { id: 'matching', visualTemplateId: 'source', isActive: true, updatedAt: new Date(300), items: [{ ...sourceItem(), nominalValue: decimal(20) }] },
      { id: 'older', visualTemplateId: 'first', isActive: true, updatedAt: new Date(0), items: [sourceItem()] },
      { id: 'newer', visualTemplateId: 'first', isActive: true, updatedAt: new Date(100), items: [sourceItem()] }
    ]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      sourceVisualTemplateId: 'first', sourceTemplateId: 'newer'
    });
    expect(mocks.readDrawing).toHaveBeenCalledWith('first.png');
  });

  it('checks existing items against the target nominal', async () => {
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ measurementLabel: '長さ', nominalValue: decimal(20) }]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.proposals.create).toEqual([]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ measurementLabel: '長さ', nominalValue: decimal(10) }]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[1][0].data.proposalCount).toBe(1);
  });

  it.each(['timeout', 'JSON', 'image'])('saves all items UNPLACED on %s failure and reuses the run', async (failure) => {
    db.partMeasurementTemplate.findMany.mockResolvedValue([{
      id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(),
      items: [sourceItem(), { ...sourceItem(), id: 'second' }]
    }]);
    if (failure === 'timeout') mocks.vision.completeMany.mockRejectedValue(new Error('timeout'));
    if (failure === 'JSON') mocks.vision.completeMany.mockResolvedValue({ rawText: '{broken' });
    if (failure === 'image') mocks.readDrawing.mockRejectedValue(new Error('image unavailable'));
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    const data = db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ placementVersion: 'semantic-v1:CUTTING', rankingMethod: 'semantic-failed-stream', proposalCount: 0, unplacedCount: 2 });
    expect(data.proposals.create).toHaveLength(2);
    expect(data.proposals.create.every((row: { status: string; markerXRatio: number | null; markerYRatio: number | null }) => row.status === 'UNPLACED' && row.markerXRatio === null && row.markerYRatio === null)).toBe(true);
    expect(mocks.warn).toHaveBeenCalledWith(expect.objectContaining({ visualTemplateId: 'target' }), 'drawing semantic placement failed');
    const saved = run({ proposals: data.proposals.create });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(saved);
    mocks.vision.completeMany.mockClear();
    expect((await service.ensureRun('target', { processGroup: 'CUTTING' })).run).toBe(saved);
    expect(db.partMeasurementDrawingPlacementRun.create).toHaveBeenCalledOnce();
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });

  it.each([new InferenceDeferredError(), new InferenceUnavailableError()])('rethrows %s without saving a run', async (deferred) => {
    mocks.vision.completeMany.mockRejectedValue(deferred);
    await expect(service.ensureRun('target', { processGroup: 'CUTTING' })).rejects.toBe(deferred);
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it.each([280_000, 121_000])('saves a failed run when the call failed after %i ms', async (elapsed) => {
    const now = vi.spyOn(Date, 'now').mockReturnValueOnce(0).mockReturnValue(elapsed);
    mocks.vision.completeMany.mockRejectedValue(new InferenceUnavailableError());
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    now.mockRestore();
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({ rankingMethod: 'semantic-failed-stream', proposalCount: 0 });
  });

  it('persists M3 rejections and preserves the explanation in candidates', async () => {
    mocks.maps.getCompletedPayload.mockResolvedValue({ ...payload, dimensions: [{ ...payload.dimensions[0], kind: 'ref' }] });
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    const data = db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ rankingMethod: 'semantic', proposalCount: 0, unplacedCount: 1 });
    expect(data.proposals.create[0]).toMatchObject({ status: 'UNPLACED', candidates: [{ rejectionReason: 'reference-dimension' }] });
  });

  it('uses the legacy version and numeric transfer when disabled', async () => {
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = false;
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      placementVersion: 'transfer-v3:CUTTING', rankingMethod: 'position', proposalCount: 0, unplacedCount: 1
    });
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });

  it.each([new InferenceDeferredError(), new InferenceUnavailableError()])('uses the active version and stops remaining transfers on %s', async (error) => {
    expect(currentPlacementVersion('CUTTING')).toBe('semantic-v1');
    expect(placementVersionFor('GRINDING')).toBe('semantic-v1:GRINDING');
    db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: 'target', processGroup: 'CUTTING' }, { id: 'next', processGroup: 'GRINDING' }
    ]);
    const worker = new PartMeasurementDrawingPlacementService();
    const ensure = vi.spyOn(worker, 'ensureRun').mockRejectedValueOnce(error);
    expect(await worker.backfill(30)).toMatchObject({ deferred: 1, failed: 0, ready: 0 });
    expect(ensure).toHaveBeenCalledOnce();
    const [, , , versions] = db.$queryRaw.mock.calls[1];
    expect(versions.values).toContain('semantic-v1:CUTTING');
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = false;
    expect(currentPlacementVersion('CUTTING')).toBe('transfer-v3');
    expect(placementVersionFor('CUTTING')).toBe('transfer-v3:CUTTING');
  });
});

describe('disabled reference placement', () => {
  it('uses sibling runs even with the old reference flag enabled', async () => {
    mocks.env.INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED = true;
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(run());
    expect((await service.listForEditor('target', 'CUTTING')).sourceDrawingName).toBe(source.name);
    expect(db.partMeasurementDrawingSiblingMatch.findUnique).toHaveBeenCalledOnce();
  });

  it('leaves semantic runs to the nightly backfill when the editor opens', async () => {
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = true;
    expect(await service.listForEditor('target', 'CUTTING')).toEqual({
      status: 'map-pending', sourceDrawingName: null, proposals: [], unplaced: []
    });
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
  });

  it.each(['no-match', 'no-visual', 'no-template', 'no-marker'])('creates a no-sibling run from the editor with %s', async (missing) => {
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = true;
    if (missing === 'no-match') db.partMeasurementDrawingSiblingMatch.findUnique.mockResolvedValue({ status: 'NO_MATCH', siblings: [] });
    if (missing === 'no-visual') db.partMeasurementVisualTemplate.findMany.mockResolvedValue([]);
    if (missing === 'no-template') db.partMeasurementTemplate.findMany.mockResolvedValue([]);
    if (missing === 'no-marker') db.partMeasurementTemplate.findMany.mockResolvedValue([{
      id: 'template', visualTemplateId: 'source', isActive: true, updatedAt: new Date(),
      items: [{ ...sourceItem(), markerXRatio: null }]
    }]);
    db.partMeasurementDrawingPlacementRun.create.mockResolvedValue(run({ sourceTemplateId: null, sourceVisualTemplate: null, proposals: [] }));
    expect(await service.listForEditor('target', 'CUTTING')).toMatchObject({ status: 'no-sibling', proposals: [], unplaced: [] });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      rankingMethod: 'none', sourceTemplateId: null, sourceVisualTemplateId: null, proposals: { create: [] }
    });
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });

  it('does not query or generate reference runs during backfill', async () => {
    mocks.env.INSPECTION_DRAWING_REFERENCE_PLACEMENT_ENABLED = true;
    db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await service.backfill(30);
    expect(db.$queryRaw).toHaveBeenCalledTimes(2);
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });
});

describe('layout placement', () => {
  beforeEach(() => {
    mocks.env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED = true;
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = true;
    mocks.maps.getCompletedPayload.mockResolvedValue(payload);
  });

  it('creates CUTTING layout runs with inference disabled, retaining source values', async () => {
    const reorder = vi.fn();
    const reorderProvider = vi.fn();
    await service.ensureRun('target', { processGroup: 'CUTTING', allowInference: false, reorder, reorderProvider });
    expect(currentPlacementVersion('CUTTING')).toBe('layout-v2');
    expect(placementVersionFor('CUTTING')).toBe('layout-v2:CUTTING');
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      placementVersion: 'layout-v2:CUTTING', rankingMethod: 'layout', proposalCount: 1, unplacedCount: 0,
      proposals: { create: [{ nominalValue: 10, lowerLimit: 9.123456, upperLimit: 10.987654,
        markerXRatio: 0.5, markerYRatio: 0.5 }] }
    });
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
    expect(mocks.readDrawing).not.toHaveBeenCalled();
    expect(reorder).not.toHaveBeenCalled();
    expect(reorderProvider).not.toHaveBeenCalled();
  });

  it('keeps GRINDING semantic and leaves inference to backfill', async () => {
    expect(currentPlacementVersion('GRINDING')).toBe('semantic-v1');
    expect(await service.ensureRun('target', { processGroup: 'GRINDING', allowInference: false }))
      .toEqual({ status: 'map-pending', run: null });
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
    await service.ensureRun('target', { processGroup: 'GRINDING' });
    expect(mocks.vision.completeMany).toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      placementVersion: 'semantic-v1:GRINDING', rankingMethod: 'semantic', proposalCount: 1
    });
  });

  it.each([true, false])('restores CUTTING legacy behavior when layout is disabled (semantic=%s)', async (semantic) => {
    mocks.env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED = false;
    mocks.env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = semantic;
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      placementVersion: `${semantic ? 'semantic-v1' : 'transfer-v3'}:CUTTING`, rankingMethod: semantic ? 'semantic' : 'position'
    });
    expect(mocks.vision.completeMany).toHaveBeenCalledTimes(semantic ? 1 : 0);
  });

  it.each(['count', 'updatedAt', 'sibling-order', 'zero'])('selects source templates by %s', async (rule) => {
    db.partMeasurementDrawingSiblingMatch.findUnique.mockResolvedValue({ status: 'MATCHED', siblings: [
      { visualTemplateId: 'first', confidence: 0.95 }, { visualTemplateId: 'second', confidence: 0.9 }
    ] });
    db.partMeasurementVisualTemplate.findMany.mockResolvedValue([{ ...source, id: 'second' }, { ...source, id: 'first' }]);
    const firstItems = [sourceItem()];
    const secondItems = rule === 'count' ? [sourceItem(), { ...sourceItem(), id: 'extra', measurementLabel: '幅' }] : [sourceItem()];
    db.partMeasurementTemplate.findMany.mockResolvedValue([
      { id: 'first-template', visualTemplateId: 'first', isActive: true, updatedAt: new Date(100), items: firstItems },
      { id: 'second-template', visualTemplateId: 'second', isActive: true,
        updatedAt: new Date(rule === 'count' ? 0 : rule === 'sibling-order' ? 100 : 200), items: secondItems }
    ]);
    if (rule === 'zero') mocks.maps.getCompletedPayload.mockImplementation(async (id) => id === 'target' ? payload : null);
    await service.ensureRun('target', { processGroup: 'CUTTING', allowInference: false });
    const expected = rule === 'count' || rule === 'updatedAt' ? 'second' : 'first';
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      sourceVisualTemplateId: expected, sourceTemplateId: `${expected}-template`, rankingMethod: 'layout',
      proposalCount: rule === 'zero' ? 0 : rule === 'count' ? 2 : 1,
      unplacedCount: rule === 'zero' ? 1 : 0
    });
    expect(mocks.maps.getCompletedPayload).toHaveBeenCalledWith('first', 'first-hash');
    expect(mocks.maps.getCompletedPayload).toHaveBeenCalledWith('second', 'second-hash');
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });

  it('evaluates every template of a sibling', async () => {
    db.partMeasurementTemplate.findMany.mockResolvedValue([
      { id: 'missing', visualTemplateId: 'source', isActive: true, updatedAt: new Date(200),
        items: [{ ...sourceItem(), nominalValue: decimal(99) }] },
      { id: 'matching', visualTemplateId: 'source', isActive: true, updatedAt: new Date(0), items: [sourceItem()] }
    ]);
    await service.ensureRun('target', { processGroup: 'CUTTING' });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      sourceTemplateId: 'matching', proposalCount: 1
    });
  });

  it('persists none when there is no source', async () => {
    db.partMeasurementTemplate.findMany.mockResolvedValue([]);
    await service.ensureRun('target', { processGroup: 'CUTTING', allowInference: false });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data).toMatchObject({
      placementVersion: 'layout-v2:CUTTING', rankingMethod: 'none', sourceTemplateId: null
    });
  });

  it('reuses cached layout failures without semantic retries', async () => {
    const old = run({ rankingMethod: 'semantic-failed', proposals: [{ ...proposal(), decidedAt: null }] });
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(old);
    expect((await service.ensureRun('target', { processGroup: 'CUTTING' })).run).toBe(old);
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('compares the same candidate process key that ensureRun saves', async () => {
    const processGroup = 'CANDIDATE_FHINCD_RESOURCE';
    db.$queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'target', processGroup }]);
    expect(await service.backfill(10)).toMatchObject({ ready: 1 });
    const [sql, , , versions] = db.$queryRaw.mock.calls[1];
    const { placementVersion } = db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data;
    expect(sql.join('')).toContain('versions."processGroup" = p."processGroup"');
    expect(versions.values).toEqual([
      'CUTTING', 'layout-v2:CUTTING', 'GRINDING', 'semantic-v1:GRINDING',
      processGroup, placementVersion, 'CANDIDATE_FHINMEI_ONLY', 'semantic-v1:CANDIDATE_FHINMEI_ONLY'
    ]);
  });
});

describe('baseline placement', () => {
  const baselineKey = { visualTemplateId: 'target', drawingImageFingerprint: 'target-hash', rankingMethod: 'baseline' };
  const candidates = db.partMeasurementDrawingPlacementRun.findMany;
  const baselineRun = () => run({
    sourceTemplateId: null, sourceVisualTemplate: null,
    proposals: [
      { ...proposal(), id: 'baseline-1', dimension: { text: 'Φ10', xRatio: 0.2, yRatio: 0.3, kind: '外寸', leader: null } },
      { ...proposal(), id: 'baseline-saved', measurementLabel: '幅', dimension: { kind: '外寸' } }
    ]
  });
  afterEach(() => { delete (mocks.env as Record<string, unknown>).INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS; });

  const normal = () => {
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(run());
  };

  it.each([
    ['env unset', undefined, ['kiosk-a']],
    ['env empty', [], ['kiosk-a']],
    ['client not listed', ['kiosk-a'], ['kiosk-b']],
    ['no client identity', ['kiosk-a'], undefined]
  ])('returns exactly today\'s response when %s', async (_name, allow, identifiers) => {
    if (allow) mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = allow as never;
    normal();
    const baseline = await service.listForEditor('target', 'CUTTING');
    const result = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: identifiers });
    expect(result).toEqual(baseline);
    expect(result.proposals[0]).not.toHaveProperty('markerAtRatio');
    expect(mocks.ocr.getCurrentFingerprint).not.toHaveBeenCalled();
  });

  it.each([
    ['kiosk without listing', ['kiosk-b']],
    ['admin without client identity', undefined]
  ])('returns baseline proposals to every caller when the allowlist is *: %s', async (_name, identifiers) => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    candidates.mockResolvedValue([baselineRun()]);
    const result = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: identifiers });
    expect(result.proposals.length).toBeGreaterThan(0);
    expect(result.proposals.every((row) => row.markerAtRatio === true)).toBe(true);
    expect(candidates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: baselineKey }));
  });

  it('returns the callout tip of a baseline proposal that has one', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    candidates.mockResolvedValue([run({ proposals: [{ ...proposal(), dimension: { kind: '外寸', calloutTip: [0, 0.6] } }] })]);
    const result = await service.listForEditor('target', 'CUTTING');
    expect(result.proposals[0]).toMatchObject({ calloutTipXRatio: 0, calloutTipYRatio: 0.6 });
  });

  it('returns baseline proposals with markerAtRatio for an allowlisted client, without inference or ensureRun', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['kiosk-a'] as never;
    candidates.mockResolvedValue([baselineRun()]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ measurementLabel: '幅', nominalValue: decimal(10) }]);
    const result = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: ['x', 'kiosk-a'] });
    expect(result).toEqual({
      runId: 'run', status: 'ready', sourceDrawingName: null, unplaced: [],
      proposals: [{
        id: 'baseline-1', sortOrder: 1, measurementPoint: '穴A', decimalPlaces: 3, measurementLabel: '長さ', nominalValue: 10,
        lowerLimit: 9.123456, upperLimit: 10.987654, depthMode: 'measured', valueKind: 'numeric',
        markerXRatio: 0.5, markerYRatio: 0.5, anchorXRatio: 0.2, anchorYRatio: 0.3, dimensionText: 'Φ10', markerAtRatio: true
      }]
    });
    expect(candidates).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ where: baselineKey }));
    expect(mocks.ocr.getCurrentStatus).not.toHaveBeenCalled();
    expect(mocks.maps.getCompletedPayload).not.toHaveBeenCalled();
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
    expect(mocks.vision.completeMany).not.toHaveBeenCalled();
  });

  it.each([
    ['GRINDING', ['外寸', '幾何公差']],
    ['CUTTING', ['外寸', 'ピッチ', '深さ', 'はめあい']]
  ] as const)('returns only the applicable baseline kinds for %s', async (processGroup, expectedIds) => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['kiosk-a'] as never;
    candidates.mockResolvedValue([run({
      sourceTemplateId: null, sourceVisualTemplate: null,
      proposals: [
        ...['外寸', 'ピッチ', '深さ', '幾何公差', 'はめあい', '未知'].map((kind) => ({
          ...proposal(), id: kind, dimension: { kind }
        })),
        { ...proposal(), id: 'missing-kind', dimension: { text: 'Φ10' } },
        { ...proposal(), id: 'rejected', dimension: { kind: '外寸' }, status: 'REJECTED' }
      ]
    })]);
    const result = await service.listForEditor('target', processGroup, { clientIdentifiers: ['kiosk-a'] });
    expect(result.proposals.map((row) => row.id)).toEqual(expectedIds);
  });

  it('keeps an approved outer dimension visible in the process that has not saved it', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['kiosk-a'] as never;
    candidates.mockResolvedValue([run({
      sourceTemplateId: null, sourceVisualTemplate: null,
      proposals: [
        { ...proposal(), id: 'approved', dimension: { kind: '外寸' }, status: 'APPROVED' },
        { ...proposal(), id: 'geometric', dimension: { kind: '幾何公差' }, measurementLabel: '平面度' }
      ]
    })]);
    db.partMeasurementTemplateItem.findMany.mockImplementation(async ({ where }) =>
      where.template.processGroup === 'GRINDING'
        ? [{ measurementLabel: '長さ', nominalValue: decimal(10) }]
        : []);

    const grinding = await service.listForEditor('target', 'GRINDING', { clientIdentifiers: ['kiosk-a'] });
    const cutting = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: ['kiosk-a'] });
    expect(grinding.proposals.map((row) => row.id)).toEqual(['geometric']);
    expect(cutting.proposals.map((row) => row.id)).toEqual(['approved']);
  });

  it('keeps a twin proposal far from an existing item and hides a near one', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['kiosk-a'] as never;
    candidates.mockResolvedValue([run({
      sourceTemplateId: null, sourceVisualTemplate: null,
      proposals: [
        { ...proposal(), id: 'near', dimension: { kind: '外寸', xRatio: 0.2, yRatio: 0.3 } },
        { ...proposal(), id: 'far', markerXRatio: decimal(0.9), markerYRatio: decimal(0.9), dimension: { kind: '外寸', xRatio: 0.8, yRatio: 0.8 } }
      ]
    })]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([
      { measurementLabel: '長さ', nominalValue: decimal(10), markerXRatio: decimal(0.52), markerYRatio: decimal(0.5) }
    ]);
    const result = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: ['kiosk-a'] });
    expect(result.proposals.map((row) => row.id)).toEqual(['far']);
  });

  it('keeps the baseline run for manual points when neither path has proposals left', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['kiosk-a'] as never;
    normal();
    candidates.mockResolvedValue([run({ sourceTemplateId: null, sourceVisualTemplate: null, proposals: [{ ...proposal(), id: 'b1', dimension: { kind: '外寸' }, status: 'APPROVED' }] })]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{ measurementLabel: '長さ', nominalValue: decimal(10) }]);
    const result = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: ['kiosk-a'] });
    expect(result).toMatchObject({ runId: expect.any(String), sourceDrawingName: null, proposals: [], unplaced: [] });
  });

  it('falls back to today\'s behaviour for an allowlisted client without a baseline run', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['kiosk-a'] as never;
    normal();
    candidates.mockResolvedValue([]);
    const result = await service.listForEditor('target', 'CUTTING', { clientIdentifiers: ['kiosk-a'] });
    expect(result.sourceDrawingName).toBe(source.name);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0]).not.toHaveProperty('markerAtRatio');
  });

  it('saves decisions on baseline proposal ids through the same id-scoped update', async () => {
    db.partMeasurementDrawingPlacementProposal.updateMany.mockResolvedValue({ count: 1 });
    await service.recordDecisions('target', { approvedIds: ['baseline-1'], rejectedIds: ['baseline-2'] });
    expect(db.partMeasurementDrawingPlacementProposal.updateMany).toHaveBeenCalledWith({
      where: { visualTemplateId: 'target', id: { in: ['baseline-1'] }, status: 'PROPOSED' },
      data: expect.objectContaining({ status: 'APPROVED' })
    });
    expect(db.partMeasurementDrawingPlacementProposal.updateMany).toHaveBeenCalledWith({
      where: { visualTemplateId: 'target', id: { in: ['baseline-2'] }, status: 'PROPOSED' },
      data: expect.objectContaining({ status: 'REJECTED' })
    });
  });

  it('prefers a touched zero-proposal run over a later calculation', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    candidates.mockResolvedValue([
      { ...baselineRun(), placementVersion: 'baseline-v2', placementFeedback: [] },
      { id: 'first', placementVersion: 'baseline-v1', proposals: [], placementFeedback: [{ processGroup: 'CUTTING' }] }
    ]);
    expect(await service.listForEditor('target', 'CUTTING')).toMatchObject({ runId: 'first', proposals: [] });
  });

  it.each([[[]], [[{ processGroup: 'GRINDING' }]]])('shows the sibling proposals when the baseline is empty and untouched in this process', async (placementFeedback) => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    normal();
    candidates.mockResolvedValue([{ id: 'empty', placementVersion: 'baseline-v2', proposals: [], placementFeedback }]);
    const result = await service.listForEditor('target', 'CUTTING');
    expect(result.sourceDrawingName).toBe(source.name);
    expect(result.proposals).toHaveLength(1);
  });

  it('suppresses a known origin only by proposal id', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    candidates.mockResolvedValue([baselineRun()]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([{
      measurementLabel: '長さ', nominalValue: decimal(10), placementFeedback: [{ proposalId: 'baseline-saved' }]
    }]);
    expect((await service.listForEditor('target', 'CUTTING')).proposals.map(p => p.id)).toEqual(['baseline-1']);
  });

  it('follows processGroups, picks the highest version and hides a through proposal near a saved through point', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    const tolerance = { ...proposal(), id: 'tolerance', dimension: { kind: '公差つき寸法', processGroups: ['GRINDING'] } };
    const through = { ...proposal(), id: 'through', measurementLabel: '通シ', depthMode: 'THROUGH', nominalValue: decimal(0),
      dimension: { kind: '外寸', processGroups: ['GRINDING'] } };
    const v3 = { ...baselineRun(), id: 'v3', placementVersion: 'baseline-v3', proposals: [tolerance, through] };
    const v2 = { ...baselineRun(), id: 'v2', placementVersion: 'baseline-v2' };
    candidates.mockResolvedValue([v2, v3]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([
      { measurementLabel: '通シ', nominalValue: null, depthMode: 'THROUGH', markerXRatio: decimal(0.5), markerYRatio: decimal(0.5) }
    ]);
    const grinding = await service.listForEditor('target', 'GRINDING');
    expect(grinding).toMatchObject({ runId: 'v3' });
    expect(grinding.proposals.map(p => p.id)).toEqual(['tolerance']);
    candidates.mockResolvedValue([v3]);
    db.partMeasurementDrawingPlacementRun.findUnique.mockResolvedValue(run());
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([]);
    const cutting = (await service.listForEditor('target', 'CUTTING')).proposals.map(p => p.id);
    expect(cutting).not.toContain('tolerance');
    expect(cutting).not.toContain('through');
    candidates.mockResolvedValue([v3, { ...v2, id: 'v1', placementVersion: 'baseline-v1', placementFeedback: [{ processGroup: 'GRINDING' }] }]);
    expect(await service.listForEditor('target', 'GRINDING')).toMatchObject({ runId: 'v1' });
  });

  it('returns a geometric tolerance with the tolerance as its nominal and hides the one already saved nearby', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    const flat = { ...proposal(), id: 'flat', measurementLabel: '平面度', nominalValue: decimal(0), lowerLimit: decimal(0), upperLimit: decimal(0.005),
      dimension: { kind: '幾何公差' } };
    candidates.mockResolvedValue([{ ...baselineRun(), proposals: [flat] }]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([]);
    expect((await service.listForEditor('target', 'GRINDING')).proposals)
      .toMatchObject([{ id: 'flat', nominalValue: 0.005, lowerLimit: 0, upperLimit: 0.005 }]);
    db.partMeasurementTemplateItem.findMany.mockResolvedValue([
      { measurementLabel: '平面度', nominalValue: decimal(0.005), depthMode: 'MEASURED', markerXRatio: decimal(0.5), markerYRatio: decimal(0.5) }
    ]);
    expect((await service.listForEditor('target', 'GRINDING')).proposals.map(p => p.id)).not.toContain('flat');
  });

  it('keeps a decided v1 run across analysis versions and rejects only for the selected process', async () => {
    mocks.env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'] as never;
    const dimension = { kind: '外寸', rejectedProcessGroups: ['GRINDING'] };
    candidates.mockResolvedValue([
      { placementVersion: 'baseline-v2', proposals: [] },
      { ...baselineRun(), placementVersion: 'baseline-v1', analysisVersion: 'old',
        proposals: [{ ...proposal(), id: 'old', decidedAt: new Date(), dimension }] }
    ]);
    expect((await service.listForEditor('target', 'CUTTING')).proposals.map(p => p.id)).toEqual(['old']);
    db.$queryRaw.mockResolvedValue([{ id: 'old', dimension }]);
    db.partMeasurementDrawingPlacementProposal.updateMany.mockResolvedValue({ count: 0 });
    await service.recordDecisions('target', { approvedIds: [], rejectedIds: ['old'], processGroup: 'CUTTING' });
    expect(db.$queryRaw.mock.calls[0][0].join('?')).toContain('r."rankingMethod" = ?');
    expect(db.$queryRaw.mock.calls[0]).toContain('baseline');
    expect(db.partMeasurementDrawingPlacementProposal.update).toHaveBeenCalledWith({
      where: { id: 'old' }, data: { dimension: { ...dimension, rejectedProcessGroups: ['GRINDING', 'CUTTING'] }, decidedAt: expect.any(Date) }
    });
    expect(db.partMeasurementDrawingPlacementProposal.updateMany.mock.calls.at(-1)?.[0].where.run)
      .toEqual({ rankingMethod: { not: 'baseline' } });
  });
});
