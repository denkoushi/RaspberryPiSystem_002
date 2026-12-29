import { changesStream, getBoardChanges } from '../../../services/production-schedule/grinding-planning-board/board-changes.js';
import { withBoardActor, readBoardTimes } from '../../../services/production-schedule/grinding-planning-board/target-changes.js';
import {
  scheduleSourceSchema,
  pairPartNameSchema,
  pairPartCodeSchema,
  querySchema,
  sourceRevisionSchema,
  expectedUncheckedFseibans,
  laneGuardShape,
  palletNoSchema,
  testBarIdSchema,
  mountTimingBodySchema,
  processChipsBodySchema,
  overridesBodySchema,
  placementsBodySchema,
  arrivalBodySchema,
  pinsBodySchema,
  rankBodySchema,
  resourceOrderBodySchema,
  resourceOrderBulkBodySchema,
  resourceMoveBodySchema,
  processSchema,
  orderBodySchema,
  dueScopeRequestSchema,
  seibanParamSchema,
  parseFseibans
} from './grinding-planning-board.schemas.js';
import { ifNoneMatchSatisfied } from '../../../lib/http-etag.js';
import { sha256Hex } from '../../../lib/sha256.js';
import { planningBoardWriter } from './planning-board-operation.js';
import { getSameModelResourceGroupsForSite, replaceSameModelResourceGroupsForSite, kioskSameModelGroupsSchema } from '../../../services/production-schedule/same-model-resource-groups.service.js';
import { ApiError } from '../../../lib/errors.js';
import { alignPlanningBoardMountTiming, updatePlanningBoardMountTiming } from '../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js';
import { dismissPlanningBoardMountBlinks } from '../../../services/production-schedule/grinding-planning-board/mount-write.js';
import { savePlanningBoardPlacements } from '../../../services/production-schedule/grinding-planning-board/placements.js';
import { updateGrindingPlanningBoardResourceMove } from '../../../services/production-schedule/grinding-planning-board/resource-move.js';
import { getOrCreateState, readStateUncheckedFseibans, stateOrder } from '../../../services/production-schedule/grinding-planning-board/state.js';
import { splitSessakuUnitsForSeibans } from '../../../services/production-schedule/sessaku-pieces/auto-unit-split.scheduler.js';
import { prisma } from '../../../lib/prisma.js';
import { getPlanningTestBarPartCandidates, rankPlanningTestBar } from '../../../services/production-schedule/grinding-planning-board/test-bars.js';
import { registerTestBarWrites } from './grinding-planning-board-test-bars.js';
import { createPlanningPair, deletePlanningPair, getPlanningPairCandidates, getPlanningPairStatus, getPlanningPairSuggestions, readPlanningPairs } from '../../../services/production-schedule/grinding-planning-board/pairs.js';
import { alternateChangeSchema, alternateMoveSchema, alternateOrderSchema, grindingPlanningBoardDueSourceSchema, planningBoardPlantSchema } from '../../../services/production-schedule/grinding-planning-board/shared.js';
import { readGrindingPlanningBoardArrivalRevision } from '../../../services/production-schedule/grinding-planning-board/read-arrival-revision.js';
import { readScheduleSourceExcludedFseibans } from '../../../services/production-schedule/grinding-planning-board/schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes, updateGrindingPlanningBoardResourceMinutesSource, updateGrindingPlanningBoardResourcePartMinutes, resourceMinutesSourceSchema, resourcePartMinutesSchema } from '../../../services/production-schedule/grinding-planning-board-resource-minutes.service.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import { GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT, PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import type { GrindingPlanningBoardCategory, GrindingPlanningBoardProcessChipsResponse, GrindingPlanningBoardProcessChipsUnchangedResponse } from '@raspi-system/shared-types';

import { buildLeaderboardPartFooterChipLookupKey } from '../../../services/production-schedule/leaderboard/leaderboard-part-footer-chip-key.js';
import { readPlanningBoardProcessChips } from '../../../services/production-schedule/grinding-planning-board/process-chips.js';

import {
  getGrindingPlanningBoard,
  getGrindingPlanningBoardLoad,
  scheduleGrindingPlanningBoardRewarm,
  updateGrindingPlanningBoardArrival,
  updateGrindingPlanningBoardFirstProcessArrival,
  updateGrindingPlanningBoardOverrides,
  updateGrindingPlanningBoardPins,
  updateGrindingPlanningBoardRank,
  updateGrindingPlanningBoardResourceOrder,
  updateGrindingPlanningBoardResourceOrderBulk,
  updateGrindingPlanningBoardSeibanOrder,
  updateGrindingPlanningBoardSeibanChecks
} from '../../../services/production-schedule/grinding-planning-board.service.js';
import {
  getGrindingPlanningBoardDueScope,
  updateGrindingPlanningBoardDueScope
} from '../../../services/production-schedule/grinding-planning-board-due-scope.service.js';
import {
  resourceCapacityBodySchema,
  getGrindingPlanningBoardResourceCapacity,
  updateGrindingPlanningBoardResourceCapacity
} from '../../../services/production-schedule/grinding-planning-board-resource-capacity.service.js';
import { grindingPlanningBoardCategorySchema, type KioskRouteDeps } from './shared.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';

// An order of up to 20,000 bars (about 60 bytes each) does not fit Fastify's 1 MiB default.
const RESOURCE_ORDER_BODY_LIMIT = 4 * 1024 * 1024;

async function splitAfterSeibanSave(request: FastifyRequest, siteKey: string, actorClientDeviceId: string | undefined, fseibans: string[]) {
  if (!fseibans.length) return;
  try {
    // Queues a priority round; the board shows the pieces on its follow-up refetches.
    await splitSessakuUnitsForSeibans({ siteKey, fseibans, audit: { action: 'auto_unit_split', requestId: request.id, actorClientDeviceId } });
  } catch (err) {
    request.log.warn({ err, siteKey }, 'Could not queue automatic unit split after board save');
  }
}

export async function registerProductionScheduleGrindingPlanningBoardRoute(
  app: FastifyInstance,
  deps: KioskRouteDeps
): Promise<void> {
  // Any board write can change which mounted bar heads its machine; start or stop its counting now
  // so the head can be shifted right away instead of after the next scheduler minute.
  const afterBoardWrite = async (siteKey: string, result?: unknown, category?: GrindingPlanningBoardCategory) => {
    const timingChanged = await alignPlanningBoardMountTiming(siteKey);
    // The move's display rows predate alignment. A change or an uncertain result requires a fresh board.
    if (timingChanged !== false && result && typeof result === 'object' && 'completeLaneItems' in result) {
      delete result.completeLaneItems;
    }
    void scheduleGrindingPlanningBoardRewarm({ siteKey, snapshotStore: deps.leaderboardShellSnapshotStore, ...(category ? { category } : {}) });
  };
  const saveOrder = planningBoardWriter(afterBoardWrite);
  /** What a board holds, without the page. The full read and the changes read must agree on it. */
  const boardConditions = (query: z.infer<typeof querySchema>, siteKey: string) => ({
    plant: query.plant,
    scheduleSource: query.scheduleSource,
    dueSource: query.dueSource,
    siteKey,
    category: query.category,
    view: query.view,
    fseibans: parseFseibans(query.fseibans),
    completionFilter: query.completionFilter,
    includeLoad: query.includeLoad,
    // Omit false: the projection cache treats false and undefined as different settings.
    ...(query.includePieces ? { includePieces: true } : {}),
    ...(query.includeMountedSeibans ? { includeMountedSeibans: true } : {}),
    snapshotStore: deps.leaderboardShellSnapshotStore
  });
  app.post('/kiosk/production-schedule/grinding-planning-board/target-times', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async request => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const { keys } = z.object({ keys: z.array(z.string().min(1).max(5000)).max(10000) }).parse(request.body);
    return readBoardTimes(siteKey, keys, clientDevice.id);
  });
  app.post('/kiosk/production-schedule/grinding-planning-board/changes', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const query = querySchema.refine(q => q.cursor === undefined && q.pageSize === undefined &&
      q.snapshotId === undefined && q.boardFields === undefined && q.boardVersions === undefined).parse(request.query);
    const known = z.object({
      chunkVersions: z.array(z.string().max(32)).max(4096).optional(),
      fieldVersions: z.record(z.string().max(64), z.string().max(32)).refine(v => Object.keys(v).length <= 100).optional(),
      maxItems: z.number().int().min(1).max(100000).optional()
    }).parse(request.body);
    const result = await getBoardChanges(boardConditions(query, siteKey), known);
    return reply.header('Cache-Control', 'no-store').type('application/json; charset=utf-8').send(changesStream(result));
  });

  app.post('/kiosk/production-schedule/grinding-planning-board/process-chips', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request): Promise<GrindingPlanningBoardProcessChipsResponse | GrindingPlanningBoardProcessChipsUnchangedResponse> => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const { parts, version: knownVersion } = processChipsBodySchema.parse(request.body);
    const { scheduleSource } = z.object({ scheduleSource: scheduleSourceSchema }).parse(request.query);
    const reply = (chipsByPartKey: GrindingPlanningBoardProcessChipsResponse['chipsByPartKey']) => {
      if (knownVersion === undefined) return { chipsByPartKey };
      const version = sha256Hex(JSON.stringify([scheduleSource, parts, chipsByPartKey])).slice(0, 32);
      return version === knownVersion ? { unchanged: true as const, version } : { chipsByPartKey, version };
    };
    if (parts.length === 0) return reply({});
    const excluded = new Set(await readScheduleSourceExcludedFseibans(scheduleSource, [...new Set(parts.map((part) => part.fseiban))]));
    const uniqueParts = new Map(parts.filter((part) => !excluded.has(part.fseiban)).map((part) => [
      buildLeaderboardPartFooterChipLookupKey({ seibanJoinKey: part.fseiban, productNo: part.productNo, fhincd: part.fhincd }),
      part
    ]));
    if (uniqueParts.size === 0) return reply({});
    const chipsByPartKey = await readPlanningBoardProcessChips({
      parts: uniqueParts,
      locationKey: scope.deviceScopeKey,
      siteKey: scope.siteKey
    });
    return reply(chipsByPartKey ?? {});
  });

  app.get('/kiosk/production-schedule/grinding-planning-board', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const query = querySchema.parse(request.query);
    const wantsConditional = request.headers['x-planning-board-conditional'] === '1';
    const board = await getGrindingPlanningBoard({
      ...boardConditions(query, scope.siteKey),
      boardVersions: query.boardVersions === '1',
      cursor: query.cursor,
      snapshotId: query.snapshotId,
      pageSize: query.pageSize
    });
    // A client that asks for boardFields=first keeps the board-wide fields of the first page.
    const result = query.boardFields === 'first' && (query.cursor ?? 0) > 0
      ? { snapshotId: board.snapshotId, items: board.items, nextCursor: board.nextCursor,
          ...(board.boardVersions && { boardVersions: board.boardVersions }) }
      : board;
    if (!wantsConditional) return result;
    reply.header('Cache-Control', 'no-cache, no-store');
    const vary = String(reply.getHeader('Vary') ?? '').split(',').map((name) => name.trim()).filter(Boolean);
    for (const name of ['x-client-key', 'x-planning-board-conditional', 'accept-encoding']) {
      if (!vary.some((existing) => existing.toLowerCase() === name)) vary.push(name);
    }
    reply.header('Vary', vary.join(', '));
    const { snapshotId, ...page } = result;
    if (typeof snapshotId === 'string') reply.header('X-Planning-Board-Snapshot-Id', snapshotId);

    // The continuation handle and content encoding can change without changing the page.
    const conditions = { ...query };
    delete conditions.snapshotId;
    const serialized = JSON.stringify({ siteKey: scope.siteKey, conditions, page });
    const etag = `W/"pb-${sha256Hex(serialized).slice(0, 32)}"`;
    reply.header('ETag', etag);
    if (ifNoneMatchSatisfied(request.headers['if-none-match'], etag)) return reply.code(304).send();
    return result;
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/arrival-revision', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    reply.header('Cache-Control', 'no-store');
    return readGrindingPlanningBoardArrivalRevision(siteKey);
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    if (siteKey === 'shared') throw new ApiError(400, '同型機の組には工場を選択してください');
    return getSameModelResourceGroupsForSite(siteKey);
  });
  app.put('/kiosk/production-schedule/grinding-planning-board/same-model-resource-groups', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    if (siteKey === 'shared') throw new ApiError(400, '同型機の組には工場を選択してください');
    const body = kioskSameModelGroupsSchema.parse(request.body);
    return saveOrder(request, undefined, siteKey, clientDevice.id, 'same-model-resource-groups', body,
      (...args) => replaceSameModelResourceGroupsForSite(siteKey, body, ...args));
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/resource-minutes', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    return getGrindingPlanningBoardResourceMinutes({ siteKey: scope.siteKey });
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-minutes/source', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceMinutesSourceSchema.parse(request.body);
    return saveOrder(request, undefined, scope.siteKey, clientDevice.id, 'resource-minutes/source', body,
      (...args) => updateGrindingPlanningBoardResourceMinutesSource({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-minutes/value', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourcePartMinutesSchema.parse(request.body);
    return saveOrder(request, undefined, scope.siteKey, clientDevice.id, 'resource-minutes/value', body,
      (...args) => updateGrindingPlanningBoardResourcePartMinutes({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/resource-capacity', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    return getGrindingPlanningBoardResourceCapacity({ siteKey: scope.siteKey });
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-capacity', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceCapacityBodySchema.parse(request.body);
    return saveOrder(request, undefined, scope.siteKey, clientDevice.id, 'resource-capacity', body,
      (...args) => updateGrindingPlanningBoardResourceCapacity({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/load', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    // Older clients may send includePieces; load always includes pieces, so accept and ignore it.
    const query = z.object({ plant: planningBoardPlantSchema.optional(), scheduleSource: scheduleSourceSchema, category: grindingPlanningBoardCategorySchema, includePieces: z.enum(['true', 'false']).optional().transform((value) => value === 'true') }).parse(request.query);
    return getGrindingPlanningBoardLoad({ plant: query.plant, siteKey: scope.siteKey, category: query.category, scheduleSource: query.scheduleSource });
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/seiban/:fseiban/due-detail', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const params = seibanParamSchema.parse(request.params);
    const query = z.object({ dueSource: grindingPlanningBoardDueSourceSchema }).parse(request.query);
    return getGrindingPlanningBoardDueScope({ siteKey: scope.siteKey, deviceScopeKey: scope.deviceScopeKey, fseiban: params.fseiban, dueSource: query.dueSource });
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/seiban/:fseiban/due-scope', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const params = seibanParamSchema.parse(request.params);
    const body = dueScopeRequestSchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'due-scope', body,
      (...args) => updateGrindingPlanningBoardDueScope({ siteKey: scope.siteKey, fseiban: params.fseiban, request: body }, ...args));
  });

  app.get('/kiosk/production-schedule/grinding-planning-board/test-bars/part-candidates', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const query = z.union([
      z.object({ resourceCd: z.string().trim().min(1).max(20) }),
      z.object({ exactNames: z.literal('true') })
    ]).parse(request.query);
    return getPlanningTestBarPartCandidates({ siteKey: scope.siteKey, resourceCd: 'resourceCd' in query ? query.resourceCd : undefined });
  });

  const pairQuery = z.object({ plant: planningBoardPlantSchema.optional() });
  const pairsPath = '/kiosk/production-schedule/grinding-planning-board/pairs';
  app.get(pairsPath, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    return { pairs: await readPlanningPairs(siteKey) };
  });
  app.get(`${pairsPath}/candidates`, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await deps.requireClientDevice(request.headers['x-client-key']);
    return getPlanningPairCandidates(pairQuery.parse(request.query).plant);
  });
  app.get(`${pairsPath}/status`, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await deps.requireClientDevice(request.headers['x-client-key']);
    return getPlanningPairStatus(pairQuery.parse(request.query).plant);
  });
  app.get(`${pairsPath}/suggestions`, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    await deps.requireClientDevice(request.headers['x-client-key']);
    const { partCode, plant } = pairQuery.extend({ partCode: pairPartCodeSchema }).parse(request.query);
    return getPlanningPairSuggestions(partCode, plant);
  });
  const membership = z.object({ expectedMemberships: z.array(z.object({
    partCode: pairPartCodeSchema, partner: pairPartCodeSchema.nullable(), pairId: z.string().uuid().nullable()
  })).length(2) });
  app.post(pairsPath, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const pair = z.object({
      firstPartCode: pairPartCodeSchema, firstPartName: pairPartNameSchema,
      secondPartCode: pairPartCodeSchema, secondPartName: pairPartNameSchema
    }).parse(request.body);
    if (request.headers[PLANNING_BOARD_OPERATION_HEADER] === undefined) return { pair: await withBoardActor(request, clientDevice.id, 'pair/create', () => createPlanningPair(siteKey, pair)) };
    const body = { ...pair, ...membership.parse(request.body) };
    return { pair: await saveOrder(request, undefined, siteKey, clientDevice.id, 'pair/create', body,
      (...args) => createPlanningPair(siteKey, pair, args[0], body.expectedMemberships)) };
  });
  app.delete(`${pairsPath}/:id`, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    if (request.headers[PLANNING_BOARD_OPERATION_HEADER] === undefined) return withBoardActor(request, clientDevice.id, 'pair/delete', () => deletePlanningPair(siteKey, id));
    const body = membership.parse(request.body ?? {});
    return saveOrder(request, undefined, siteKey, clientDevice.id, 'pair/delete', body,
      (...args) => deletePlanningPair(siteKey, id, args[0], body.expectedMemberships));
  });

  registerTestBarWrites(app, deps, afterBoardWrite, { sourceRevisionSchema, laneGuardShape, palletNoSchema, testBarIdSchema });

  app.put('/kiosk/production-schedule/grinding-planning-board/overrides', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = overridesBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'overrides', body,
      (...args) => updateGrindingPlanningBoardOverrides({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/mount-timing', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const body = mountTimingBodySchema.parse(request.body);
    return saveOrder(request, undefined, siteKey, clientDevice.id, 'mount-timing', body,
      (...args) => args.length ? updatePlanningBoardMountTiming({ ...body, siteKey }, undefined, args[0]) : updatePlanningBoardMountTiming({ ...body, siteKey }));
  });

  app.post('/kiosk/production-schedule/grinding-planning-board/completion-blinks/dismiss', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const { items } = z.object({
      items: z.array(z.object({
        itemId: z.string().trim().min(1).max(1000),
        sourceRowId: z.string().trim().min(1).max(1000),
        expectedCreatedAt: z.string().datetime({ precision: 3 }).optional()
      }))
        .min(1).max(GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT)
    }).parse(request.body);
    const { count } = await dismissPlanningBoardMountBlinks(items);
    if (count) void scheduleGrindingPlanningBoardRewarm({ siteKey, snapshotStore: deps.leaderboardShellSnapshotStore });
    return { updatedCount: count };
  });

  for (const method of ['PUT', 'DELETE'] as const) {
    app.route({ method, url: '/kiosk/production-schedule/grinding-planning-board/arrival', config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT },
      handler: async (request) => {
        const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
        const scope = deps.resolveLocationScopeContext(clientDevice);
        const body = arrivalBodySchema.extend({ expectedManualArrivalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional() }).parse(request.body);
        return saveOrder(request, undefined, scope.siteKey, clientDevice.id, 'arrival', body,
          (...args) => updateGrindingPlanningBoardArrival({ siteKey: scope.siteKey, ...body, recorded: method === 'PUT' }, ...args));
      }
    });
  }

  app.put('/kiosk/production-schedule/grinding-planning-board/first-process-arrival', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = arrivalBodySchema.extend({ expectedFirstProcessState: z.enum(['arrived', 'excluded']).nullable().optional(), state: z.enum(['arrived', 'excluded']).nullable() }).parse(request.body);
    return saveOrder(request, undefined, scope.siteKey, clientDevice.id, 'first-process-arrival', body,
      (...args) => updateGrindingPlanningBoardFirstProcessArrival({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/pins', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = pinsBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'pins', body,
      (...args) => updateGrindingPlanningBoardPins({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/rank', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = rankBodySchema.parse(request.body);
    return saveOrder<import('@raspi-system/shared-types').GrindingPlanningBoardRankResponse>(request, reply, scope.siteKey, clientDevice.id, 'rank', body,
      (...args) => args[0] && body.itemId.startsWith('test:') ? rankPlanningTestBar({ siteKey: scope.siteKey, ...body }, args[0])
        : updateGrindingPlanningBoardRank({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-order', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceOrderBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'resource-order', body,
      (...args) => updateGrindingPlanningBoardResourceOrder({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/placements', { bodyLimit: RESOURCE_ORDER_BODY_LIMIT, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = placementsBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'placements', body,
      (...args) => savePlanningBoardPlacements({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-move', { bodyLimit: RESOURCE_ORDER_BODY_LIMIT, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceMoveBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'resource-move', body,
      (...args) => updateGrindingPlanningBoardResourceMove({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-order/bulk', { bodyLimit: RESOURCE_ORDER_BODY_LIMIT, config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceOrderBulkBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'resource-order/bulk', body,
      (...args) => updateGrindingPlanningBoardResourceOrderBulk({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/seiban-checks', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = z.object({ process: processSchema, sourceRevision: sourceRevisionSchema, expectedSeibanOrder: expectedUncheckedFseibans, expectedUncheckedFseibans,
      uncheckedFseibans: z.array(z.string().trim().min(1).max(100)),
      expectedAlternatePartKeys: z.array(z.string().max(2000)).optional(),
      alternateChange: alternateChangeSchema.optional(),
      alternateOrder: alternateOrderSchema.optional(),
      alternateMove: alternateMoveSchema.optional()
    }).refine(value => [value.alternateChange, value.alternateOrder, value.alternateMove].filter(Boolean).length <= 1).parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'seiban-checks', body, async (...args) => {
      const previousUnchecked = body.process !== 'cutting' || body.alternateChange || body.alternateOrder || body.alternateMove ? [] :
        await readStateUncheckedFseibans(await getOrCreateState(scope.siteKey, prisma, body.process), prisma);
      const result = await updateGrindingPlanningBoardSeibanChecks({ siteKey: scope.siteKey, ...body }, ...args);
      const unchecked = new Set(result.uncheckedFseibans);
      const checked = previousUnchecked.filter((fseiban) => !unchecked.has(fseiban));
      if (body.process === 'cutting' && !args[0]?.replayed) await splitAfterSeibanSave(request, scope.siteKey, clientDevice.id, checked);
      return result;
    });
  });

  app.route({
    method: ['PUT', 'POST'],
    url: '/kiosk/production-schedule/grinding-planning-board/seiban-order',
    config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT },
    handler: async (request, reply) => {
      const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
      const scope = deps.resolveLocationScopeContext(clientDevice);
      const body = orderBodySchema.parse(request.body);
      return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'seiban-order', body, async (...args) => {
        const previousOrder = new Set(body.process === 'cutting'
          ? stateOrder(await getOrCreateState(scope.siteKey, prisma, body.process)) : []);
        const params = {
          siteKey: scope.siteKey, ...body, ...(request.method === 'POST' ? { addByDueDate: true } : {})
        };
        const result = args.length ? await updateGrindingPlanningBoardSeibanOrder(params, undefined, args[0])
          : await updateGrindingPlanningBoardSeibanOrder(params);
        const added = result.seibanOrder.filter((fseiban) => !previousOrder.has(fseiban));
        if (body.process === 'cutting' && !args[0]?.replayed) await splitAfterSeibanSave(request, scope.siteKey, clientDevice.id, added);
        return result;
      });
    }
  });
}
