import { boardTarget } from '@raspi-system/shared-types';

import { assertSettingsVersion, bumpSettings, expectedSettingsVersion, lockSettings, readSettingsVersion, type VersionClient } from './grinding-planning-board/settings-version.js';
import { laterChanges, recordChanges } from './grinding-planning-board/target-changes.js';
import { BoardRevisionError } from './grinding-planning-board/board-revision-error.js';
import { boardTransaction, setRevision, type BoardOperation } from './grinding-planning-board/board-transaction.js';
import { readSameModelResourceGroups, sameModelResourceCds, representativeResourceCd } from './same-model-resource-resolver.js';
import { acquireFkojunstStatusMailCriticalTransactionLock } from './fkojunst-status-mail-critical-lock.js';
import { lockOperationDefinitionPieces, reconcileOperationDefinitionPieces } from './sessaku-pieces/piece-operation-definitions.js';
import type { Prisma } from '@prisma/client';
import type {
  GrindingPlanningBoardResourceMinutesResponse,
  GrindingPlanningBoardResourceMinutesSourceRequest,
  GrindingPlanningBoardResourcePartMinutesRequest
} from '@raspi-system/shared-types';
import { z } from 'zod';

import { ApiError } from '../../lib/errors.js';
import { prisma } from '../../lib/prisma.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from './constants.js';
import { resourceCdSchema } from './grinding-planning-board-resource-capacity.service.js';

// MachinePalletItem already stores production-schedule FHINCD in VARCHAR(120).
export const resourcePartOpMinutesSchema = z.object({
  opNo: z.number().int().min(1).max(20),
  setupMinutes: z.number().int().min(0).max(100000).nullable().optional(),
  minutes: z.number().finite().positive().max(100000)
});
export const resourceMinutesSourceSchema = z.object({
  resourceCd: resourceCdSchema,
  expectedSettingsVersion,
  source: z.enum(['original', 'own'])
});
export const resourcePartMinutesExpectedSchema = z.object({
    perUnitMinutes: z.number().finite().min(0).max(100000),
    setupMinutes: z.number().int().min(0).max(100000),
    ops: z.array(resourcePartOpMinutesSchema.extend({ setupMinutes: z.number().int().min(0).max(100000).nullable() })).max(20)
      .refine((ops) => new Set(ops.map((op) => op.opNo)).size === ops.length)
  }).nullable();
export const resourcePartMinutesSchema = z.object({
  resourceCd: resourceCdSchema,
  fhincd: z.string().trim().min(1).max(120),
  perUnitMinutes: z.number().finite().min(0).max(100000).nullable(),
  setupMinutes: z.number().int().min(0).max(100000),
  expectedOpIds: z.array(z.string()).max(20).optional(),
  expectedSettingsVersion,
  expectedMinutes: resourcePartMinutesExpectedSchema.optional(),
  ops: z.array(resourcePartOpMinutesSchema).max(20).optional()
}).refine((value) => !value.ops || new Set(value.ops.map((op) => op.opNo)).size === value.ops.length,
  { message: '工程番号が重複しています' })
  .refine((value) => !value.ops?.length || value.perUnitMinutes !== null, { message: '工程には品番の時間が必要です' })
  .refine((value) => (value.ops?.reduce((sum, op) => sum + op.minutes, 0) ?? 0) <= 100000,
    { message: '工程の合計時間は100000分以下で指定してください' });

type MinutesSnapshot = NonNullable<GrindingPlanningBoardResourcePartMinutesRequest['expectedMinutes']>;
function resolveOperations(
  ops: GrindingPlanningBoardResourcePartMinutesRequest['ops'],
  previousOps: MinutesSnapshot['ops'],
  setupMinutes: number
): MinutesSnapshot['ops'] {
  const nextOps = ops?.map((op) => ({
    ...op,
    setupMinutes: op.setupMinutes === undefined
      ? previousOps.find((previous) => previous.opNo === op.opNo)?.setupMinutes ?? null
      : op.setupMinutes
  })) ?? previousOps;
  if (ops?.length && !ops.some((op) => Object.prototype.hasOwnProperty.call(op, 'setupMinutes')) &&
    nextOps.reduce((sum, op) => sum + (op.setupMinutes ?? 0), 0) !== setupMinutes) {
    const first = Math.min(...nextOps.map((op) => op.opNo));
    nextOps.forEach((op) => { op.setupMinutes = op.opNo === first ? setupMinutes : null; });
  }
  return nextOps;
}

type MinutesClient = VersionClient & Pick<Prisma.TransactionClient,
  'productionScheduleGrindingPlanningBoardResourceMinutesSource' | 'productionScheduleGrindingPlanningBoardResourcePartMinutes' | 'productionScheduleSameModelResourceGroup'>;

export async function getGrindingPlanningBoardResourceMinutes(
  params: { siteKey: string }, client: MinutesClient = prisma
): Promise<GrindingPlanningBoardResourceMinutesResponse> {
  const where = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey };
  const settingsVersion = await readSettingsVersion(client, params.siteKey, 'resource_minutes_source');
  const [sources, values, groups] = await Promise.all([
    client.productionScheduleGrindingPlanningBoardResourceMinutesSource.findMany({
      where, select: { resourceCd: true }, orderBy: { resourceCd: 'asc' }
    }),
    client.productionScheduleGrindingPlanningBoardResourcePartMinutes.findMany({
      where, select: { resourceCd: true, fhincd: true, perUnitMinutes: true, setupMinutes: true, ops: { select: { id: true, opNo: true, minutes: true, setupMinutes: true }, orderBy: { opNo: 'asc' } } },
      orderBy: [{ resourceCd: 'asc' }, { fhincd: 'asc' }]
    }),
    readSameModelResourceGroups(params.siteKey, client)
  ]);
  return { settingsVersion, siteKey: params.siteKey, sameModelResourceGroups: groups,
    ownSourceResourceCds: [...new Set(sources.flatMap((row) => sameModelResourceCds(groups, row.resourceCd)))],
    values: values.flatMap((value) => representativeResourceCd(groups, value.resourceCd) === value.resourceCd
      ? sameModelResourceCds(groups, value.resourceCd).map((resourceCd) => ({ ...value, resourceCd })) : []) };
}

export async function updateGrindingPlanningBoardResourceMinutesSource(
  params: GrindingPlanningBoardResourceMinutesSourceRequest & { siteKey: string }, operation?: BoardOperation
): Promise<GrindingPlanningBoardResourceMinutesResponse> {
  const { resourceCd, source } = resourceMinutesSourceSchema.parse(params);
  return boardTransaction(operation, async tx => {
    await acquireFkojunstStatusMailCriticalTransactionLock(tx);
    await lockSettings(tx, params.siteKey, 'resource_minutes_source', operation, params.expectedSettingsVersion);
    const groups = await readSameModelResourceGroups(params.siteKey, tx);
    const resourceCds = sameModelResourceCds(groups, resourceCd);
    const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey };
    const own = await tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.findMany({ where: { ...key, resourceCd: { in: resourceCds } } });
    await recordChanges(tx, params.siteKey, 'resource-minutes/source', resourceCds
      .filter(cd => own.some(row => row.resourceCd === cd) !== (source === 'own')).map(cd => boardTarget('minutes-source', cd)));
    if (source === 'original') {
      await tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.deleteMany({ where: { ...key, resourceCd: { in: resourceCds } } });
    } else for (const resourceCd of resourceCds) {
      await tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.upsert({
        where: { csvDashboardId_siteKey_resourceCd: { ...key, resourceCd } }, create: { ...key, resourceCd, source }, update: { source }
      });
    }
    await bumpSettings(tx, params.siteKey, 'resource_minutes_source', operation);
    return getGrindingPlanningBoardResourceMinutes(params, tx);
  });
}

function minutesRevision(value: MinutesSnapshot | null) {
  return JSON.stringify(value && [value.perUnitMinutes, value.setupMinutes,
    [...value.ops].sort((a,b) => a.opNo - b.opNo).map(o => [o.opNo, o.minutes, o.setupMinutes])]);
}

export function requireMinutesExpectation(body: unknown) {
  if (!body || typeof body !== 'object' || !('expectedOpIds' in body) || !body.expectedOpIds ||
      !('expectedMinutes' in body) || body.expectedMinutes === undefined) throw new ApiError(400, '加工時間の期待値が必要です');
}

export async function updateGrindingPlanningBoardResourcePartMinutes(
  params: GrindingPlanningBoardResourcePartMinutesRequest & { siteKey: string }, operation?: BoardOperation
): Promise<GrindingPlanningBoardResourceMinutesResponse> {
  if (operation) requireMinutesExpectation(params);
  const { fhincd } = resourcePartMinutesSchema.parse(params);
  return boardTransaction(operation, async tx => {
    await acquireFkojunstStatusMailCriticalTransactionLock(tx);
    const previousSettingsVersion = await lockSettings(tx, params.siteKey, 'resource_minutes_source');
    const keys = await lockOperationDefinitionPieces(tx, fhincd);
    const result = await saveGrindingPlanningBoardResourcePartMinutes(tx, params, keys, previousSettingsVersion, operation);
    return { ...await getGrindingPlanningBoardResourceMinutes(params, tx), previousSettingsVersion,
      savedOpIds: result.ops.map(op => op.id), savedOpNos: result.ops.map(op => op.opNo), savedMinutes: result.minutes };
  });
}

/** Caller holds lockSettings(resource_minutes_source) and passes its version, plus the definition's critical/logical/board/row locks before entering. */
export async function saveGrindingPlanningBoardResourcePartMinutes(
  tx: Prisma.TransactionClient,
  params: GrindingPlanningBoardResourcePartMinutesRequest & { siteKey: string },
  keys: Awaited<ReturnType<typeof lockOperationDefinitionPieces>>, currentSettingsVersion: number, operation?: BoardOperation
) {
  const { resourceCd: requestedResourceCd, fhincd, perUnitMinutes, setupMinutes, ops, expectedOpIds, expectedMinutes } = resourcePartMinutesSchema.parse(params);
  assertSettingsVersion('resource_minutes_source', currentSettingsVersion, params.expectedSettingsVersion);
  const groups = await readSameModelResourceGroups(params.siteKey, tx);
  const resourceCd = representativeResourceCd(groups, requestedResourceCd);
  const key = { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: params.siteKey, resourceCd, fhincd };
  let previousSettingsVersion: number | undefined;
  const enableOwnSource = async () => {
    const targets = sameModelResourceCds(groups, resourceCd).map(cd => boardTarget('minutes-source', cd));
    // An older edit saves its minutes but leaves a source chosen after it alone.
    if ((await laterChanges(tx, params.siteKey, targets)).length) return;
    const { count } = await tx.productionScheduleGrindingPlanningBoardResourceMinutesSource.createMany({
      data: sameModelResourceCds(groups, resourceCd).map(resourceCd => ({
        csvDashboardId: key.csvDashboardId, siteKey: key.siteKey, resourceCd, source: 'own'
      })), skipDuplicates: true
    });
    if (!count) return;
    await recordChanges(tx, params.siteKey, 'resource-minutes/source', targets);
    previousSettingsVersion = (await bumpSettings(tx, params.siteKey, 'resource_minutes_source', operation)) - 1;
  };
  const current = await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.findUnique({
    where: { csvDashboardId_siteKey_resourceCd_fhincd: key }, include: { ops: true }
  });
  const record = async (ops: { id: string; opNo: number }[], minutes: MinutesSnapshot | null) => {
    if (operation) {
      const target = resourceCd + ':' + fhincd;
      operation.resultRevisions = { ...operation.resultRevisions,
        ['resource-minutes-ops:' + target]: setRevision(ops.map(o => o.id)),
        ['resource-minutes:' + target]: minutesRevision(minutes) };
    }
    if (minutesRevision(current) !== minutesRevision(minutes) || setRevision(current?.ops.map(o => o.id) ?? []) !== setRevision(ops.map(o => o.id))) {
      await recordChanges(tx, params.siteKey, 'resource-minutes/value', sameModelResourceCds(groups, resourceCd).map(cd => boardTarget('minutes', fhincd, cd)));
    }
    return { ops, minutes, previousSettingsVersion };
  };
  if (expectedOpIds !== undefined || expectedMinutes !== undefined) {
    const ids = (values: string[]) => JSON.stringify([...new Set(values)].sort());
    const idsChanged = expectedOpIds !== undefined && ids(expectedOpIds) !== ids(current?.ops.map((op) => op.id) ?? []);
    const close = (left: number, right: number) => Math.abs(left - right) <= 1e-6;
    const matchesCurrent = (minutes: MinutesSnapshot | null) => minutes === null ? !current : current &&
      close(minutes.perUnitMinutes, current.perUnitMinutes) && close(minutes.setupMinutes, current.setupMinutes) &&
      minutes.ops.length === current.ops.length && minutes.ops.every((op) => {
        const saved = current.ops.find((entry) => entry.opNo === op.opNo);
        return saved && close(op.minutes, saved.minutes) &&
          (op.setupMinutes === null || saved.setupMinutes === null ? op.setupMinutes === saved.setupMinutes : close(op.setupMinutes, saved.setupMinutes));
      });
    const minutesChanged = expectedMinutes !== undefined && !matchesCurrent(expectedMinutes);
    if (operation) {
      const target = resourceCd + ':' + fhincd;
      const opKey = 'resource-minutes-ops:' + target;
      const minutesKey = 'resource-minutes:' + target;
      operation.expected[opKey] = setRevision(current?.ops.map(o => o.id) ?? []);
      operation.expected[minutesKey] = minutesRevision(current);
      if (idsChanged) throw new BoardRevisionError('他の端末で工程が変わりました。表を開き直してください', 'OPERATION_SET_CHANGED', opKey, operation.expected[opKey]);
      if (minutesChanged) throw new BoardRevisionError('他の端末で加工時間が変わりました。表を開き直してください', 'RESOURCE_MINUTES_CHANGED', minutesKey, operation.expected[minutesKey]);
    }
    if (idsChanged || minutesChanged) {
      const nextOps = resolveOperations(ops, current?.ops ?? [], setupMinutes);
      const operationMinutes = nextOps.reduce((sum, op) => sum + op.minutes, 0);
      const operationSetup = nextOps.reduce((sum, op) => sum + (op.setupMinutes ?? 0), 0);
      const legacyMatches = ops !== undefined || !nextOps.length ||
        (perUnitMinutes !== null && close(perUnitMinutes, operationMinutes) && setupMinutes === operationSetup);
      const intended = perUnitMinutes === null ? null : {
        perUnitMinutes: nextOps.length ? operationMinutes : perUnitMinutes,
        setupMinutes: nextOps.length ? operationSetup : setupMinutes,
        ops: nextOps
      };
      const identicalRetry = legacyMatches && matchesCurrent(intended);
      if (identicalRetry && ops !== undefined) {
        if (perUnitMinutes !== null) await enableOwnSource();
        return { previousSettingsVersion, ops: [...(current?.ops ?? [])].sort((a, b) => a.opNo - b.opNo), minutes: current ? {
          perUnitMinutes: current.perUnitMinutes, setupMinutes: current.setupMinutes,
          ops: current.ops.map(({ opNo, minutes, setupMinutes }) => ({ opNo, minutes, setupMinutes }))
        } : null };
      }
      if (idsChanged) {
        throw new ApiError(409, '他の端末で工程が変わりました。表を開き直してください', undefined, 'OPERATION_SET_CHANGED');
      }
      if (!identicalRetry) {
        throw new ApiError(409, '他の端末で加工時間が変わりました。表を開き直してください', undefined, 'RESOURCE_MINUTES_CHANGED');
      }
    }
  }
  if (perUnitMinutes === null) {
    await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.deleteMany({ where: key });
    await reconcileOperationDefinitionPieces(tx, { siteKey: params.siteKey, resourceCd }, keys, []);
    return record([], null);
  }
  // An omitted ops field preserves registered operations for existing clients.
  const saved = await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.upsert({
    where: { csvDashboardId_siteKey_resourceCd_fhincd: key },
    create: { ...key, perUnitMinutes, setupMinutes }, update: { perUnitMinutes, setupMinutes },
    include: { ops: true }
  });
  if (ops === undefined && saved.ops.length && Math.abs(perUnitMinutes - saved.ops.reduce((sum, op) => sum + op.minutes, 0)) > 1e-6) {
    throw new ApiError(400, '工程の合計時間と一致しません。工程表を更新してください', undefined, 'OPERATION_MINUTES_MISMATCH');
  }
  const nextOps = resolveOperations(ops, saved.ops, setupMinutes);
  const operationSetup = nextOps.reduce((sum, op) => sum + (op.setupMinutes ?? 0), 0);
  if (operationSetup > 100000) {
    throw new ApiError(400, '工程の段取りの合計時間は100000分以下で指定してください');
  }
  if (ops === undefined && saved.ops.length && setupMinutes !== operationSetup) {
    throw new ApiError(400, '工程の段取りの合計時間と一致しません。工程表を更新してください', undefined, 'OPERATION_SETUP_MISMATCH');
  }
  if (ops !== undefined) {
    const removed = saved.ops.filter((previous) => !ops.some((op) => op.opNo === previous.opNo));
    if (removed.length) await tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.deleteMany({
      where: { partMinutesId: saved.id, id: { in: removed.map((op) => op.id) } }
    });
    for (const op of nextOps) {
      const previous = saved.ops.find((entry) => entry.opNo === op.opNo);
      if (previous) await tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.update({
        where: { id: previous.id }, data: { minutes: op.minutes, setupMinutes: op.setupMinutes }
      });
    }
    const added = nextOps.filter((op) => !saved.ops.some((previous) => previous.opNo === op.opNo));
    if (added.length) await tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.createMany({
      data: added.map((op) => ({ ...op, partMinutesId: saved.id }))
    });
  }
  if (nextOps.length) await tx.productionScheduleGrindingPlanningBoardResourcePartMinutes.update({
    where: { id: saved.id }, data: { perUnitMinutes: nextOps.reduce((sum, op) => sum + op.minutes, 0), setupMinutes: operationSetup }
  });
  // Minute-only edits keep the same operation set, so completion records and piece-set versions stay untouched.
  const sameOpNos = (left: readonly { opNo: number }[], right: readonly { opNo: number }[]) =>
    left.map((op) => op.opNo).sort((x, y) => x - y).join(',') === right.map((op) => op.opNo).sort((x, y) => x - y).join(',');
  if (ops !== undefined && !sameOpNos(saved.ops, ops)) {
    await reconcileOperationDefinitionPieces(tx, { siteKey: params.siteKey, resourceCd }, keys, nextOps.map((op) => op.opNo),
      saved.ops.map((op) => op.opNo));
  }
  const savedOps = await tx.productionScheduleGrindingPlanningBoardResourcePartOpMinutes.findMany({
    where: { partMinutesId: saved.id }, select: { id: true, opNo: true }, orderBy: { opNo: 'asc' }
  });
  await enableOwnSource();
  return record(savedOps, {
    perUnitMinutes: nextOps.length ? nextOps.reduce((sum, op) => sum + op.minutes, 0) : perUnitMinutes,
    setupMinutes: nextOps.length ? operationSetup : setupMinutes,
    ops: nextOps.map((op) => ({ opNo: op.opNo, minutes: op.minutes, setupMinutes: op.setupMinutes }))
  });
}
