import { withBoardActor } from '../../../services/production-schedule/grinding-planning-board/target-changes.js';
import { PLANNING_BOARD_OPERATION_HEADER } from '@raspi-system/shared-types';
import type { FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';

import { laneCategorySchema } from './grinding-planning-board.schemas.js';

import type { BoardOperation } from '../../../services/production-schedule/grinding-planning-board/board-transaction.js';
import { boardOperation, classifyBoardError, replayOrWrite } from '../../../services/production-schedule/grinding-planning-board/operation-ledger.js';

// Only orders the background rewarm, so an unreadable value is ignored rather than rejected.
export const rewarmCategory = (body: unknown) => z.object({ laneCategory: laneCategorySchema }).safeParse(body).data?.laneCategory;

export function planningBoardWriter(afterBoardWrite: (siteKey: string, result: unknown, category?: z.infer<typeof laneCategorySchema>) => Promise<void>) {
  return async function saveOrder<T>(request: FastifyRequest, reply: FastifyReply | undefined, siteKey: string, device: string | undefined,
    operationType: string, body: unknown, write: (...args: [] | [BoardOperation]) => Promise<T>,
    afterCommit?: (result: T, op: BoardOperation) => Promise<void>) {
    const header = request.headers[PLANNING_BOARD_OPERATION_HEADER];
    if (header === undefined) {
      const result = await withBoardActor(request, device, operationType, () => write());
      if (reply) await afterBoardWrite(siteKey, result, rewarmCategory(body));
      return result;
    }
    const advanced = operationType === 'due-scope' || operationType.startsWith('pair/') || operationType.startsWith('test-bar/');
    const op = boardOperation(header, siteKey, device, { operationType, method: request.method, routePath: request.routeOptions.url!, body: advanced ? { params: request.params, body } : request.body }, body);
    // Skip source discovery too: the original targets may no longer exist.
    try {
      const result = await replayOrWrite(op, async () => {
        if (operationType === 'arrival') z.object({ overrideVersion: z.number(), expectedManualArrivalDate: z.string().nullable() }).parse(body);
        if (operationType === 'first-process-arrival') z.object({ overrideVersion: z.number(), expectedFirstProcessState: z.string().nullable() }).parse(body);
        if (operationType.startsWith('seiban-')) {
          const list = z.array(z.string());
          const expected = z.object({ expectedSeibanOrder: list, expectedUncheckedFseibans: list,
            alternateChange: z.object({}).optional(), alternateOrder: z.object({}).optional(),
            alternateMove: z.object({}).optional() }).parse(body);
          if (expected.alternateChange || expected.alternateOrder || expected.alternateMove) z.object({ expectedAlternatePartKeys: list }).parse(body);
        }
        if (operationType === 'placements' || operationType === 'overrides' || operationType === 'resource-move') {
          const version = z.object({ overrideVersion: z.number() });
          const mounted = version.extend({ expectedMountedResourceCd: z.string().nullable() });
          const laneRevisions = z.record(z.string(), z.string());
          if (operationType === 'placements') {
            z.object({ placements: z.array(z.object({ items: z.array(version) })) }).parse(body);
          } else if (operationType === 'overrides') {
            const { items } = z.object({ items: z.array(mounted.passthrough()) }).parse(body);
            if (items.some(item => ['resourceCd', 'restorePosition', 'entered', 'alternateRank'].some(key => key in item))) {
              z.object({ laneRevisions }).parse(body);
            }
          } else z.union([
            z.object({ laneRevisions, move: mounted, items: z.array(version) }),
            z.object({ laneRevisions, move: mounted, itemChecks: z.array(version) })
          ]).parse(body);
        }
        return withBoardActor(request, device, operationType, () => write(op));
      });
      reply?.code(op.responseStatus);
      try {
        if (reply && !op.replayed) {
          await afterBoardWrite(siteKey, result, rewarmCategory(body));
          await afterCommit?.(result as T, op);
        }
      } catch (err) {
        request.log.warn({ err, siteKey, operationType, replayed: op.replayed }, 'Planning board post-commit alignment failed');
      }
      return result;
    } catch (error) {
      return classifyBoardError(error, op);
    }
  };
}
