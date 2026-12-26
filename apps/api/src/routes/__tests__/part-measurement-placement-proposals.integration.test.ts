import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../config/env.js';
import { prisma } from '../../lib/prisma.js';
import { PartMeasurementDrawingStorage } from '../../lib/part-measurement-drawing-storage.js';
import { registerErrorHandler } from '../../plugins/error-handler.js';
import { registerPartMeasurementRoutes } from '../part-measurement/index.js';
import { createAuthHeader, createTestClientDevice, createTestUser } from './helpers.js';
import {
  encodePartMeasurementDrawingDimensionMapPayload,
  PART_MEASUREMENT_DRAWING_DIMENSION_MAP_PAYLOAD_ENCODING,
  PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION
} from '../../services/part-measurement/part-measurement-drawing-dimension-map-payload.js';
import { FINAL_NO_MATCH_METHOD, SIBLING_MATCH_VERSION } from '../../services/part-measurement/part-measurement-drawing-sibling-match.js';
import { PartMeasurementDrawingBaselinePlacementService } from '../../services/part-measurement/part-measurement-drawing-baseline-placement.service.js';
import { BASELINE_KINDS_BY_PROCESS_GROUP } from '../../services/part-measurement/part-measurement-drawing-placement-feedback.js';
import { signVisualCleanupToken } from '../../services/part-measurement/part-measurement-visual-cleanup-token.js';
import { importBaselinePlacementProposals } from '../../services/part-measurement/part-measurement-drawing-baseline-placement-import.js';
import { PartMeasurementDrawingPlacementService, getPartMeasurementDrawingPlacementService } from '../../services/part-measurement/part-measurement-drawing-placement.service.js';

// Uses the migrated CI Postgres database, like part-measurement.integration.test.ts.
// Only image storage is stubbed; fingerprinting, map decoding, transactions and auth are real.
describe('placement proposals API / Postgres', () => {
  let app: ReturnType<typeof Fastify>;
  let client: Awaited<ReturnType<typeof createTestClientDevice>>;
  let viewer: Awaited<ReturnType<typeof createTestUser>>;
  let ids: string[];
  let targetId: string;
  let sourceId: string;
  let family: string;
  let image: Buffer;
  const semanticDefault = env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED;
  const layoutDefault = env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED;
  const url = () => `/api/part-measurement/visual-templates/${targetId}/placement-proposals`;
  const fingerprint = () => createHash('sha256').update(image).digest('hex');

  async function completedMap(visualTemplateId: string, hash = fingerprint()) {
    await prisma.partMeasurementDrawingSiblingMatch.create({ data: {
      visualTemplateId, drawingImageFingerprint: hash, matchVersion: SIBLING_MATCH_VERSION,
      status: 'MATCHED', method: 'dgx-vision', siblings: [{ visualTemplateId: sourceId, confidence: 0.9 }]
    } });
    return prisma.partMeasurementDrawingDimensionMap.create({
      data: {
        visualTemplateId, drawingImageFingerprint: hash, analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION,
        status: 'COMPLETED', payloadEncoding: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_PAYLOAD_ENCODING,
        payloadCompressed: new Uint8Array(await encodePartMeasurementDrawingDimensionMapPayload({
          schemaVersion: 1, analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION,
          createdAt: new Date().toISOString(), image: { width: 2000, height: 1000 }, tiles: [],
          dimensions: [{
            text: '10±0.5', nominal: 10, upperTolerance: 0.5, lowerTolerance: -0.5, kind: 'len',
            depth: null, xRatio: 0.5, yRatio: 0.5, tileId: 'tile'
          }]
        }))
      }
    });
  }

  async function template(visualTemplateId: string, labels: string[], processGroup: 'CUTTING' | 'GRINDING' = 'CUTTING') {
    return prisma.partMeasurementTemplate.create({
      data: {
        visualTemplateId, name: family, fhincd: randomUUID(), resourceCd: 'PLACEMENT_TEST', processGroup,
        items: { create: labels.map((measurementLabel, sortOrder) => ({
          measurementLabel, sortOrder, datumSurface: 'A', measurementPoint: 'P',
          nominalValue: measurementLabel === 'missing' ? 99 : 10,
          lowerLimit: 9.5, upperLimit: 10.5, markerXRatio: 0.5, markerYRatio: 0.5
        })) }
      }
    });
  }

  beforeAll(async () => {
    client = await createTestClientDevice();
    viewer = await createTestUser('VIEWER');
    app = Fastify();
    registerErrorHandler(app);
    await app.register(registerPartMeasurementRoutes, { prefix: '/api' });
    await app.ready();
  });

  beforeEach(async () => {
    // These cases cover the position transfer; semantic transfer needs the business LLM and is unit-tested.
    env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = false;
    // Layout transfer for CUTTING is unit-tested; keep these cases on the version-per-process paths.
    env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED = false;
    ids = [randomUUID(), randomUUID()];
    [targetId, sourceId] = ids;
    family = `placement-${randomUUID()}`;
    image = Buffer.from(`drawing-${randomUUID()}`);
    vi.spyOn(PartMeasurementDrawingStorage, 'readDrawing').mockImplementation(async () => ({
      buffer: image, contentType: 'image/png'
    }));
    await prisma.partMeasurementVisualTemplate.createMany({
      data: ids.map((id, index) => {
        const name = `${index ? '足' : 'スタンド'} ${family}`;
        return { id, name, searchDigits: name.replace(/[^0-9]/g, ''), drawingImageRelativePath: `/api/storage/part-measurement-drawings/${id}.png` };
      })
    });
    await template(sourceId, ['長さ', '幅', 'missing']);
  });

  afterEach(async () => {
    env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = semanticDefault;
    env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED = layoutDefault;
    vi.restoreAllMocks();
    await prisma.partMeasurementTemplate.deleteMany({ where: { visualTemplateId: { in: ids } } });
    await prisma.partMeasurementVisualTemplate.deleteMany({ where: { id: { in: ids } } });
  });
  afterAll(async () => {
    await app?.close();
    if (client) await prisma.clientDevice.delete({ where: { id: client.id } });
    if (viewer) await prisma.user.delete({ where: { id: viewer.user.id } });
    await prisma.$disconnect();
  });

  it('requires the same user token or client key as OCR candidates, and ignores stale maps', async () => {
    await completedMap(targetId, 'stale');
    expect((await app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: url(), headers: { 'x-client-key': 'invalid' } })).statusCode).toBe(403);
    for (const headers of [createAuthHeader(viewer.token), { 'x-client-key': client.apiKey }]) {
      const response = await app.inject({ method: 'GET', url: url(), headers });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'map-pending', sourceDrawingName: null, proposals: [], unplaced: [] });
    }
    expect(await prisma.partMeasurementDrawingPlacementRun.count({ where: { visualTemplateId: targetId } })).toBe(0);
  });

  it('leaves semantic runs to the nightly backfill instead of creating them on request', async () => {
    env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = true;
    await completedMap(targetId);
    const response = await app.inject({ method: 'GET', url: url(), headers: { 'x-client-key': client.apiKey } });
    expect(response.json()).toEqual({ status: 'map-pending', sourceDrawingName: null, proposals: [], unplaced: [] });
    expect(await prisma.partMeasurementDrawingPlacementRun.count({ where: { visualTemplateId: targetId } })).toBe(0);
  });

  it('creates one versioned run under concurrent requests without creating template items', async () => {
    await completedMap(targetId);
    const requests = await Promise.all(Array.from({ length: 2 }, () => app.inject({
      method: 'GET', url: url(), headers: { 'x-client-key': client.apiKey }
    })));
    for (const response of requests) {
      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.status).toBe('ready');
      expect(body.sourceDrawingName).toContain(family);
      expect(body.proposals).toHaveLength(2);
      expect(body.proposals[0]).toMatchObject({
        measurementLabel: '長さ', measurementPoint: 'P', decimalPlaces: 6, nominalValue: 10, lowerLimit: 9.5, upperLimit: 10.5,
        depthMode: 'measured', valueKind: 'numeric', markerXRatio: 0.52, markerYRatio: 0.48, dimensionText: '10±0.5'
      });
      expect(body.unplaced).toEqual([{ id: expect.any(String), measurementLabel: 'missing', measurementPoint: 'P', decimalPlaces: 6, nominalValue: 99, lowerLimit: 9.5, upperLimit: 10.5, depthMode: 'measured', valueKind: 'numeric', reason: 'no-candidate' }]);
    }
    expect(requests[0].json()).toEqual(requests[1].json());
    expect(await prisma.partMeasurementDrawingPlacementRun.count({ where: { visualTemplateId: targetId } })).toBe(1);
    expect(await prisma.partMeasurementTemplateItem.count({ where: { template: { visualTemplateId: targetId } } })).toBe(0);
    // A changed image gets its own run rather than reusing proposals from the previous image.
    image = Buffer.from('replacement image');
    await completedMap(targetId);
    expect((await app.inject({ method: 'GET', url: url(), headers: createAuthHeader(viewer.token) })).json().status).toBe('ready');
    expect(await prisma.partMeasurementDrawingPlacementRun.count({ where: { visualTemplateId: targetId } })).toBe(2);
  });

  it('separates process runs and existing items, ignores v1 and never falls back across processes', async () => {
    await completedMap(targetId);
    await prisma.partMeasurementDrawingPlacementRun.create({ data: {
      visualTemplateId: targetId, drawingImageFingerprint: fingerprint(),
      analysisVersion: PART_MEASUREMENT_DRAWING_DIMENSION_MAP_VERSION, placementVersion: 'transfer-v1', rankingMethod: 'position'
    } });
    await template(targetId, ['長さ'], 'GRINDING');
    const headers = { 'x-client-key': client.apiKey };
    const cutting = (await app.inject({ method: 'GET', url: url(), headers })).json();
    expect(cutting.status).toBe('ready');
    expect(cutting.proposals).toHaveLength(2);
    const grinding = (await app.inject({ method: 'GET', url: `${url()}?processGroup=grinding`, headers })).json();
    expect(grinding.status).toBe('no-sibling');
    expect(grinding.proposals).toEqual([]);
    expect((await app.inject({ method: 'GET', url: `${url()}?processGroup=invalid`, headers })).statusCode).toBe(400);
    const runs = await prisma.partMeasurementDrawingPlacementRun.findMany({ where: { visualTemplateId: targetId, placementVersion: { startsWith: 'transfer-v3:' } } });
    expect(runs.map((run) => run.placementVersion).sort()).toEqual(['transfer-v3:CUTTING', 'transfer-v3:GRINDING']);
  });

  it('transfers and filters the grinding process independently of cutting', async () => {
    await completedMap(targetId);
    const source = await template(sourceId, ['長さ', '幅'], 'GRINDING');
    await template(targetId, ['長さ'], 'GRINDING');
    const headers = { 'x-client-key': client.apiKey };
    const result = (await app.inject({ method: 'GET', url: `${url()}?processGroup=grinding`, headers })).json();
    expect(result.status).toBe('ready');
    expect(result.proposals.map((row: { measurementLabel: string }) => row.measurementLabel)).toEqual(['幅']);
    const run = await prisma.partMeasurementDrawingPlacementRun.findFirstOrThrow({ where: { visualTemplateId: targetId } });
    expect(run.sourceTemplateId).toBe(source.id);
  });

  it('filters saved items, scopes decisions to the drawing and PROPOSED state, and is idempotent', async () => {
    await completedMap(targetId);
    const headers = { 'x-client-key': client.apiKey };
    const initial = (await app.inject({ method: 'GET', url: url(), headers })).json();
    await template(targetId, ['長さ']);
    const filtered = (await app.inject({ method: 'GET', url: url(), headers })).json();
    expect(filtered.proposals.map((p: { measurementLabel: string }) => p.measurementLabel)).toEqual(['幅']);
    const sourceRun = await prisma.partMeasurementDrawingPlacementRun.create({
      data: {
        visualTemplateId: sourceId, drawingImageFingerprint: 'foreign', analysisVersion: 'test', placementVersion: 'test',
        rankingMethod: 'position', proposals: { create: {
          visualTemplateId: sourceId, sourceItemId: 'foreign-item', sortOrder: 1, measurementLabel: '長さ', nominalValue: 10, candidates: []
        } }
      }, include: { proposals: true }
    });
    const payload = {
      processGroup: 'cutting',
      approvedIds: [initial.proposals[0].id, sourceRun.proposals[0].id, initial.unplaced[0].id],
      rejectedIds: [initial.proposals[1].id]
    };
    expect((await app.inject({ method: 'POST', url: `${url()}/decisions`, payload })).statusCode).toBe(401);
    const decision = await app.inject({ method: 'POST', url: `${url()}/decisions`, headers, payload });
    expect(decision.statusCode).toBe(200);
    expect(decision.json()).toEqual({ updated: 2 });
    expect((await app.inject({ method: 'POST', url: `${url()}/decisions`, headers, payload })).json()).toEqual({ updated: 0 });
    const rows = await prisma.partMeasurementDrawingPlacementProposal.findMany({ where: { visualTemplateId: targetId } });
    expect(rows.filter((row) => row.decidedAt !== null)).toHaveLength(2);
    expect(rows.find((row) => row.id === initial.proposals[1].id)?.status).toBe('REJECTED');
    expect(rows.find((row) => row.id === initial.unplaced[0].id)?.status).toBe('UNPLACED');
    expect((await prisma.partMeasurementDrawingPlacementProposal.findUniqueOrThrow({
      where: { id: sourceRun.proposals[0].id }
    })).status).toBe('PROPOSED');
    expect((await app.inject({ method: 'GET', url: url(), headers })).json().proposals).toEqual([]);
  });

  it('caches no-sibling runs and cascades proposal ownership while setting deleted sources null', async () => {
    await completedMap(targetId);
    const headers = { 'x-client-key': client.apiKey };
    await prisma.partMeasurementVisualTemplate.update({ where: { id: sourceId }, data: { isActive: false } });
    const first = await app.inject({ method: 'GET', url: url(), headers });
    expect(first.json()).toEqual({ status: 'no-sibling', sourceDrawingName: null, proposals: [], unplaced: [] });
    await prisma.partMeasurementVisualTemplate.update({ where: { id: sourceId }, data: { isActive: true } });
    expect((await app.inject({ method: 'GET', url: url(), headers })).json()).toEqual(first.json());
    image = Buffer.from('new image with sibling');
    await completedMap(targetId);
    const current = (await app.inject({ method: 'GET', url: url(), headers })).json();
    expect(current.proposals).toHaveLength(2);
    await prisma.partMeasurementVisualTemplate.delete({ where: { id: sourceId } });
    const activeRun = await prisma.partMeasurementDrawingPlacementRun.findFirstOrThrow({
      where: { visualTemplateId: targetId, drawingImageFingerprint: fingerprint() }
    });
    expect(activeRun.sourceVisualTemplateId).toBeNull();
    expect(activeRun.sourceTemplateId).not.toBeNull();
    // Source template FK uses SetNull; clean up the now-detached fixture explicitly.
    await prisma.partMeasurementTemplate.delete({ where: { id: activeRun.sourceTemplateId! } });
    await prisma.partMeasurementVisualTemplate.delete({ where: { id: targetId } });
    expect(await prisma.partMeasurementDrawingPlacementRun.count({ where: { visualTemplateId: targetId } })).toBe(0);
    expect(await prisma.partMeasurementDrawingPlacementProposal.count({ where: { visualTemplateId: targetId } })).toBe(0);
  });

  it('backfills both matched processes and a single CUTTING run for NO_MATCH', async () => {
    await completedMap(targetId);
    await template(sourceId, ['長さ'], 'GRINDING');
    const service = getPartMeasurementDrawingPlacementService();
    await service.backfill(1000);
    const runs = await prisma.partMeasurementDrawingPlacementRun.findMany({ where: { visualTemplateId: targetId } });
    expect(runs.map((run) => run.placementVersion).sort()).toEqual(['transfer-v3:CUTTING', 'transfer-v3:GRINDING']);
    image = Buffer.from('no match image');
    await completedMap(targetId);
    await prisma.partMeasurementDrawingSiblingMatch.updateMany({
      where: { visualTemplateId: targetId, drawingImageFingerprint: fingerprint() },
      data: { status: 'NO_MATCH', siblings: [], method: FINAL_NO_MATCH_METHOD }
    });
    await service.backfill(1000);
    const empty = await prisma.partMeasurementDrawingPlacementRun.findMany({
      where: { visualTemplateId: targetId, drawingImageFingerprint: fingerprint() }
    });
    expect(empty).toHaveLength(1);
    expect(empty[0]).toMatchObject({ placementVersion: 'transfer-v3:CUTTING', sourceTemplateId: null });
  });

  it('creates CUTTING layout runs on request and backfills them per process without redoing them', async () => {
    env.INSPECTION_DRAWING_LAYOUT_PLACEMENT_ENABLED = true;
    env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = true;
    await completedMap(targetId);
    const response = await app.inject({ method: 'GET', url: url(), headers: { 'x-client-key': client.apiKey } });
    expect(response.json().status).not.toBe('map-pending');
    env.INSPECTION_DRAWING_SEMANTIC_PLACEMENT_ENABLED = false;
    await template(sourceId, ['長さ'], 'GRINDING');
    const service = getPartMeasurementDrawingPlacementService();
    await service.backfill(1000);
    await service.backfill(1000);
    const runs = await prisma.partMeasurementDrawingPlacementRun.findMany({ where: { visualTemplateId: targetId } });
    expect(runs.map((run) => run.placementVersion).sort()).toEqual(['layout-v2:CUTTING', 'transfer-v3:GRINDING']);
  });

  it('retries a PENDING sibling match before an older never-visited drawing with batch limit 1', async () => {
    await completedMap(targetId);
    const pending = await prisma.partMeasurementDrawingSiblingMatch.updateMany({
      where: { visualTemplateId: targetId },
      data: { status: 'PENDING', attempts: 1, siblings: [], updatedAt: new Date(1000) }
    });
    expect(pending.count).toBe(1);
    const olderMap = await completedMap(sourceId);
    await prisma.partMeasurementDrawingDimensionMap.update({
      where: { id: olderMap.id }, data: { createdAt: new Date(0) }
    });
    await prisma.partMeasurementDrawingSiblingMatch.deleteMany({ where: { visualTemplateId: sourceId } });
    const matcher = { match: vi.fn().mockResolvedValue({ status: 'PENDING', method: null }) };
    const service = new PartMeasurementDrawingPlacementService(undefined, undefined, matcher as never);

    await service.backfill(1);

    expect(matcher.match).toHaveBeenCalledExactlyOnceWith(targetId);
  });

  it('backfills only the latest map without repeatedly selecting an older unhandled fingerprint', async () => {
    const oldMap = await completedMap(targetId, 'old-unhandled');
    await prisma.partMeasurementDrawingDimensionMap.update({ where: { id: oldMap.id }, data: { createdAt: new Date(0) } });
    await completedMap(targetId);
    const service = getPartMeasurementDrawingPlacementService();
    await service.ensureRun(targetId, { processGroup: 'CUTTING' });
    const ensure = vi.spyOn(service, 'ensureRun').mockResolvedValue({ status: 'map-pending', run: null });
    await service.backfill(1000);
    expect(ensure.mock.calls.map(([id]) => id)).not.toContain(targetId);
  });

  const baselineInput = () => ({
    version: 'baseline-v2' as const,
    drawings: [{ visualTemplateId: targetId, imageSha256: fingerprint(), proposals: [{
      sortOrder: 1, kind: '外寸', measurementLabel: '外径', reason: 'Φ10', nominalValue: 10, lowerLimit: 9.9, upperLimit: 10.1,
      markerXRatio: 0.4, markerYRatio: 0.3, anchorXRatio: 0.3, anchorYRatio: 0.35, leader: null
    }] }]
  });

  it('computes a drawing whose image was reverted to one with an older map', async () => {
    const reverted = await completedMap(targetId);
    await prisma.partMeasurementDrawingDimensionMap.update({ where: { id: reverted.id }, data: { createdAt: new Date(0) } });
    await completedMap(targetId, 'replaced-image');
    const others = await prisma.partMeasurementVisualTemplate.findMany({ where: { isActive: true, id: { not: targetId } }, select: { id: true } });
    const view = { view: 'a', roi: null, closed: true, note: '', dangling: 0, bridges: 0, ink_bad: 0, components: 1, n_main: 1, n_circles: 0 };
    const compute = vi.fn().mockResolvedValue({ proposals: [], evidence: { views: [view], outlineBoxes: [], holes: [], invalidReplies: [], brokenViews: [] } });
    const enabled = env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED;
    env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED = true;
    try {
      await prisma.partMeasurementVisualTemplate.updateMany({ where: { id: { in: others.map(({ id }) => id) } }, data: { isActive: false } });
      const service = new PartMeasurementDrawingBaselinePlacementService({ compute }, () => Date.parse('2026-01-01T06:00:00+09:00'));
      expect(await service.backfill()).toMatchObject({ created: 1, stale: 1, failed: 0 });
      expect(await service.backfill()).toMatchObject({ created: 0, stale: 1, failed: 0 });
    } finally {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_COMPUTE_ENABLED = enabled;
      await prisma.partMeasurementVisualTemplate.updateMany({ where: { id: { in: others.map(({ id }) => id) } }, data: { isActive: true } });
    }
    expect(await prisma.partMeasurementDrawingPlacementRun.findMany({
      where: { visualTemplateId: targetId, rankingMethod: 'baseline' }, select: { drawingImageFingerprint: true }
    })).toEqual([{ drawingImageFingerprint: fingerprint() }]);
  });

  it('serves precomputed baseline proposals only to allowlisted devices and saves their decisions', async () => {
    const baseline = baselineInput();
    const headers = { 'x-client-key': client.apiKey };
    const before = (await app.inject({ method: 'GET', url: url(), headers })).json();
    const dry = await importBaselinePlacementProposals(baseline, { apply: false });
    expect(dry.drawings[0].result).toBe('create');
    expect(await prisma.partMeasurementDrawingPlacementRun.count({ where: { visualTemplateId: targetId, placementVersion: 'baseline-v2' } })).toBe(0);
    await importBaselinePlacementProposals(baseline, { apply: true });
    await importBaselinePlacementProposals(baseline, { apply: true });
    expect(await prisma.partMeasurementDrawingPlacementProposal.count({ where: { visualTemplateId: targetId, run: { placementVersion: 'baseline-v2' } } })).toBe(1);
    const original = env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS;
    try {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = [];
      expect((await app.inject({ method: 'GET', url: url(), headers })).json()).toEqual(before);
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = [client.name];
      expect((await app.inject({ method: 'GET', url: url(), headers: createAuthHeader(viewer.token) })).json()).toEqual(before);
      const served = (await app.inject({ method: 'GET', url: url(), headers })).json();
      expect(served).toMatchObject({ status: 'ready', sourceDrawingName: null, unplaced: [] });
      expect(served.proposals).toEqual([expect.objectContaining({
        measurementLabel: '外径', markerXRatio: 0.4, markerYRatio: 0.3, anchorXRatio: 0.3, anchorYRatio: 0.35, dimensionText: null, markerAtRatio: true
      })]);
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'];
      expect((await app.inject({ method: 'GET', url: url(), headers: createAuthHeader(viewer.token) })).json()).toEqual(served);
      const decision = await app.inject({ method: 'POST', url: `${url()}/decisions`, headers, payload: { approvedIds: [served.proposals[0].id] } });
      expect(decision.json()).toEqual({ updated: 1 });
      const skipped = await importBaselinePlacementProposals(baseline, { apply: true });
      expect(skipped.drawings[0]).toMatchObject({ result: 'skipped', reason: 'has-decided-proposals' });
      const otherVersion = await importBaselinePlacementProposals({ ...baseline, version: 'baseline-v1' }, { apply: true });
      expect(otherVersion.drawings[0]).toMatchObject({ result: 'skipped', reason: 'has-decided-proposals' });
    } finally {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = original;
    }
  });

  describe('process-specific placement feedback', () => {
    const original = env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS;
    const history = prisma.partMeasurementDrawingPlacementFeedback;
    const headers = () => ({ 'x-client-key': client.apiKey });
    const templates = '/api/part-measurement/templates';
    const drawings = '/api/part-measurement/inspection-drawing';
    const groups = drawings + '/template-groups';
    const revise = (id: string) => drawings + '/templates/' + id + '/revise';
    const post = async (path: string, payload: object, expected = 200) => {
      const response = await app.inject({ method: 'POST', url: path, headers: headers(), payload });
      expect(response.statusCode, response.body).toBe(expected);
      return response.json();
    };
    const list = async (processGroup = 'cutting') => {
      const response = await app.inject({ method: 'GET', url: url() + '?processGroup=' + processGroup, headers: headers() });
      expect(response.statusCode).toBe(200);
      return response.json<{ runId: string; proposals: { id: string }[] }>();
    };
    const save = (runId: string) => ({
      visualTemplateId: targetId, name: family,
      placementFeedback: { runId, processGroup: 'cutting', saveId: randomUUID() }
    });
    const create = (runId: string) => ({
      ...save(runId), fhincd: targetId, processGroup: 'cutting', resourceCd: 'TEST-A', failIfActiveExists: true
    });
    const point = (sortOrder: number, proposalId?: string) => ({
      sortOrder, datumSurface: 'A', measurementPoint: 'B', measurementLabel: '外径', displayMarker: String(sortOrder + 1),
      nominalValue: 10, lowerLimit: 9.9, upperLimit: 10.1, markerXRatio: 0.4, markerYRatio: 0.3,
      placementOrigin: { pointKey: randomUUID(), proposalId }
    });
    const open = async (runId: string, proposals: { id: string }[]) => {
      await post(url() + '/decisions', {
        runId, processGroup: 'cutting', events: [
          { eventKey: randomUUID(), action: 'OPENED' },
          ...proposals.map(({ id }) => ({ eventKey: randomUUID(), action: 'SHOWN', proposalId: id }))
        ]
      });
    };
    const totals = async (runId: string) => {
      const sql = await readFile(new URL('../../../../../scripts/part-measurement/placement-feedback.sql', import.meta.url), 'utf8');
      const sqlKinds = sql.match(/"measurementLabel" IN \(([^)]*)\)/)?.[1]?.split(',').map(kind => kind.trim().replaceAll("'", ''));
      expect(new Set(sqlKinds)).toEqual(new Set(Object.values(BASELINE_KINDS_BY_PROCESS_GROUP).flat()));
      type Row = { processGroup: string; details: { runId: string }[] } & Record<string, unknown>;
      const rows = await prisma.$queryRawUnsafe<Row[]>(sql);
      const cutting = rows.filter(row => row.processGroup === 'CUTTING' && row.details.some(d => d.runId === runId));
      expect(cutting.length).toBeGreaterThan(0);
      return Object.fromEntries(['shown', 'unchanged', 'moved', 'untouched', 'removed', 'added', 'discarded']
        .map(key => [key, cutting.reduce((sum, row) => sum + Number(row[key]), 0)]));
    };

    beforeEach(() => {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = [client.name];
    });
    afterEach(async () => {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = original;
      await history.deleteMany({ where: { run: { visualTemplateId: targetId } } });
      await prisma.partMeasurementTemplate.deleteMany({ where: { visualTemplateId: targetId } });
      await prisma.partMeasurementTemplateSiblingGroup.deleteMany({ where: { fhincd: targetId.toUpperCase() } });
    });

    it('deduplicates events, retains discarded proposals across upgrades and separates rejection by process', async () => {
      const old = { ...baselineInput(), version: 'baseline-v1' as const };
      await importBaselinePlacementProposals(old, { apply: true });
      const { runId, proposals } = await list();
      const proposalId = proposals[0].id;
      expect(await history.count({ where: { runId } })).toBe(0);
      await open(runId, proposals);
      const discard = {
        eventKey: randomUUID(), action: 'DISCARDED_BEFORE_SAVE', pointKey: randomUUID(), proposalId,
        xRatio: 0.4, yRatio: 0.3
      };
      const payload = { runId, processGroup: 'cutting', events: [discard] };
      const path = url() + '/decisions';
      await post(path, payload);
      await post(path, payload);
      await post(path, { ...payload, events: [{ ...discard, xRatio: 0.5 }] }, 409);
      expect(await history.count({ where: { runId, action: 'DISCARDED_BEFORE_SAVE' } })).toBe(1);
      expect(await totals(runId)).toMatchObject({ discarded: 1, removed: 0, unchanged: 0, untouched: 0 });
      expect((await importBaselinePlacementProposals(old, { apply: true })).drawings[0].reason).toBe('has-decided-proposals');
      await importBaselinePlacementProposals(baselineInput(), { apply: true });
      expect(await list()).toMatchObject({ runId, proposals: [{ id: proposalId }] });
      await post(path, { runId, processGroup: 'grinding', events: [{ eventKey: randomUUID(), action: 'REJECTED', proposalId }] });
      expect((await list('grinding')).proposals).toEqual([]);
      expect((await list()).proposals).toHaveLength(1);
    });

    it('prefers a new version over a merely opened and shown run', async () => {
      await importBaselinePlacementProposals({ ...baselineInput(), version: 'baseline-v1' }, { apply: true });
      const { runId, proposals } = await list();
      await open(runId, proposals);
      await importBaselinePlacementProposals(baselineInput(), { apply: true });
      expect((await list()).runId).not.toBe(runId);
    });

    it('retains a zero-proposal run with a saved manual point, even across an upgrade', async () => {
      const old = { ...baselineInput(), version: 'baseline-v1' as const };
      old.drawings[0].proposals = [];
      await importBaselinePlacementProposals(old, { apply: true });
      const { runId, proposals } = await list();
      expect(runId).toEqual(expect.any(String));
      expect(proposals).toEqual([]);
      await open(runId, []);
      expect(await totals(runId)).toMatchObject({ shown: 0, added: 0 });
      await post(templates, { ...create(runId), items: [point(0)] });
      expect(await totals(runId)).toMatchObject({ shown: 0, added: 1 });
      expect((await importBaselinePlacementProposals(old, { apply: true })).drawings[0].reason).toBe('has-decided-proposals');
      await importBaselinePlacementProposals(baselineInput(), { apply: true });
      expect((await list()).runId).toBe(runId);
    });

    it('links identical labels by item ID, keeps edits, and counts removal only after revision', async () => {
      const input = baselineInput();
      const rows = input.drawings[0].proposals;
      rows.push({ ...rows[0], sortOrder: 2 }, { ...rows[0], sortOrder: 3 });
      await importBaselinePlacementProposals(input, { apply: true });
      const { runId, proposals } = await list();
      await open(runId, proposals);
      const a = point(0, proposals[0].id);
      const b = { ...point(1, proposals[1].id), markerXRatio: 0.40000001 };
      const d = point(2);
      const payload = { ...create(runId), items: [b, a] };
      const { template: first } = await post(templates, payload);
      expect((await post(templates, payload)).template.id).toBe(first.id);
      await post(templates, { ...payload, name: 'Changed' }, 409);
      const get = await app.inject({ method: 'GET', url: drawings + '/templates/' + first.id, headers: headers() });
      const fetched = get.json().template;
      expect(fetched.runId).toBe(runId);
      for (const item of fetched.items) {
        const expected = item.sortOrder === 0 ? a : b;
        expect(item.placementOrigin).toEqual(expected.placementOrigin);
        expect(await history.findFirstOrThrow({ where: { itemId: item.id, action: 'SAVED' } }))
          .toMatchObject({ ...expected.placementOrigin, templateId: first.id });
      }
      const changed = { ...b, measurementLabel: 'Edited', nominalValue: 10.05 };
      await post(revise(first.id), {
        ...save(runId), items: [{ ...a, placementOrigin: { ...a.placementOrigin, proposalId: proposals[2].id } }]
      }, 400);
      const revision = { ...save(runId), items: [a, changed, d] };
      const { template: second } = await post(revise(first.id), revision);
      expect((await post(revise(first.id), revision)).template.id).toBe(second.id);
      await post(url() + '/decisions', {
        runId, processGroup: 'grinding',
        events: [{ action: 'REJECTED', eventKey: randomUUID(), proposalId: proposals[0].id }]
      });
      expect(await totals(runId)).toMatchObject({ shown: 3, unchanged: 1, moved: 1, untouched: 1, added: 1, removed: 0 });
      // An older screen can reject a proposal globally after its point was saved; that must not block saving.
      await post(url() + '/decisions', { approvedIds: [], rejectedIds: [proposals[0].id] });
      const { template: third } = await post(revise(second.id), { ...save(runId), items: [a, d] });
      expect(await totals(runId)).toMatchObject({ unchanged: 1, moved: 0, untouched: 1, added: 1, removed: 1 });
      const where = { runId, ...b.placementOrigin };
      expect(await history.count({ where: { ...where, action: 'SAVED' } })).toBe(2);
      expect(await history.count({ where: { ...where, action: 'REMOVED', templateId: third.id } })).toBe(1);
      expect(await history.count({ where: { runId, action: 'VERSION_SAVED' } })).toBe(3);
      const { placementOrigin: _origin, ...legacy } = a;
      const result = await post(revise(third.id), { name: family, items: [legacy], visualTemplateId: targetId });
      expect(result.template).not.toHaveProperty('runId');
      expect(result.template.items[0]).not.toHaveProperty('placementOrigin');
      expect(await history.count({ where: { runId, action: 'REMOVED' } })).toBe(1);
    });

    it('persists group copies against distinct items, counting the work once through individual revision', async () => {
      await importBaselinePlacementProposals(baselineInput(), { apply: true });
      const { runId, proposals } = await list();
      await open(runId, proposals);
      const a = point(0, proposals[0].id);
      const d = point(1);
      const payload = { ...save(runId), fhincd: targetId, processGroup: 'cutting', resourceCds: ['A', 'B'], items: [a, d] };
      const result = await post(groups, payload);
      expect((await post(groups, payload)).group.id).toBe(result.group.id);
      const path = groups + '/' + result.group.id + '/revise';
      const revision = { ...save(runId), items: [a, d] };
      const updated = await post(path, revision);
      expect((await post(path, revision)).templates).toHaveLength(2);
      const saved = await history.findMany({ where: { runId, action: 'SAVED' }, include: { item: true } });
      expect(new Set(saved.map(row => row.itemId)).size).toBe(8);
      for (const row of saved) expect(row.item?.templateId).toBe(row.templateId);
      await post(revise(updated.templates[0].id), { ...save(runId), items: [d], detachFromSiblingGroup: true });
      expect(await totals(runId)).toMatchObject({ unchanged: 1, removed: 0, added: 1 });
    });

    it('revises a group after a resource was added, and refuses a retry based on a replaced version', async () => {
      await importBaselinePlacementProposals(baselineInput(), { apply: true });
      const { runId, proposals } = await list();
      await open(runId, proposals);
      const items = [point(0, proposals[0].id), point(1)];
      const { group, templates: created } = await post(groups, {
        ...save(runId), fhincd: targetId, processGroup: 'cutting', resourceCds: ['B', 'C'], items
      });
      // 'A' sorts first, so the member without records is revised before the ones that have them.
      await post(groups + '/' + group.id + '/resources', { resourceCds: ['A'], sourceTemplateId: created[0].id });
      const path = groups + '/' + group.id + '/revise';
      const revision = { ...save(runId), items, sourceTemplateId: created[0].id };
      const revised = await post(path, revision);
      expect(revised.templates).toHaveLength(3);
      for (const { id } of revised.templates) {
        expect(await history.count({ where: { templateId: id, action: 'SAVED' } })).toBe(2);
      }
      expect(await totals(runId)).toMatchObject({ unchanged: 1, removed: 0, added: 1 });
      expect((await post(path, revision)).templates).toHaveLength(3);
      await post(path, { ...save(runId), items: [items[1]], sourceTemplateId: created[0].id }, 409);
      expect(await prisma.partMeasurementTemplate.count({ where: { siblingGroupId: group.id, isActive: true, version: 2 } })).toBe(3);
      // Points of an unrelated template stay refused.
      await post(templates, { ...create(runId), resourceCd: 'OTHER', items: [items[0]] }, 400);
    });

    it('accepts the first events of a drawing with 300 proposals and lets the unused drawing be deleted', async () => {
      const input = baselineInput();
      const [row] = input.drawings[0].proposals;
      input.drawings[0].proposals = Array.from({ length: 300 }, (_, sortOrder) => ({ ...row, sortOrder }));
      await importBaselinePlacementProposals(input, { apply: true });
      const { runId, proposals } = await list();
      expect(proposals).toHaveLength(300);
      await open(runId, proposals);
      expect(await history.count({ where: { runId } })).toBe(301);
      const remove = await app.inject({
        method: 'DELETE', url: '/api/part-measurement/visual-templates/' + targetId,
        headers: { ...headers(), 'x-visual-cleanup-token': signVisualCleanupToken(targetId) }
      });
      expect(remove.statusCode, remove.body).toBeLessThan(300);
      expect(await prisma.partMeasurementVisualTemplate.count({ where: { id: targetId } })).toBe(0);
    });

    it('accepts feedback only for the processGroups of a proposal', async () => {
      const base = baselineInput();
      const input: Parameters<typeof importBaselinePlacementProposals>[0] = {
        ...base,
        drawings: [{ ...base.drawings[0], proposals: [
          { ...base.drawings[0].proposals[0], kind: '公差つき寸法', processGroups: ['GRINDING'] }
        ] }]
      };
      await importBaselinePlacementProposals(input, { apply: true });
      const { runId, proposals } = await list('grinding');
      const shown = () => ({ eventKey: randomUUID(), action: 'SHOWN', proposalId: proposals[0].id });
      await post(url() + '/decisions', { runId, processGroup: 'grinding', events: [shown()] });
      await post(url() + '/decisions', { runId, processGroup: 'cutting', events: [shown()] }, 400);
    });

    it('rejects invalid and unauthorized feedback and rolls back bad links', async () => {
      const input = baselineInput();
      input.drawings[0].proposals[0].kind = 'ピッチ';
      await importBaselinePlacementProposals(input, { apply: true });
      const { runId, proposals } = await list();
      const proposalId = proposals[0].id;
      const event = { eventKey: randomUUID(), proposalId, action: 'REJECTED' };
      const path = url() + '/decisions';
      await post(path, { runId, processGroup: 'grinding', events: [event] }, 400);
      await post(path, { runId, processGroup: 'cutting', events: [{
        ...event, action: 'DISCARDED_BEFORE_SAVE', pointKey: randomUUID(), xRatio: 1.1, yRatio: 0
      }] }, 400);
      const item = point(0, proposalId);
      await post(templates, { ...create(runId), items: [item, point(1, proposalId)] }, 400);
      await post(templates, { ...create(runId), items: [item], visualTemplateId: sourceId }, 400);
      await post(templates, { ...create(runId), items: [item], processGroup: 'grinding' }, 400);
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = [];
      await post(templates, { ...create(runId), items: [item] }, 403);
      expect(await history.count({ where: { runId } })).toBe(0);
      expect(await prisma.partMeasurementTemplate.count({ where: { fhincd: targetId.toUpperCase() } })).toBe(0);
    });
  });

  describe('baseline rejection by process', () => {
    const original = env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS;
    const headers = () => ({ 'x-client-key': client.apiKey });
    const list = async (processGroup: 'cutting' | 'grinding') => {
      const response = await app.inject({ method: 'GET', url: `${url()}?processGroup=${processGroup}`, headers: headers() });
      expect(response.statusCode).toBe(200);
      return response.json().proposals;
    };
    const decide = async (payload: { approvedIds?: string[]; rejectedIds?: string[]; processGroup?: 'cutting' | 'grinding' }) => {
      const response = await app.inject({ method: 'POST', url: `${url()}/decisions`, headers: headers(), payload });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ updated: 1 });
    };

    beforeEach(async () => {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = ['*'];
      const imported = await importBaselinePlacementProposals(baselineInput(), { apply: true });
      expect(imported.created).toBe(1);
    });

    afterEach(() => {
      env.INSPECTION_DRAWING_BASELINE_PLACEMENT_CLIENTS = original;
    });

    it('hides a grinding rejection only in grinding and preserves the baseline during reimport', async () => {
      const [row] = await list('grinding');
      expect(await list('cutting')).toEqual([row]);

      await decide({ rejectedIds: [row.id], processGroup: 'grinding' });
      await decide({ rejectedIds: [row.id], processGroup: 'grinding' });

      expect(await list('grinding')).toEqual([]);
      expect(await list('cutting')).toEqual([row]);
      expect(await prisma.partMeasurementDrawingPlacementProposal.findUniqueOrThrow({ where: { id: row.id } }))
        .toMatchObject({
          status: 'PROPOSED', decidedAt: expect.any(Date),
          dimension: { kind: '外寸', reason: 'Φ10', xRatio: 0.3, yRatio: 0.35, leader: null, rejectedProcessGroups: ['GRINDING'] }
        });
      const imported = await importBaselinePlacementProposals(baselineInput(), { apply: true });
      expect(imported.drawings[0]).toMatchObject({ result: 'skipped', reason: 'has-decided-proposals' });
    });

    it('hides a cutting rejection after the same baseline proposal was approved in grinding', async () => {
      const [row] = await list('grinding');
      const saved = await template(targetId, ['外径'], 'GRINDING');
      await prisma.partMeasurementTemplateItem.updateMany({
        where: { templateId: saved.id },
        data: { markerXRatio: row.markerXRatio, markerYRatio: row.markerYRatio }
      });
      await decide({ approvedIds: [row.id] });
      expect(await list('cutting')).toEqual([row]);

      await decide({ rejectedIds: [row.id], processGroup: 'cutting' });

      expect(await list('cutting')).toEqual([]);
      expect(await list('grinding')).toEqual([]);
      expect(await prisma.partMeasurementDrawingPlacementProposal.findUniqueOrThrow({ where: { id: row.id } }))
        .toMatchObject({ status: 'APPROVED', dimension: { rejectedProcessGroups: ['CUTTING'] } });
    });

    it('keeps a rejection without a process group global', async () => {
      const [row] = await list('grinding');
      expect(await list('cutting')).toEqual([row]);

      await decide({ rejectedIds: [row.id] });

      expect(await list('grinding')).toEqual([]);
      expect(await list('cutting')).toEqual([]);
      expect(await prisma.partMeasurementDrawingPlacementProposal.findUniqueOrThrow({ where: { id: row.id } }))
        .toMatchObject({ status: 'REJECTED' });
    });
  });
});
