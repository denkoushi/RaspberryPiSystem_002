import { ifNoneMatchSatisfied } from '../../../lib/http-etag.js';
import { sha256Hex } from '../../../lib/sha256.js';
import type { BoardOperation } from '../../../services/production-schedule/grinding-planning-board/board-transaction.js';
import { boardOperation, classifyBoardError, replayOrWrite } from '../../../services/production-schedule/grinding-planning-board/operation-ledger.js';
import { getSameModelResourceGroupsForSite, replaceSameModelResourceGroupsForSite, kioskSameModelGroupsSchema } from '../../../services/production-schedule/same-model-resource-groups.service.js';
import { ApiError } from '../../../lib/errors.js';
import { alignPlanningBoardMountTiming, updatePlanningBoardMountTiming } from '../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js';
import { dismissPlanningBoardMountBlinks } from '../../../services/production-schedule/grinding-planning-board/mount-write.js';
import { updateGrindingPlanningBoardResourceMove } from '../../../services/production-schedule/grinding-planning-board/write.js';
import { getOrCreateState, readStateUncheckedFseibans, stateOrder } from '../../../services/production-schedule/grinding-planning-board/state.js';
import { splitSessakuUnitsForSeibans } from '../../../services/production-schedule/sessaku-pieces/auto-unit-split.scheduler.js';
import { prisma } from '../../../lib/prisma.js';
import { createPlanningTestBar, getPlanningTestBarPartCandidates, mutatePlanningTestBar, projectPlanningTestBar } from '../../../services/production-schedule/grinding-planning-board/test-bars.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../../services/production-schedule/constants.js';
import { createPlanningPair, deletePlanningPair, getPlanningPairCandidates, getPlanningPairStatus, getPlanningPairSuggestions, readPlanningPairs } from '../../../services/production-schedule/grinding-planning-board/pairs.js';
import { alternateChangeSchema, alternateOrderSchema, grindingPlanningBoardDueSourceSchema, planningBoardPlantSchema } from '../../../services/production-schedule/grinding-planning-board/shared.js';
import { readGrindingPlanningBoardArrivalRevision } from '../../../services/production-schedule/grinding-planning-board/read-arrival-revision.js';
import { readScheduleSourceExcludedFseibans } from '../../../services/production-schedule/grinding-planning-board/schedule-source.js';
import { getGrindingPlanningBoardResourceMinutes, updateGrindingPlanningBoardResourceMinutesSource, updateGrindingPlanningBoardResourcePartMinutes, resourceMinutesSourceSchema, resourcePartMinutesSchema } from '../../../services/production-schedule/grinding-planning-board-resource-minutes.service.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';

import { PLANNING_BOARD_OPERATION_HEADER, GRINDING_PLANNING_BOARD_BLINK_DISMISS_ITEM_LIMIT, GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT, GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES, isValidTestBarPartName, TEST_BAR_MINUTES, uniqueNonEmpty } from '@raspi-system/shared-types';
import type { GrindingPlanningBoardProcessChipsRequest, GrindingPlanningBoardProcessChipsResponse } from '@raspi-system/shared-types';

import { buildLeaderboardPartFooterChipLookupKey } from '../../../services/production-schedule/leaderboard/leaderboard-part-footer-chip-key.js';
import { buildLeaderboardFooterChipsByPartKeyForScheduleRows } from '../../../services/production-schedule/leaderboard/leaderboard-part-footer-processes.service.js';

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
import { offsetDateTimeSchema } from '../../../lib/offset-datetime-schema.js';

const scheduleSourceSchema = z.enum(GRINDING_PLANNING_BOARD_SCHEDULE_SOURCES).default('both');
const pairPartNameSchema = z.string().refine((name) => Boolean(name.trim()) && !name.includes('\u0000') && [...name].length <= 200);
const pairPartCodeSchema = pairPartNameSchema.transform((code) => code.trim());

const querySchema = z.object({
  plant: planningBoardPlantSchema.optional(),
  scheduleSource: scheduleSourceSchema,
  dueSource: grindingPlanningBoardDueSourceSchema,
  view: z.enum(['seiban', 'resource']).default('seiban'),
  category: grindingPlanningBoardCategorySchema,
  includePieces: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  includeMountedSeibans: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  includeLoad: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  fseibans: z.string().max(4000).optional(),
  cursor: z.coerce.number().int().min(0).optional(),
  snapshotId: z.string().min(1).max(200).optional(),
  pageSize: z.coerce.number().int().min(1).max(640).optional(),
  completionFilter: z.enum(['all', 'complete', 'incomplete']).default('all')
}).superRefine((value, context) => {
  if (value.snapshotId && value.cursor == null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['cursor'], message: 'snapshotId 指定時は cursor が必要です' });
  }
  if (value.cursor != null && value.cursor > 0 && !value.snapshotId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['snapshotId'], message: '続きの cursor には snapshotId が必要です' });
  }
});

const sourceRevisionSchema = z.string().min(1).max(256);
const laneCategorySchema = z.enum(['grinding', 'cutting', 'all']).optional();
const expectedUncheckedFseibans = z.array(z.string().trim().min(1).max(100)).optional();
const laneRevisionsSchema = z.record(z.string().min(1).max(20), z.string().regex(/^[0-9a-f]{64}$/)).optional();
/** Every lane-checked save accepts both, so a new save type cannot drop one. */
const laneGuardShape = { laneCategory: laneCategorySchema, laneRevisions: laneRevisionsSchema };
const mountTimeSchema = offsetDateTimeSchema;
const palletNoSchema = z.number().int().min(1).max(99);
const testBarIdSchema = z.string().uuid();
const mountTimingBodySchema = z.object({
  itemId: z.string().min(1).max(1000),
  sourceRowId: z.string().min(1).max(1000).optional(),
  expectedCountingStartedAt: mountTimeSchema,
  countingStartedAt: mountTimeSchema
}).refine(({ itemId, sourceRowId }) => itemId.startsWith('test:')
  ? sourceRowId === undefined && testBarIdSchema.safeParse(itemId.slice('test:'.length)).success
  : sourceRowId !== undefined, { path: ['itemId'] });
const testBarMinutesSchema = z.number().int().min(TEST_BAR_MINUTES.min).max(TEST_BAR_MINUTES.max);

const processChipsBodySchema: z.ZodType<GrindingPlanningBoardProcessChipsRequest> = z.object({
  parts: z.array(z.object({
    fseiban: z.string().trim().min(1).max(100),
    productNo: z.string().trim().max(100),
    fhincd: z.string().trim().min(1).max(100)
  })).max(1000)
});

const dueSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('date'), date: z.string() }),
  z.object({ kind: z.literal('offsetDays'), days: z.number().int() }),
  z.object({ kind: z.literal('restore') })
]);

const specialDueSchema = z.enum(['today', 'overnight']);

const overridesBodySchema = z.object({
  entryOrder: z.literal(true).optional(),
  dueSource: grindingPlanningBoardDueSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  items: z.array(z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional(),
    resourceCd: z.string().max(20).nullable().optional(),
    mountedResourceCd: z.string().trim().min(1).max(20).nullable().optional(),
    mountedPalletNo: palletNoSchema.nullable().optional(),
    expectedMountedResourceCd: z.string().trim().min(1).max(20).nullable().optional(),
    due: dueSchema.optional(),
    specialDue: specialDueSchema.nullable().optional(),
    entered: z.boolean().optional(),
    alternateRank: z.number().int().min(1).max(2_147_483_647).nullable().optional()
  })).min(1).max(2_000)
});

const arrivalBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  itemId: z.string().min(1).max(1000),
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional()
});

const pinsBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  sourceRevision: sourceRevisionSchema,
  items: z.array(z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional()
  })).min(1).max(2_000),
  pinned: z.boolean()
});

const rankBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  itemId: z.string().min(1).max(2_000),
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional(),
  alternateRank: z.number().int().min(1).max(2_147_483_647).nullable()
});

const resourceOrderBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  scheduleSource: scheduleSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  itemId: z.string().min(1).max(2_000),
  itemRevision: z.string().min(1).max(200),
  overrideVersion: z.number().int().min(0).optional(),
  targetItemId: z.string().min(1).max(2_000),
  targetItemRevision: z.string().min(1).max(200),
  targetOverrideVersion: z.number().int().min(0).optional(),
  placement: z.enum(['before', 'after'])
});

const resourceOrderBulkBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  scheduleSource: scheduleSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  resourceCd: z.string().trim().min(1).max(20),
  items: z.array(z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional(),
    orderPinned: z.boolean().optional()
  })).min(1).max(GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT)
}).refine((value) => new Set(value.items.map((item) => item.itemId)).size === value.items.length, { message: 'アイテムIDが重複しています' });

const resourceMoveBodySchema = z.object({
  dueSource: grindingPlanningBoardDueSourceSchema,
  scheduleSource: scheduleSourceSchema,
  sourceRevision: sourceRevisionSchema,
  ...laneGuardShape,
  move: z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional(),
    resourceCd: z.string().trim().min(1).max(20),
    expectedMountedResourceCd: z.string().trim().min(1).max(20).nullable().optional()
  }),
  items: z.array(z.object({
    itemId: z.string().min(1).max(2_000),
    itemRevision: z.string().min(1).max(200),
    overrideVersion: z.number().int().min(0).optional(),
    orderPinned: z.boolean().optional()
  })).min(1).max(GRINDING_PLANNING_BOARD_RESOURCE_ORDER_ITEM_LIMIT)
}).refine((value) => new Set(value.items.map((item) => item.itemId)).size === value.items.length &&
  value.items.some((item) => item.itemId === value.move.itemId && item.itemRevision === value.move.itemRevision && item.overrideVersion === value.move.overrideVersion),
{ message: '移動するアイテムを含む重複しない並び順を指定してください' });

const orderBodySchema = z.object({
  sourceRevision: sourceRevisionSchema, expectedUncheckedFseibans,
  fseibans: z.array(z.string().min(1).max(100))
});

const dueScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('seiban') }),
  z.object({ kind: z.literal('processing'), processingType: z.string().min(1).max(20) })
]);

const dueScopeRequestSchema = z.object({
  // The shell generation token contains the serialized read context and can
  // exceed the short sourceRevision limit used by the rank endpoints.
  sourceGenerationToken: z.string().min(1).max(16_384),
  scopeRevision: z.string().regex(/^[0-9a-f]{64}$/),
  scope: dueScopeSchema,
  dueDate: z.string().max(20),
  dueSource: grindingPlanningBoardDueSourceSchema
});

const seibanParamSchema = z.object({
  fseiban: z.string().transform((value) => value.trim()).pipe(z.string().min(1).max(20))
});

function parseFseibans(value: string | undefined): string[] | undefined {
  if (!value) return undefined;
  return uniqueNonEmpty(value.split(','));
}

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
  const afterBoardWrite = async (siteKey: string) => {
    await alignPlanningBoardMountTiming(siteKey);
    void scheduleGrindingPlanningBoardRewarm({ siteKey, snapshotStore: deps.leaderboardShellSnapshotStore });
  };
  app.post('/kiosk/production-schedule/grinding-planning-board/process-chips', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request): Promise<GrindingPlanningBoardProcessChipsResponse> => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const { parts } = processChipsBodySchema.parse(request.body);
    const { scheduleSource } = z.object({ scheduleSource: scheduleSourceSchema }).parse(request.query);
    if (parts.length === 0) return { chipsByPartKey: {} };
    const excluded = new Set(await readScheduleSourceExcludedFseibans(scheduleSource, [...new Set(parts.map((part) => part.fseiban))]));
    const uniqueParts = new Map(parts.filter((part) => !excluded.has(part.fseiban)).map((part) => [
      buildLeaderboardPartFooterChipLookupKey({ seibanJoinKey: part.fseiban, productNo: part.productNo, fhincd: part.fhincd }),
      part
    ]));
    if (uniqueParts.size === 0) return { chipsByPartKey: {} };
    const chipsByPartKey = await buildLeaderboardFooterChipsByPartKeyForScheduleRows({
      rows: [...uniqueParts].map(([id, part]) => ({
        id,
        seibanJoinKey: part.fseiban,
        rowData: { FSEIBAN: part.fseiban, ProductNo: part.productNo, FHINCD: part.fhincd }
      })),
      // These are part identities, not displayed CsvDashboardRow IDs.
      preferredDisplayRowIds: [],
      locationKey: scope.deviceScopeKey,
      siteKey: scope.siteKey
    });
    return { chipsByPartKey: chipsByPartKey ?? {} };
  });

  app.get('/kiosk/production-schedule/grinding-planning-board', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const query = querySchema.parse(request.query);
    const wantsConditional = request.headers['x-planning-board-conditional'] === '1';
    const result = await getGrindingPlanningBoard({
      plant: query.plant,
      scheduleSource: query.scheduleSource,
      dueSource: query.dueSource,
      siteKey: scope.siteKey,
      category: query.category,
      view: query.view,
      fseibans: parseFseibans(query.fseibans),
      cursor: query.cursor,
      snapshotId: query.snapshotId,
      pageSize: query.pageSize,
      completionFilter: query.completionFilter,
      includeLoad: query.includeLoad,
      ...(query.includePieces ? { includePieces: true } : {}),
      ...(query.includeMountedSeibans ? { includeMountedSeibans: true } : {}),
      snapshotStore: deps.leaderboardShellSnapshotStore
    });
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
    return replaceSameModelResourceGroupsForSite(siteKey, kioskSameModelGroupsSchema.parse(request.body));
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
    return updateGrindingPlanningBoardResourceMinutesSource({ siteKey: scope.siteKey, ...body });
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-minutes/value', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourcePartMinutesSchema.parse(request.body);
    return updateGrindingPlanningBoardResourcePartMinutes({ siteKey: scope.siteKey, ...body });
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
    return updateGrindingPlanningBoardResourceCapacity({ siteKey: scope.siteKey, ...body });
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

  app.put('/kiosk/production-schedule/grinding-planning-board/seiban/:fseiban/due-scope', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const params = seibanParamSchema.parse(request.params);
    const body = dueScopeRequestSchema.parse(request.body);
    const result = await updateGrindingPlanningBoardDueScope({ siteKey: scope.siteKey, fseiban: params.fseiban, request: body });
    await afterBoardWrite(scope.siteKey);
    return result;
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
  app.post(pairsPath, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const pair = z.object({
      firstPartCode: pairPartCodeSchema, firstPartName: pairPartNameSchema,
      secondPartCode: pairPartCodeSchema, secondPartName: pairPartNameSchema
    }).parse(request.body);
    return { pair: await createPlanningPair(siteKey, pair) };
  });
  app.delete(`${pairsPath}/:id`, { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    return deletePlanningPair(siteKey, id);
  });

  app.post('/kiosk/production-schedule/grinding-planning-board/test-bars', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = z.object({ sourceRevision: sourceRevisionSchema, ...laneGuardShape, dueSource: grindingPlanningBoardDueSourceSchema,
      resourceCd: z.string().trim().min(1).max(20), minutes: testBarMinutesSchema,
      partName: z.string().trim().refine((value) => isValidTestBarPartName(value, true)).nullable().optional(),
      afterItem: z.object({ itemId: z.string().min(1).max(2000), itemRevision: z.string().min(1).max(200), overrideVersion: z.number().int().min(0).optional() }).optional()
    }).parse(request.body);
    const result = await createPlanningTestBar({ siteKey: scope.siteKey, ...body });
    await afterBoardWrite(scope.siteKey);
    return result;
  });
  for (const operation of [
    { method: 'DELETE', suffix: '', action: 'delete' },
    { method: 'POST', suffix: '/restore', action: 'restore' },
    { method: 'PUT', suffix: '/completion', action: 'completion' },
    { method: 'PUT', suffix: '/mount', action: 'mount' },
    { method: 'PUT', suffix: '/minutes', action: 'minutes' },
    { method: 'PUT', suffix: '/name', action: 'rename' }
  ] as const) {
    app.route({ method: operation.method, url: `/kiosk/production-schedule/grinding-planning-board/test-bars/:id${operation.suffix}`,
      config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT }, handler: async (request) => {
        const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
        const scope = deps.resolveLocationScopeContext(clientDevice);
        const { id } = z.object({ id: testBarIdSchema }).parse(request.params);
        const body = z.object({ dueSource: grindingPlanningBoardDueSourceSchema, sourceRevision: sourceRevisionSchema, ...laneGuardShape, expectedVersion: z.number().int().min(1),
          partName: (operation.action === 'rename' ? z.unknown() : z.undefined()).optional(),
          intent: z.enum(['complete', 'incomplete', 'mount', 'unmount']).optional(),
          mountedPalletNo: (operation.action === 'mount' ? palletNoSchema.nullable() : z.undefined()).optional(),
          minutes: operation.action === 'minutes' ? testBarMinutesSchema : z.undefined().optional(), restoreAfterItemId: z.string().min(1).max(2000).nullable().optional() }).parse(request.body);
        const { partName, intent, ...mutation } = body;
        const action = operation.action === 'completion' ? z.enum(['complete', 'incomplete']).parse(intent)
          : operation.action === 'mount' ? z.enum(['mount', 'unmount']).parse(intent) : operation.action;
        if (action === 'rename' && (typeof partName !== 'string' || !isValidTestBarPartName(partName))) {
          throw new ApiError(400, '部品名は1〜200文字で指定してください', undefined, 'INVALID_TEST_BAR_PART_NAME');
        }
        const result = await mutatePlanningTestBar({ siteKey: scope.siteKey, id, ...mutation, action,
          ...(typeof partName === 'string' ? { partName: partName.trim() } : {}) });
        await afterBoardWrite(scope.siteKey);
        if (action === 'mount') {
          // Only the timing pass may have changed the saved bar; a later write keeps the response as saved.
          const row = await prisma.productionScheduleGrindingPlanningBoardTestBar.findFirst({
            where: { id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: scope.siteKey, version: result.testBar.version }
          }).catch(() => null);
          if (row) {
            const testBar = projectPlanningTestBar(row);
            result.testBar = testBar;
            result.testBars = result.testBars.map((bar) => bar.itemId === testBar.itemId ? testBar : bar);
          }
        }
        return result;
      }
    });
  }

  app.put('/kiosk/production-schedule/grinding-planning-board/overrides', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = overridesBodySchema.parse(request.body);
    const result = await updateGrindingPlanningBoardOverrides({ siteKey: scope.siteKey, ...body });
    await afterBoardWrite(scope.siteKey);
    return result;
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/mount-timing', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const { siteKey } = deps.resolveLocationScopeContext(clientDevice);
    return updatePlanningBoardMountTiming({ ...mountTimingBodySchema.parse(request.body), siteKey });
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
        const body = arrivalBodySchema.parse(request.body);
        return updateGrindingPlanningBoardArrival({ siteKey: scope.siteKey, ...body, recorded: method === 'PUT' });
      }
    });
  }

  app.put('/kiosk/production-schedule/grinding-planning-board/first-process-arrival', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = arrivalBodySchema.extend({ state: z.enum(['arrived', 'excluded']).nullable() }).parse(request.body);
    return updateGrindingPlanningBoardFirstProcessArrival({ siteKey: scope.siteKey, ...body });
  });

  async function saveOrder<T>(request: FastifyRequest, reply: FastifyReply, siteKey: string, device: string | undefined,
    operationType: string, body: unknown, write: (...args: [] | [BoardOperation]) => Promise<T>) {
    const header = request.headers[PLANNING_BOARD_OPERATION_HEADER];
    if (header === undefined) {
      const result = await write();
      await afterBoardWrite(siteKey);
      return result;
    }
    const op = boardOperation(header, siteKey, device, { operationType, method: request.method, routePath: request.routeOptions.url!, body: request.body }, body);
    // Skip source discovery too: the original targets may no longer exist.
    try {
      const result = await replayOrWrite(op, write);
      reply.code(op.responseStatus);
      try {
        await afterBoardWrite(siteKey);
      } catch (err) {
        request.log.warn({ err, siteKey, operationType, replayed: op.replayed }, 'Planning board post-commit alignment failed');
      }
      return result;
    } catch (error) {
      return classifyBoardError(error, op);
    }
  }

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
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'rank', body,
      (...args) => updateGrindingPlanningBoardRank({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-order', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceOrderBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'resource-order', body,
      (...args) => updateGrindingPlanningBoardResourceOrder({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-move', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceMoveBodySchema.parse(request.body);
    const result = await updateGrindingPlanningBoardResourceMove({ siteKey: scope.siteKey, ...body });
    await afterBoardWrite(scope.siteKey);
    return result;
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/resource-order/bulk', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request, reply) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = resourceOrderBulkBodySchema.parse(request.body);
    return saveOrder(request, reply, scope.siteKey, clientDevice.id, 'resource-order/bulk', body,
      (...args) => updateGrindingPlanningBoardResourceOrderBulk({ siteKey: scope.siteKey, ...body }, ...args));
  });

  app.put('/kiosk/production-schedule/grinding-planning-board/seiban-checks', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const scope = deps.resolveLocationScopeContext(clientDevice);
    const body = z.object({ sourceRevision: sourceRevisionSchema, expectedUncheckedFseibans,
      uncheckedFseibans: z.array(z.string().trim().min(1).max(100)),
      alternateChange: alternateChangeSchema.optional(),
      alternateOrder: alternateOrderSchema.optional()
    }).refine(value => !(value.alternateChange && value.alternateOrder)).parse(request.body);
    const previousUnchecked = body.alternateChange || body.alternateOrder ? [] :
      await readStateUncheckedFseibans(await getOrCreateState(scope.siteKey), prisma);
    const result = await updateGrindingPlanningBoardSeibanChecks({ siteKey: scope.siteKey, ...body });
    const unchecked = new Set(result.uncheckedFseibans);
    const checked = previousUnchecked.filter((fseiban) => !unchecked.has(fseiban));
    await splitAfterSeibanSave(request, scope.siteKey, clientDevice.id, checked);
    await afterBoardWrite(scope.siteKey);
    return result;
  });

  app.route({
    method: ['PUT', 'POST'],
    url: '/kiosk/production-schedule/grinding-planning-board/seiban-order',
    config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT },
    handler: async (request) => {
      const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
      const scope = deps.resolveLocationScopeContext(clientDevice);
      const body = orderBodySchema.parse(request.body);
      const previousOrder = new Set(stateOrder(await getOrCreateState(scope.siteKey)));
      const result = await updateGrindingPlanningBoardSeibanOrder({
        siteKey: scope.siteKey, ...body, ...(request.method === 'POST' ? { addByDueDate: true } : {})
      });
      const added = result.seibanOrder.filter((fseiban) => !previousOrder.has(fseiban));
      await splitAfterSeibanSave(request, scope.siteKey, clientDevice.id, added);
      await afterBoardWrite(scope.siteKey);
      return result;
    }
  });
}
