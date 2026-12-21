import { createHash } from 'node:crypto';

import { z } from 'zod';

import { resolveLocationScopeContext } from '../../lib/location-scope-resolver.js';
import { TERMINAL_ROUTE_RATE_LIMIT } from '../../lib/terminal-route-rate-limit.js';
import { assertKioskApiClientKeyValid, requireKioskClientDevice } from '../../services/clients/client-device-auth.service.js';
import { productionSchedulePlantSchema } from '../../services/production-schedule/plant.js';
import { listProductionScheduleResources } from '../../services/production-schedule/production-schedule-query.service.js';
import { EmployeeService } from '../../services/tools/employee.service.js';
import { readKioskProductionSchedule } from '../kiosk/production-schedule/list.js';
import { productionScheduleQuerySchema } from '../kiosk/production-schedule/shared.js';

import {
  getSelfInspectionSessionQuerySchema, listSelfInspectionSessionsQuerySchema, selfInspectionSessionIdParamsSchema,
  serializeTemplate, type PartMeasurementRouteDeps
} from './shared.js';

import type { FastifyInstance } from 'fastify';

const requestSchema = z.object({
  plant: productionSchedulePlantSchema,
  versions: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(10000).optional(),
  target: z.discriminatedUnion('kind', [
    listSelfInspectionSessionsQuerySchema.pick({ resourceCd: true }).extend({
      kind: z.literal('list'), status: z.enum(['in_progress', 'review_pending'])
    }),
    selfInspectionSessionIdParamsSchema.extend({
      kind: z.literal('session'), inspector: z.boolean(),
      entryIndex: getSelfInspectionSessionQuerySchema.shape.entryIndex.unwrap()
    }),
    z.object({ kind: z.literal('employees') }),
    z.object({ kind: z.literal('resources') }),
    productionScheduleQuerySchema.pick({
      q: true, productNos: true, resourceCds: true, page: true, pageSize: true
    }).extend({ kind: z.literal('schedule') })
  ])
});

type Service = PartMeasurementRouteDeps['selfInspectionService'];

async function readParts(service: Service, { target, plant }: z.infer<typeof requestSchema>, key: unknown) {
  if (target.kind === 'employees' || target.kind === 'resources' || target.kind === 'schedule') {
    const { clientDevice } = await requireKioskClientDevice(key);
    if (target.kind === 'employees') return new EmployeeService().listActiveForKiosk();
    const scope = resolveLocationScopeContext(clientDevice);
    if (target.kind === 'resources') {
      const { resourceItems, resourceNameMap } = await listProductionScheduleResources({
        plant, siteKey: scope.siteKey, deviceScopeKey: scope.deviceScopeKey
      });
      return [resourceItems.length, ...resourceItems, ...Object.entries(resourceNameMap)];
    }
    const { rows, ...page } = await readKioskProductionSchedule(scope, {
      ...target, plant, allowResourceOnly: 'true', selfInspectionEligibleOnly: 'true'
    });
    return [page, ...rows];
  }
  await assertKioskApiClientKeyValid(key);
  if (target.kind === 'list') {
    const { sessions, ...page } = await service.listSessions({ plant, status: target.status, resourceCd: target.resourceCd });
    return [page, ...sessions];
  }
  const options = { entryIndex: target.entryIndex };
  const session = target.inspector
    ? await service.getInspectorMeasurementSessionDetail(target.id, options)
    : await service.getSessionDetail(target.id, options);
  const { template, entries, focusedEntry, focusedOperatorValues, ...summary } =
    session as typeof session & { focusedOperatorValues?: unknown };
  const { items, ...header } = serializeTemplate(template);
  // 個体切替時にも検査項目と他の個体のメタデータを再利用する。
  return [{ summary, itemCount: items.length }, header, { focusedEntry, focusedOperatorValues }, ...items, ...entries];
}

export function registerSelfInspectionLocalData(app: FastifyInstance, service: Service) {
  app.post('/part-measurement/self-inspection/local-data', {
    config: { rateLimit: TERMINAL_ROUTE_RATE_LIMIT }
  }, async (request, reply) => {
    const key = request.headers['x-client-key'];
    // 入力の検査より先に端末キーを確かめ、資格の無い呼び出しには 401/403 だけを返す。
    await assertKioskApiClientKeyValid(key);
    const input = requestSchema.parse(request.body);
    reply.header('Cache-Control', 'private, no-store');
    const parts = await readParts(service, input, key);
    const known = new Map(input.versions?.map((version, index) => [version, index]));
    // 順序はサーバーが決定。数値は前回の位置を指す。消えた行・上限外に出た行は含めない。
    const delta = parts.map((value) => {
      const version = createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24);
      return known.get(version) ?? { version, value };
    });
    if (input.versions && delta.length === input.versions.length && delta.every((part, index) => part === index)) {
      return reply.code(204).send();
    }
    return { parts: delta };
  });
}
