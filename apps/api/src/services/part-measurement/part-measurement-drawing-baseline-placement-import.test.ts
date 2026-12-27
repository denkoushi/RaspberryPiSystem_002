import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  prisma: {
    partMeasurementDrawingBaselineFailure: { updateMany: vi.fn() },
    partMeasurementVisualTemplate: { findFirst: vi.fn() },
    partMeasurementDrawingPlacementRun: { findMany: vi.fn(), create: vi.fn() },
    partMeasurementDrawingPlacementProposal: { count: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn()
  }
}));
vi.mock('../../lib/prisma.js', () => ({ prisma: mocks.prisma }));
vi.mock('./part-measurement-drawing-ocr.service.js', () => ({ getPartMeasurementDrawingOcrService: () => ({ getCurrentFingerprint: vi.fn() }) }));

import {
  baselinePlacementImportSchema,
  importBaselinePlacementProposals,
  type BaselinePlacementImport
} from './part-measurement-drawing-baseline-placement-import.js';

const db = mocks.prisma;
const proposal = (sortOrder: number, overrides = {}) => ({
  sortOrder, kind: 'dia', measurementLabel: '外径', reason: 'Φ12.5', nominalValue: 12.5, lowerLimit: null, upperLimit: 12.52,
  markerXRatio: 0.4, markerYRatio: 0.3, anchorXRatio: 0.3, anchorYRatio: 0.35, leader: null as [number, number] | null, ...overrides
});
const input = (sha = 'hash-a'): BaselinePlacementImport => ({
  version: 'baseline-v1',
  drawings: [{ visualTemplateId: 'vt-1', imageSha256: sha, proposals: [proposal(1), proposal(2, { leader: [0.1, 0.2], nominalValue: 8, upperLimit: null })] }]
});
const getFingerprint = async () => 'hash-a';

beforeEach(() => {
  vi.resetAllMocks();
  db.partMeasurementVisualTemplate.findFirst.mockResolvedValue({ id: 'vt-1' });
  db.partMeasurementDrawingPlacementRun.findMany.mockResolvedValue([]);
  db.$queryRaw.mockResolvedValue([{}]);
  db.partMeasurementDrawingPlacementRun.create.mockResolvedValue({ id: 'run-1' });
  db.partMeasurementDrawingPlacementProposal.count.mockResolvedValue(0);
  db.$transaction.mockImplementation(async (callback) => callback(db));
});

describe('importBaselinePlacementProposals', () => {
  it('dry-run reports counts and writes nothing', async () => {
    const summary = await importBaselinePlacementProposals(input(), { apply: false, getFingerprint });
    expect(summary).toMatchObject({ apply: false, created: 1, replaced: 0, skipped: 0,
      drawings: [{ visualTemplateId: 'vt-1', proposals: 2, result: 'create' }] });
    expect(db.$transaction).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementProposal.createMany).not.toHaveBeenCalled();
  });

  it('apply creates the baseline run and inserts its proposals in one transaction', async () => {
    const summary = await importBaselinePlacementProposals(input(), { apply: true, getFingerprint });
    expect(summary).toMatchObject({ created: 1, skipped: 0 });
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.partMeasurementDrawingPlacementRun.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        visualTemplateId: 'vt-1', drawingImageFingerprint: 'hash-a', placementVersion: 'baseline-v1', rankingMethod: 'baseline',
        sourceVisualTemplateId: null, sourceTemplateId: null, proposalCount: 2
      })
    }));
    expect(db.partMeasurementDrawingPlacementProposal.deleteMany).not.toHaveBeenCalled();
    const { data } = db.partMeasurementDrawingPlacementProposal.createMany.mock.calls[0][0];
    expect(data).toHaveLength(2);
    expect(data[0]).toMatchObject({
      runId: 'run-1', visualTemplateId: 'vt-1', sourceItemId: 'baseline-v1:1', status: 'PROPOSED', measurementPoint: null,
      decimalPlaces: 3, depthMode: 'MEASURED', valueKind: 'NUMERIC', markerXRatio: 0.4, markerYRatio: 0.3, candidates: [],
      dimension: { reason: 'Φ12.5', xRatio: 0.3, yRatio: 0.35, kind: 'dia', leader: null }
    });
    expect(data[1]).toMatchObject({ sourceItemId: 'baseline-v1:2', decimalPlaces: 3, dimension: { leader: [0.1, 0.2] } });
  });

  it.each([true, false])('leaves undecided runs intact (apply=%s)', async (apply) => {
    db.partMeasurementDrawingPlacementRun.findMany.mockResolvedValue([{ placementVersion: 'baseline-v1', proposals: [] }]);
    const summary = await importBaselinePlacementProposals(input(), { apply, getFingerprint });
    expect(summary.drawings[0]).toMatchObject({ result: 'skipped', reason: 'already-exists' });
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementProposal.deleteMany).not.toHaveBeenCalled();
  });

  it('adds the requested version beside an undecided run of another version', async () => {
    db.partMeasurementDrawingPlacementRun.findMany.mockResolvedValue([{ placementVersion: 'baseline-v1', proposals: [] }]);
    await importBaselinePlacementProposals({ ...input(), version: 'baseline-v2' }, { apply: true, getFingerprint });
    expect(db.partMeasurementDrawingPlacementRun.create.mock.calls[0][0].data.placementVersion).toBe('baseline-v2');
  });

  it('skips a drawing whose current fingerprint differs', async () => {
    const summary = await importBaselinePlacementProposals(input('other'), { apply: true, getFingerprint });
    expect(summary.drawings[0]).toMatchObject({ result: 'skipped', reason: 'fingerprint-mismatch' });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('skips missing or inactive templates', async () => {
    db.partMeasurementVisualTemplate.findFirst.mockResolvedValue(null);
    const summary = await importBaselinePlacementProposals(input(), { apply: true, getFingerprint });
    expect(summary.drawings[0]).toMatchObject({ result: 'skipped', reason: 'template-missing-or-inactive' });
  });

  it('does not overwrite a run that has decided proposals (apply and dry-run)', async () => {
    db.partMeasurementDrawingPlacementRun.findMany.mockResolvedValue([{ placementVersion: 'baseline-v0', proposals: [{ id: 'p' }] }]);
    db.partMeasurementDrawingPlacementProposal.count.mockResolvedValue(1);
    const dry = await importBaselinePlacementProposals(input(), { apply: false, getFingerprint });
    expect(dry.drawings[0]).toMatchObject({ result: 'skipped', reason: 'has-decided-proposals' });
    const applied = await importBaselinePlacementProposals(input(), { apply: true, getFingerprint });
    expect(applied.drawings[0]).toMatchObject({ result: 'skipped', reason: 'has-decided-proposals' });
    expect(db.partMeasurementDrawingPlacementRun.create).not.toHaveBeenCalled();
    expect(db.partMeasurementDrawingPlacementProposal.deleteMany).not.toHaveBeenCalled();
  });
});

describe('baselinePlacementImportSchema duplicates', () => {
  it('rejects a duplicate sortOrder within one drawing', () => {
    const value = { version: 'baseline-v1', drawings: [{ visualTemplateId: 'vt-1', imageSha256: 'h', proposals: [proposal(1), proposal(1)] }] };
    expect(baselinePlacementImportSchema.safeParse(value).success).toBe(false);
  });

  it('rejects a duplicate visualTemplateId across drawings', () => {
    const drawing = { visualTemplateId: 'vt-1', imageSha256: 'h', proposals: [proposal(1)] };
    const result = baselinePlacementImportSchema.safeParse({ version: 'baseline-v1', drawings: [drawing, drawing] });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('duplicate visualTemplateId');
  });

  it('accepts the same sortOrder in different drawings', () => {
    const value = { version: 'baseline-v1', drawings: [
      { visualTemplateId: 'vt-1', imageSha256: 'h', proposals: [proposal(1)] },
      { visualTemplateId: 'vt-2', imageSha256: 'h', proposals: [proposal(1)] }
    ] };
    expect(baselinePlacementImportSchema.safeParse(value).success).toBe(true);
  });
});

describe('per-proposal process groups and through holes', () => {
  const through = (overrides = {}) => proposal(1, {
    depthMode: 'through', processGroups: ['GRINDING'], nominalValue: 0, lowerLimit: 0, upperLimit: 0, ...overrides
  });
  const value = (item: object, version = 'baseline-v3') =>
    ({ version, drawings: [{ visualTemplateId: 'vt-1', imageSha256: 'hash-a', proposals: [item] }] });

  it('stores THROUGH and processGroups, and keeps the shape of a proposal without them', async () => {
    await importBaselinePlacementProposals(baselinePlacementImportSchema.parse(value(through({ calloutTip: [0, 0.6] }))), { apply: true, getFingerprint });
    await importBaselinePlacementProposals(input(), { apply: true, getFingerprint });
    const [[{ data: withFields }], [{ data: without }]] = db.partMeasurementDrawingPlacementProposal.createMany.mock.calls;
    expect(withFields[0]).toMatchObject({ sourceItemId: 'baseline-v3:1', depthMode: 'THROUGH', dimension: { processGroups: ['GRINDING'], calloutTip: [0, 0.6] } });
    expect(without[0].depthMode).toBe('MEASURED');
    expect(without[0].dimension).not.toHaveProperty('processGroups');
    expect(without[0].dimension).not.toHaveProperty('calloutTip');
  });

  it.each([
    ['unknown field', value(through({ extra: 1 }))],
    ['non-zero through', value(through({ upperLimit: 1 }))],
    ['null through limit', value(through({ lowerLimit: null }))],
    ['duplicate process group', value(through({ processGroups: ['GRINDING', 'GRINDING'] }))],
    ['callout tip out of range', value(through({ calloutTip: [1.2, 0.5] }))],
    ['callout tip with one element', value(through({ calloutTip: [0.5] }))],
    ['version zero', value(through(), 'baseline-v0')],
    ['version shape', value(through(), 'baseline-3')]
  ])('rejects %s', (_name, invalid) => {
    expect(baselinePlacementImportSchema.safeParse(invalid).success).toBe(false);
  });
});

describe('importBaselinePlacementProposals apply failures', () => {
  it('records apply-error for a failing drawing and continues with the next one', async () => {
    const two: BaselinePlacementImport = {
      version: 'baseline-v1',
      drawings: [
        { visualTemplateId: 'vt-1', imageSha256: 'hash-a', proposals: [proposal(1)] },
        { visualTemplateId: 'vt-2', imageSha256: 'hash-a', proposals: [proposal(1)] }
      ]
    };
    db.partMeasurementVisualTemplate.findFirst.mockImplementation(async ({ where }) => ({ id: where.id }));
    db.$transaction.mockRejectedValueOnce(new Error('secret detail')).mockImplementation(async (callback) => callback(db));
    const summary = await importBaselinePlacementProposals(two, { apply: true, getFingerprint });
    expect(summary.drawings).toEqual([
      { visualTemplateId: 'vt-1', proposals: 1, result: 'failed', reason: 'apply-error' },
      { visualTemplateId: 'vt-2', proposals: 1, result: 'create' }
    ]);
    expect(summary).toMatchObject({ created: 1, failed: 1, skipped: 0 });
  });
});
