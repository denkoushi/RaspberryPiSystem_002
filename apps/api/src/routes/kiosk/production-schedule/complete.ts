import { withBoardActor } from '../../../services/production-schedule/grinding-planning-board/target-changes.js';
import { PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import { z } from 'zod';
import { boardTransaction, type BoardOperation } from '../../../services/production-schedule/grinding-planning-board/board-transaction.js';
import { boardOperation, classifyBoardError, replayOrWrite } from '../../../services/production-schedule/grinding-planning-board/operation-ledger.js';
import { savedPlanningLaneRevisions, planningBarResource } from '../../../services/production-schedule/grinding-planning-board/lane-revisions.js';
import { readPlanningLanes, readPlanningTestBars } from '../../../services/production-schedule/grinding-planning-board/test-bars.js';
import { assertItemRevision } from '../../../services/production-schedule/grinding-planning-board/shared.js';
import { boardRevision, ensurePlanningBoardState } from '../../../services/production-schedule/grinding-planning-board/state.js';
import { resolveCurrentProjectionInTransaction } from '../../../services/production-schedule/grinding-planning-board/write.js';
import { getResourceCategoryPolicy } from '../../../services/production-schedule/policies/resource-category-policy.service.js';
import { ApiError } from '../../../lib/errors.js';
import type { FastifyInstance } from 'fastify';

import { scheduleGrindingPlanningBoardRewarm } from '../../../services/production-schedule/grinding-planning-board.service.js';
import { alignPlanningBoardMountTiming } from '../../../services/production-schedule/grinding-planning-board/mount-auto-completion.js';
import {
  completeProductionScheduleRow,
  setProductionScheduleRowCompletionIntent
} from '../../../services/production-schedule/production-schedule-command.service.js';
import {
  productionScheduleCompleteParamsSchema,
  productionScheduleCompletionIntentBodySchema,
  type KioskRouteDeps
} from './shared.js';
import { rewarmCategory } from './planning-board-operation.js';
import { resolveProductionScheduleCompletionLocationKey } from './resolve-assignment-location-key.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../../lib/terminal-route-rate-limit.js';

export async function registerProductionScheduleCompleteRoute(
  app: FastifyInstance,
  deps: KioskRouteDeps
): Promise<void> {
  app.put('/kiosk/production-schedule/:rowId/complete', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const locationScopeContext = deps.resolveLocationScopeContext(clientDevice);
    const params = productionScheduleCompleteParamsSchema.parse(request.params);
    const debugSessionHeader = request.headers['x-cursor-debug-session'];
    const debugSessionId = typeof debugSessionHeader === 'string' ? debugSessionHeader : undefined;
    const assignmentLocationKey = resolveProductionScheduleCompletionLocationKey(locationScopeContext);

    const result = await withBoardActor(request, clientDevice.id, 'completion', () => completeProductionScheduleRow({
      rowId: params.rowId,
      locationKey: assignmentLocationKey,
      debugSessionId
    }));
    await alignPlanningBoardMountTiming(locationScopeContext.siteKey);
    return result;
  });

  /** 明示的に完了/未完了へ。順位ボード等の主経路（トグル誤反転防止）。 */
  app.put('/kiosk/production-schedule/:rowId/completion', { config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT } }, async (request) => {
    const { clientDevice } = await deps.requireClientDevice(request.headers['x-client-key']);
    const locationScopeContext = deps.resolveLocationScopeContext(clientDevice);
    const params = productionScheduleCompleteParamsSchema.parse(request.params);
    const body = productionScheduleCompletionIntentBodySchema.parse(request.body ?? {});
    const debugSessionHeader = request.headers['x-cursor-debug-session'];
    const debugSessionId = typeof debugSessionHeader === 'string' ? debugSessionHeader : undefined;
    const assignmentLocationKey = resolveProductionScheduleCompletionLocationKey(locationScopeContext);

    const rewarmBoard = () => {
      const category = rewarmCategory(request.body);
      void scheduleGrindingPlanningBoardRewarm({ siteKey: locationScopeContext.siteKey, snapshotStore: deps.leaderboardShellSnapshotStore, ...(category ? { category } : {}) });
    };
    const header = request.headers[PLANNING_BOARD_OPERATION_HEADER];
    const raw = request.body as Record<string, unknown>;
    if (header !== undefined || ['expectedCompleted', 'itemRevision', 'overrideVersion'].some(key => key in raw)) {
      const expected = productionScheduleCompletionIntentBodySchema.extend({
        itemId: z.string().min(1).max(2000), itemRevision: z.string().min(1).max(200),
        overrideVersion: z.number().int().nonnegative(), expectedCompleted: z.boolean(),
        laneCategory: z.enum(['grinding', 'cutting', 'all']).optional(),
        omitLaneRevisions: z.boolean().optional(),
        dueSource: z.enum(['excel', 'scaw']).optional()
      }).parse(raw);
      const { siteKey } = locationScopeContext;
      const { rowId } = params;
      const write = async (op?: BoardOperation) => {
        await ensurePlanningBoardState(siteKey);
        const policy = await getResourceCategoryPolicy({ siteKey });
        const afterCommit: (() => Promise<void>)[] = [];
        const saved = await boardTransaction(op, async tx => {
          let before: { resource: string | null; lane: Awaited<ReturnType<typeof readPlanningLanes>>;
            testBars: Awaited<ReturnType<typeof readPlanningTestBars>>['testBars'] } | undefined;
          const read = async () => {
            // Completion only supports unsplit rows. Resolve by row so a missing item has its own conflict code.
            const current = await resolveCurrentProjectionInTransaction({ client: tx, siteKey, policy, dueSource: expected.dueSource,
              sourceRowIds: [rowId], itemIds: [] });
            const item = current.byItemId.get(expected.itemId);
            if (!item) throw new ApiError(409, '対象の工程が見つかりません', undefined, 'SOURCE_ITEM_MISSING');
            // Only the lane revisions need the rest of the lane; the row and board locks are already held.
            if (expected.omitLaneRevisions) return { item, state: current.state };
            const resource = planningBarResource(item);
            const resources = resource == null ? [] : [resource];
            if (!before || before.resource !== resource) {
              const lane = await readPlanningLanes(tx, siteKey, current.state, policy, expected.dueSource, resources, [],
                { extraRowIds: [rowId], placementOnly: true, category: expected.laneCategory, completionItem: item });
              const { testBars } = await readPlanningTestBars(tx, siteKey, resources);
              before = { resource, lane, testBars };
            } else if (before.lane.byItemId.has(item.itemId)) {
              // A winner outside the lane's order or presence window must stay excluded.
              before.lane.byItemId.set(item.itemId, item);
            }
            const { lane, testBars } = before;
            const laneRevisions = savedPlanningLaneRevisions(lane, lane.byItemId.values(), testBars, [resource], expected.laneCategory);
            return { item, laneRevisions, state: current.state };
          };
          let previousLaneRevisions: Record<string, string> | undefined;
          const result = await withBoardActor(request, clientDevice.id, 'completion', () => setProductionScheduleRowCompletionIntent({
            rowId, locationKey: assignmentLocationKey, intent: body.intent, debugSessionId, expectedUnsplit: true,
            boardWrite: { tx, siteKey, afterCommit, verify: async () => {
              const { item, laneRevisions } = await read();
              previousLaneRevisions = laneRevisions;
              assertItemRevision(expected.itemRevision, item, expected.overrideVersion);
              if (item.isCompleted !== expected.expectedCompleted) {
                throw new ApiError(409, '完了状態が更新されています', undefined, 'STALE_PLANNING_BOARD_COMPLETION');
              }
            } }
          }));
          await alignPlanningBoardMountTiming(siteKey, tx);
          const current = await read();
          const { item, laneRevisions } = current;
          return { ...result, previousLaneRevisions, laneRevisions, sourceRevision: boardRevision(current.state), itemId: item.itemId, itemRevision: item.itemRevision,
            overrideVersion: item.version, isCompleted: item.isCompleted };
        });
        if (!op?.replayed) {
          for (const record of afterCommit) await record();
          rewarmBoard();
        }
        return saved;
      };
      if (header === undefined) return write();
      const op = boardOperation(header, siteKey, clientDevice.id, { operationType: 'completion', method: request.method,
        routePath: request.routeOptions.url!, body: { rowId, body: raw } }, expected);
      return replayOrWrite(op, write).catch(error => classifyBoardError(error, op));
    }
    const result = await withBoardActor(request, clientDevice.id, 'completion', () => setProductionScheduleRowCompletionIntent({
      rowId: params.rowId,
      locationKey: assignmentLocationKey,
      intent: body.intent,
      debugSessionId
    }));
    // A completed head lets the next mounted bar start counting without waiting for the scheduler.
    await alignPlanningBoardMountTiming(locationScopeContext.siteKey);
    rewarmBoard();
    return result;
  });
}
