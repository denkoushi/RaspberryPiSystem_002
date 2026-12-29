import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type {
  GrindingPlanningBoardDueDetail,
  GrindingPlanningBoardDueScope,
  GrindingPlanningBoardDueScopeSnapshot,
  GrindingPlanningBoardItem,
  GrindingPlanningBoardResponse
} from '@raspi-system/shared-types';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../constants.js';
import { buildGrindingPlanningBoardRowItemId } from '../grinding-planning-board-projection.js';
import { ciWorkerDatabaseUrl } from '../../../test/ci-worker-database.js';

/**
 * This suite is deliberately opt-in. It must run only against a disposable
 * localhost PostgreSQL database named planning_due_scope_* supplied through
 * TEST_DATABASE_URL, or the exact ephemeral database used by the API CI job
 * when that job explicitly opts in. CI=true alone is not sufficient.
 */
const hasExplicitCiOptIn = process.env.CI === 'true' &&
  process.env.NODE_ENV === 'test' &&
  process.env.GRINDING_PLANNING_DUE_SCOPE_CI === '1';
const testDatabaseUrl = process.env.TEST_DATABASE_URL?.trim() ??
  (hasExplicitCiOptIn ? process.env.DATABASE_URL?.trim() ?? '' : '');
const databaseName = (() => {
  try {
    return new URL(testDatabaseUrl).pathname.replace(/^\//, '').split('?')[0] ?? '';
  } catch {
    return '';
  }
})();
const databaseHost = (() => {
  try {
    return new URL(testDatabaseUrl).hostname;
  } catch {
    return '';
  }
})();
const hasLocalDedicatedDatabase = Boolean(testDatabaseUrl) &&
  databaseName.startsWith('planning_due_scope_') &&
  ['localhost', '127.0.0.1', '::1'].includes(databaseHost);
const hasExplicitCiDatabase = hasExplicitCiOptIn &&
  testDatabaseUrl === ciWorkerDatabaseUrl();
const hasDedicatedDatabase = hasLocalDedicatedDatabase || hasExplicitCiDatabase;
const originalDatabaseUrl = process.env.DATABASE_URL;

type PrismaClient = import('@prisma/client').PrismaClient;
type FastifyInstance = import('fastify').FastifyInstance;
type DueSnapshot = GrindingPlanningBoardDueScopeSnapshot & { scope?: GrindingPlanningBoardDueScope };
type ApiErrorBody = { error?: { code?: string } | string };

let dbClient: PrismaClient | undefined;
let buildServer: typeof import('../../../app.js').buildServer;
let app: FastifyInstance | undefined;

if (hasDedicatedDatabase) {
  process.env.DATABASE_URL = testDatabaseUrl;
  ({ prisma: dbClient } = await import('../../../lib/prisma.js'));
  // Load the app here, not in beforeAll: on a cold parallel run the import alone can use up the hook timeout.
  ({ buildServer } = await import('../../../app.js'));
}

const describeIntegration = hasDedicatedDatabase ? describe : describe.skip;

function db(): PrismaClient {
  if (!dbClient) throw new Error('TEST_DATABASE_URL must point to a dedicated database');
  return dbClient;
}

type Device = { apiKey: string; siteKey: string; location: string };
type SplitSpec = { dueDate?: string | null; plannedEndDate?: string | null; rank?: number; alternateRank?: number; overrideDueDate?: string | null };
type RowSpec = {
  fseiban: string;
  fhincd: string;
  productNo: string;
  resourceCd: string;
  processOrder: string;
  dueDate?: string;
  noteDueDate?: string | null;
  plannedEndDate?: string | null;
  processingType?: string;
  completed?: boolean;
  externallyCompleted?: boolean;
  rank?: number;
  alternateRank?: number;
  splits?: readonly SplitSpec[];
};
type Fixture = {
  prefix: string;
  fseiban: string;
  rowIds: string[];
  splitIds: string[];
  resourceNames: string[];
  devices: Device[];
};

const fixtures: Fixture[] = [];

function date(value: string | null | undefined): Date | null {
  return value == null ? null : new Date(`${value}T00:00:00.000Z`);
}

async function ensureDashboard(): Promise<void> {
  await db().csvDashboard.upsert({
    where: { id: PRODUCTION_SCHEDULE_DASHBOARD_ID },
    create: {
      id: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      name: 'grinding-planning-board-due-scope-integration',
      columnDefinitions: [],
      templateType: 'TABLE',
      templateConfig: {},
      ingestMode: 'DEDUP',
      dedupKeyColumns: ['FSEIBAN', 'FHINCD', 'FSIGENCD', 'FKOJUN'],
      enabled: true
    },
    update: {}
  });
}

async function createFixture(options: { fseiban?: string; originalSeibanDue?: string; originalProcessing?: Record<string, string> } = {}): Promise<Fixture> {
  // Production fseiban is VARCHAR(20); keep the disposable fixture within
  // the same API limit while retaining per-test uniqueness.
  const prefix = `gds-${randomUUID().slice(0, 8)}`;
  const fseiban = options.fseiban ?? `${prefix}-SEIBAN`;
  const siteA = `${prefix}-site-a`;
  const siteB = `${prefix}-site-b`;
  const fixture: Fixture = {
    prefix,
    fseiban,
    rowIds: [],
    splitIds: [],
    resourceNames: ['305', '581', '1', '10'].map((resourceCd) => `${prefix}-${resourceCd}`),
    devices: [
      { apiKey: `${prefix}-key-a`, siteKey: siteA, location: siteA },
      { apiKey: `${prefix}-key-b`, siteKey: siteB, location: siteB }
    ]
  };
  await db().productionScheduleResourceMaster.createMany({
    data: [
      { resourceCd: '305', resourceName: fixture.resourceNames[0]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' },
      { resourceCd: '581', resourceName: fixture.resourceNames[1]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' },
      { resourceCd: '1', resourceName: fixture.resourceNames[2]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' },
      { resourceCd: '10', resourceName: fixture.resourceNames[3]!, resourceClassCd: 'M02', resourceGroupCd: 'IT' }
    ]
  });
  // 拠点は明示設定だけで決まる（explicit-site-scope Milestone 5）ので、端末に拠点を登録・設定する。
  for (const device of fixture.devices) {
    await db().site.upsert({ where: { key: device.siteKey }, update: {}, create: { key: device.siteKey, displayName: device.siteKey } });
  }
  await db().clientDevice.createMany({
    data: fixture.devices.map((device) => ({
      name: `${device.siteKey} - terminal`,
      location: device.location,
      apiKey: device.apiKey,
      defaultMode: 'TAG',
      siteKey: device.siteKey
    }))
  });
  for (const device of fixture.devices) {
    await db().productionScheduleGrindingPlanningBoardState.create({
      data: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: device.siteKey, seibanOrder: [fseiban]
      }
    });
  }
  if (options.originalSeibanDue) {
    await db().productionScheduleSeibanDueDate.create({
      data: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban, dueDate: date(options.originalSeibanDue)! }
    });
  }
  if (options.originalProcessing && Object.keys(options.originalProcessing).length > 0) {
    await db().productionScheduleSeibanProcessingDueDate.createMany({
      data: Object.entries(options.originalProcessing).map(([processingType, dueDate]) => ({
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        fseiban,
        processingType,
        dueDate: date(dueDate)!
      }))
    });
  }
  fixtures.push(fixture);
  return fixture;
}

async function addRows(fixture: Fixture, specs: readonly RowSpec[]): Promise<string[]> {
  const created: Array<{ id: string; data: Record<string, string>; spec: RowSpec }> = [];
  for (const spec of specs) {
    const data = {
      FSEIBAN: spec.fseiban,
      FHINCD: spec.fhincd,
      FSIGENCD: spec.resourceCd,
      FKOJUN: spec.processOrder,
      ProductNo: spec.productNo,
      FHINMEI: `${spec.fhincd} integration part`,
      FSIGENSHOYORYO: '30'
    };
    const row = await db().csvDashboardRow.create({
      data: {
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        occurredAt: new Date('2026-09-09T00:00:00.000Z'),
        dataHash: `${fixture.prefix}-${spec.fhincd}-${spec.processOrder}-${randomUUID()}`,
        rowData: data
      },
      select: { id: true }
    });
    fixture.rowIds.push(row.id);
    created.push({ id: row.id, data, spec });
  }

  await db().productionScheduleOrderSupplement.createMany({
    data: created.map(({ id, data, spec }) => ({
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      csvDashboardRowId: id,
      sourceCsvDashboardId: fixture.prefix,
      productNo: data.ProductNo!,
      resourceCd: data.FSIGENCD!,
      processOrder: data.FKOJUN!,
      plannedQuantity: 5,
      plannedEndDate: date(spec.plannedEndDate === undefined ? spec.dueDate ?? '2099-09-20' : spec.plannedEndDate)
    }))
  });
  await db().productionScheduleRowNote.createMany({
    data: created.map(({ id, spec }) => ({
      csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
      csvDashboardRowId: id,
      note: 'due scope fixture',
      processingType: spec.processingType,
      dueDate: date(spec.noteDueDate === undefined ? spec.dueDate ?? '2099-09-20' : spec.noteDueDate)
    }))
  });
  const processingRows = created.filter(({ spec }) => spec.processingType);
  if (processingRows.length > 0) {
    await db().productionSchedulePartProcessingType.createMany({
      data: processingRows.map(({ data, spec }) => ({
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        fhincd: data.FHINCD!,
        processingType: spec.processingType!
      }))
    });
  }
  for (const { id, data, spec } of created) {
    if (spec.rank !== undefined) {
      await db().productionScheduleOrderAssignment.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          csvDashboardRowId: id,
          location: fixture.devices[0]!.siteKey,
          siteKey: fixture.devices[0]!.siteKey,
          resourceCd: data.FSIGENCD!,
          orderNumber: spec.rank
        }
      });
    }
    if (spec.alternateRank !== undefined) {
      await db().productionScheduleGrindingPlanningBoardOverride.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          siteKey: fixture.devices[0]!.siteKey,
          itemKey: buildGrindingPlanningBoardRowItemId(data),
          alternateRank: spec.alternateRank
        }
      });
    }
    if (spec.completed) {
      await db().productionScheduleProgress.create({ data: { csvDashboardRowId: id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isCompleted: true } });
    }
    if (spec.externallyCompleted) {
      await db().productionScheduleExternalCompletion.create({ data: { csvDashboardRowId: id, csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, isExternallyCompleted: true } });
    }
    for (const [splitIndex, splitSpec] of (spec.splits ?? []).entries()) {
      const split = await db().productionScheduleOrderSplit.create({
        data: {
          csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
          parentCsvDashboardRowId: id,
          splitNo: splitIndex + 1,
          splitQuantity: 2,
          dueDate: date(splitSpec.dueDate),
          plannedEndDate: date(splitSpec.plannedEndDate)
        },
        select: { id: true }
      });
      fixture.splitIds.push(split.id);
      if (splitSpec.rank !== undefined) {
        await db().productionScheduleOrderSplitAssignment.create({
          data: {
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            splitId: split.id,
            location: fixture.devices[0]!.siteKey,
            siteKey: fixture.devices[0]!.siteKey,
            resourceCd: data.FSIGENCD!,
            orderNumber: splitSpec.rank
          }
        });
      }
      if (splitSpec.alternateRank !== undefined || splitSpec.overrideDueDate !== undefined) {
        await db().productionScheduleGrindingPlanningBoardOverride.create({
          data: {
            csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
            siteKey: fixture.devices[0]!.siteKey,
            itemKey: `split:${split.id}`,
            overrideDueDate: date(splitSpec.overrideDueDate),
            alternateRank: splitSpec.alternateRank ?? null
          }
        });
      }
    }
  }
  return created.map(({ id }) => id);
}

async function cleanupFixture(fixture: Fixture): Promise<void> {
  const rowWhere = { csvDashboardRowId: { in: fixture.rowIds } };
  await db().productionScheduleGrindingPlanningBoardDueScope.deleteMany({ where: { fseiban: fixture.fseiban } });
  await db().productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: { siteKey: { in: fixture.devices.map((device) => device.siteKey) } } });
  await db().productionScheduleGrindingPlanningBoardState.deleteMany({ where: { siteKey: { in: fixture.devices.map((device) => device.siteKey) } } });
  await db().productionScheduleOrderSplitAssignment.deleteMany({ where: { splitId: { in: fixture.splitIds } } });
  await db().productionScheduleOrderSplit.deleteMany({ where: { id: { in: fixture.splitIds } } });
  if (fixture.rowIds.length > 0) {
    await db().productionScheduleProgress.deleteMany({ where: rowWhere });
    await db().productionScheduleExternalCompletion.deleteMany({ where: rowWhere });
    await db().productionSchedulePartProcessingType.deleteMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fhincd: { in: (await db().csvDashboardRow.findMany({ where: { id: { in: fixture.rowIds } }, select: { rowData: true } })).map((row) => String((row.rowData as Record<string, unknown>).FHINCD ?? '')) } } });
    await db().productionScheduleRowNote.deleteMany({ where: rowWhere });
    await db().productionScheduleOrderSupplement.deleteMany({ where: rowWhere });
    await db().productionScheduleOrderAssignment.deleteMany({ where: rowWhere });
    await db().csvDashboardRow.deleteMany({ where: { id: { in: fixture.rowIds } } });
  }
  await db().productionScheduleSeibanProcessingDueDate.deleteMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban } });
  await db().productionScheduleSeibanDueDate.deleteMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban } });
  await db().clientDevice.deleteMany({ where: { apiKey: { in: fixture.devices.map((device) => device.apiKey) } } });
  await db().productionScheduleResourceMaster.deleteMany({ where: { resourceName: { in: fixture.resourceNames } } });
}

function headers(device: Device): Record<string, string> {
  return { 'x-client-key': device.apiKey };
}

async function getDueDetail(device: Device, fseiban: string, query = ''): Promise<DueSnapshot> {
  const response = await app!.inject({
    method: 'GET',
    url: `/api/kiosk/production-schedule/grinding-planning-board/seiban/${encodeURIComponent(fseiban)}/due-detail${query}`,
    headers: headers(device)
  });
  expect(response.statusCode).toBe(200);
  return response.json() as DueSnapshot;
}

async function getLegacyDueDetail(device: Device, fseiban: string): Promise<unknown> {
  const response = await app!.inject({
    method: 'GET',
    url: `/api/kiosk/production-schedule/due-management/seiban/${encodeURIComponent(fseiban)}`,
    headers: headers(device)
  });
  expect(response.statusCode).toBe(200);
  return (response.json() as { detail: unknown }).detail;
}

function normalizeWireDates(value: unknown): unknown {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return value.slice(0, 10);
  if (Array.isArray(value)) return value.map(normalizeWireDates);
  if (value != null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, normalizeWireDates(child)]));
  }
  return value;
}

async function putDueScope(device: Device, fseiban: string, snapshot: DueSnapshot, scope: GrindingPlanningBoardDueScope, dueDate: string): Promise<{ sourceGenerationToken: string; scopeRevision: string }> {
  const response = await app!.inject({
    method: 'PUT',
    url: `/api/kiosk/production-schedule/grinding-planning-board/seiban/${encodeURIComponent(fseiban)}/due-scope`,
    headers: headers(device),
    payload: {
      sourceGenerationToken: snapshot.sourceGenerationToken,
      scopeRevision: snapshot.scopeRevision,
      scope,
      dueDate
    }
  });
  expect(response.statusCode).toBe(200);
  return response.json() as { sourceGenerationToken: string; scopeRevision: string };
}

async function putDueScopeExpectConflict(device: Device, fseiban: string, snapshot: DueSnapshot, scope: GrindingPlanningBoardDueScope, dueDate: string): Promise<ApiErrorBody> {
  const response = await app!.inject({
    method: 'PUT',
    url: `/api/kiosk/production-schedule/grinding-planning-board/seiban/${encodeURIComponent(fseiban)}/due-scope`,
    headers: headers(device),
    payload: {
      sourceGenerationToken: snapshot.sourceGenerationToken,
      scopeRevision: snapshot.scopeRevision,
      scope,
      dueDate
    }
  });
  expect(response.statusCode).toBe(409);
  return response.json() as ApiErrorBody;
}

async function putPlanningOverride(device: Device, board: GrindingPlanningBoardResponse, item: GrindingPlanningBoardItem, due: { kind: 'restore' } | { kind: 'date'; date: string }): Promise<void> {
  const response = await app!.inject({
    method: 'PUT',
    url: '/api/kiosk/production-schedule/grinding-planning-board/overrides',
    headers: headers(device),
    payload: {
      sourceRevision: board.sourceRevision,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, due }]
    }
  });
  expect(response.statusCode).toBe(200);
}

async function putPlanningResource(device: Device, board: GrindingPlanningBoardResponse, item: GrindingPlanningBoardItem, resourceCd: string): Promise<void> {
  const response = await app!.inject({
    method: 'PUT',
    url: '/api/kiosk/production-schedule/grinding-planning-board/overrides',
    headers: headers(device),
    payload: {
      sourceRevision: board.sourceRevision,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version, resourceCd }]
    }
  });
  expect(response.statusCode).toBe(200);
}

async function putPlanningRank(device: Device, board: GrindingPlanningBoardResponse, item: GrindingPlanningBoardItem, alternateRank: number): Promise<void> {
  const response = await app!.inject({
    method: 'PUT',
    url: '/api/kiosk/production-schedule/grinding-planning-board/rank',
    headers: headers(device),
    payload: {
      sourceRevision: board.sourceRevision,
      itemId: item.itemId,
      itemRevision: item.itemRevision,
      overrideVersion: item.version,
      alternateRank
    }
  });
  expect(response.statusCode).toBe(200);
}

async function putPlanningRankExpectConflict(device: Device, board: GrindingPlanningBoardResponse, item: GrindingPlanningBoardItem, alternateRank: number): Promise<void> {
  const response = await app!.inject({
    method: 'PUT',
    url: '/api/kiosk/production-schedule/grinding-planning-board/rank',
    headers: headers(device),
    payload: {
      sourceRevision: board.sourceRevision,
      itemId: item.itemId,
      itemRevision: item.itemRevision,
      overrideVersion: item.version,
      alternateRank
    }
  });
  expect(response.statusCode).toBe(409);
}

async function getMainBoard(device: Device, query = 'category=grinding&view=seiban&completionFilter=incomplete&pageSize=160'): Promise<GrindingPlanningBoardResponse> {
  const response = await app!.inject({
    method: 'GET',
    url: `/api/kiosk/production-schedule/grinding-planning-board?${query}`,
    headers: headers(device)
  });
  expect(response.statusCode).toBe(200);
  return response.json() as GrindingPlanningBoardResponse;
}

function itemFor(board: GrindingPlanningBoardResponse, predicate: (item: GrindingPlanningBoardItem) => boolean): GrindingPlanningBoardItem {
  const item = board.items.find(predicate);
  if (!item) throw new Error(`fixture board item not found: ${JSON.stringify(board.items)}`);
  return item;
}

function partFor(detail: GrindingPlanningBoardDueDetail, fhincd: string) {
  const part = detail.parts.find((candidate) => candidate.fhincd === fhincd);
  if (!part) throw new Error(`fixture due part not found: ${fhincd}`);
  return part;
}

// An Excel (D schedule) row for the fixture seiban; the caller deletes it with the returned cleanup.
async function addExcelDue(fixture: Fixture, partsCompleteDate: string, excelChangedAt: Date): Promise<{ setChangedAt: (value: Date) => Promise<void>; cleanup: () => Promise<void> }> {
  const run = await db().productionScheduleDScheduleMinutesImportRun.create({ data: {
    gmailMessageId: `${fixture.prefix}-excel`, subject: 'excel', filename: 'fixture.xlsx',
    meetingDate: new Date('2026-09-01T00:00:00Z'), receivedAt: new Date('2026-09-01T00:00:00Z'),
    status: 'COMPLETED', warnings: [], autoRegisteredSeibans: []
  } });
  await db().productionScheduleDScheduleMinutes.create({ data: {
    csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban, partsCompleteDate: date(partsCompleteDate)!,
    excelChangedAt, outsourceMarks: [], surfaceSendOutDates: [], sourceRunId: run.id, sourceRow: 0
  } });
  return {
    setChangedAt: async (value) => { await db().productionScheduleDScheduleMinutes.updateMany({ where: { sourceRunId: run.id }, data: { excelChangedAt: value } }); },
    cleanup: async () => {
      await db().productionScheduleDScheduleMinutes.deleteMany({ where: { sourceRunId: run.id } });
      await db().productionScheduleDScheduleMinutesImportRun.delete({ where: { id: run.id } });
    }
  };
}

async function captureSource(fixture: Fixture) {
  return Promise.all([
    db().csvDashboardRow.findMany({ where: { id: { in: fixture.rowIds } }, orderBy: { id: 'asc' }, select: { id: true, rowData: true, updatedAt: true } }),
    db().productionScheduleRowNote.findMany({ where: { csvDashboardRowId: { in: fixture.rowIds } }, orderBy: { csvDashboardRowId: 'asc' }, select: { csvDashboardRowId: true, processingType: true, dueDate: true, note: true } }),
    db().productionScheduleOrderSupplement.findMany({ where: { csvDashboardRowId: { in: fixture.rowIds } }, orderBy: { csvDashboardRowId: 'asc' }, select: { csvDashboardRowId: true, plannedQuantity: true, plannedEndDate: true, resourceCd: true, processOrder: true } }),
    db().productionScheduleSeibanDueDate.findUnique({ where: { csvDashboardId_fseiban: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban } } }),
    db().productionScheduleSeibanProcessingDueDate.findMany({ where: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban }, orderBy: { processingType: 'asc' } })
  ]);
}

describeIntegration('grinding planning board due scope API and writeback integration', () => {
  beforeAll(async () => {
    await ensureDashboard();
    app = await buildServer();
  });

  beforeEach(async () => {
    await ensureDashboard();
  });

  afterEach(async () => {
    while (fixtures.length > 0) {
      const fixture = fixtures.pop();
      if (fixture) await cleanupFixture(fixture);
    }
  });

  afterAll(async () => {
    await app?.close();
    await dbClient?.$disconnect();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('updates every raw winner regardless of category/completion filters, keeps original tables unchanged, and isolates sites', async () => {
    const fixture = await createFixture();
    const [visibleRow, cuttingRow, excludedRow] = await addRows(fixture, [
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-VISIBLE`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20', rank: 3, alternateRank: 3 },
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-CUTTING`, productNo: '2', resourceCd: '1', processOrder: '2', dueDate: '2099-09-20' },
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-EXCLUDED`, productNo: '3', resourceCd: '10', processOrder: '3', dueDate: '2099-09-20', completed: true, externallyCompleted: true }
    ]);
    const sourceBefore = await captureSource(fixture);
    const initial = await getDueDetail(fixture.devices[0]!, fixture.fseiban);
    const otherSiteInitial = await getDueDetail(fixture.devices[1]!, fixture.fseiban);
    expect(initial.original.dueDate).toBeNull();
    expect(otherSiteInitial.alternate.parts).toHaveLength(initial.alternate.parts.length);

    await putDueScope(fixture.devices[0]!, fixture.fseiban, initial, { kind: 'seiban' }, '2099-09-25');
    const after = await getDueDetail(fixture.devices[0]!, fixture.fseiban);
    expect(after.alternate.dueDate).toBe('2099-09-25');
    expect(after.sourceGenerationToken).toBeTruthy();
    const overrideRows = await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: fixture.devices[0]!.siteKey }, select: { itemKey: true, overrideDueDate: true } });
    expect(overrideRows.filter((row) => row.overrideDueDate?.toISOString().startsWith('2099-09-25'))).toHaveLength(3);
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fixture.devices[1]!.siteKey } })).toBe(0);
    expect((await getDueDetail(fixture.devices[1]!, fixture.fseiban)).alternate.dueDate).toBeNull();

    const board = await getMainBoard(fixture.devices[0]!);
    expect(itemFor(board, (item) => item.sourceRowId === visibleRow).effectiveDueDate).toBe('2099-09-25');
    expect(board.items.some((item) => item.sourceRowId === cuttingRow || item.sourceRowId === excludedRow)).toBe(false);
    expect(await captureSource(fixture)).toEqual(sourceBefore);
  });

  it('protects original processing dues, falls back from a cleared processing scope to planning seiban, and releases all planning processing on seiban clear', async () => {
    const fixture = await createFixture({ originalSeibanDue: '2099-09-20', originalProcessing: { P1: '2099-09-21' } });
    const [processingRow, secondProcessingRow, ordinaryRow] = await addRows(fixture, [
      // Match the existing due-management writeback state: an original P1
      // processing due of 2099-09-21 is reflected in the row note as well.
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-P1`, productNo: '1', resourceCd: '305', processOrder: '1', processingType: 'P1', dueDate: '2099-09-21' },
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-P2`, productNo: '2', resourceCd: '305', processOrder: '2', processingType: 'P2', dueDate: '2099-09-20' },
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-ORDINARY`, productNo: '3', resourceCd: '305', processOrder: '3', dueDate: '2099-09-20' }
    ]);
    const device = fixture.devices[0]!;
    const original = await getDueDetail(device, fixture.fseiban);
    const legacyOriginal = await getLegacyDueDetail(device, fixture.fseiban);
    expect(normalizeWireDates(original.original)).toEqual(normalizeWireDates(legacyOriginal));
    expect(original.original.processingTypeDueDates).toEqual(expect.arrayContaining([
      { processingType: 'P1', dueDate: '2099-09-21' },
      { processingType: 'P2', dueDate: null }
    ]));

    await putDueScope(device, fixture.fseiban, original, { kind: 'seiban' }, '2099-10-05');
    const afterSeiban = await getDueDetail(device, fixture.fseiban);
    await putDueScope(device, fixture.fseiban, afterSeiban, { kind: 'processing', processingType: 'P1' }, '2099-10-01');
    const processingSet = await getDueDetail(device, fixture.fseiban);
    expect(partFor(processingSet.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-10-01');
    expect(partFor(processingSet.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-10-05');
    expect(partFor(processingSet.alternate, `${fixture.prefix}-ORDINARY`).effectiveDueDate).toBe('2099-10-05');

    await putDueScope(device, fixture.fseiban, processingSet, { kind: 'processing', processingType: 'P2' }, '2099-10-02');
    const processingBoth = await getDueDetail(device, fixture.fseiban);
    const { boardTarget } = await import('@raspi-system/shared-types');
    const keys = ['processing:P1', 'processing:P2', 'seiban'].map(k => boardTarget('due-scope', k, fixture.fseiban));
    const times = await db().$queryRaw<{ targetKey: string }[]>`SELECT "targetKey" FROM "PlanningBoardTargetChange"
      WHERE "siteKey" = ${device.siteKey} AND "targetKey" = ANY(${keys}::text[])`;
    expect(times.map(t => t.targetKey).sort()).toEqual(keys.sort());
    expect(partFor(processingBoth.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-10-02');

    await putDueScope(device, fixture.fseiban, processingBoth, { kind: 'seiban' }, '2099-10-06');
    const processingProtected = await getDueDetail(device, fixture.fseiban);
    expect(partFor(processingProtected.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-10-01');
    expect(partFor(processingProtected.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-10-02');
    expect(partFor(processingProtected.alternate, `${fixture.prefix}-ORDINARY`).effectiveDueDate).toBe('2099-10-06');

    await putDueScope(device, fixture.fseiban, processingProtected, { kind: 'processing', processingType: 'P1' }, '');
    const processingCleared = await getDueDetail(device, fixture.fseiban);
    expect(partFor(processingCleared.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-10-06');
    expect((processingCleared.alternate.processingTypeDueDates ?? []).find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-10-06');

    // A single processing clear explicitly releases the original processing
    // protection for the next planning-seiban set; P2 remains protected by
    // its active planning processing scope.
    await putDueScope(device, fixture.fseiban, processingCleared, { kind: 'seiban' }, '2099-10-07');
    const singleClearReseeded = await getDueDetail(device, fixture.fseiban);
    expect(partFor(singleClearReseeded.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-10-07');
    expect(partFor(singleClearReseeded.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-10-02');
    expect(partFor(singleClearReseeded.alternate, `${fixture.prefix}-ORDINARY`).effectiveDueDate).toBe('2099-10-07');

    await putDueScope(device, fixture.fseiban, singleClearReseeded, { kind: 'processing', processingType: 'P2' }, '');
    const allProcessingCleared = await getDueDetail(device, fixture.fseiban);
    expect(partFor(allProcessingCleared.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-10-07');

    await putDueScope(device, fixture.fseiban, allProcessingCleared, { kind: 'seiban' }, '');
    const fullyCleared = await getDueDetail(device, fixture.fseiban);
    expect(partFor(fullyCleared.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-09-21');
    expect(partFor(fullyCleared.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-09-20');
    expect(partFor(fullyCleared.alternate, `${fixture.prefix}-ORDINARY`).effectiveDueDate).toBe('2099-09-20');
    expect((fullyCleared.alternate.processingTypeDueDates ?? []).find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-09-21');
    expect((await db().productionScheduleSeibanProcessingDueDate.findUnique({ where: { csvDashboardId_fseiban_processingType: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban, processingType: 'P1' } } }))?.dueDate.toISOString().slice(0, 10)).toBe('2099-09-21');

    // A null processing tombstone must not disable the original processing
    // protection when a planning seiban value is set again.
    await putDueScope(device, fixture.fseiban, fullyCleared, { kind: 'seiban' }, '2099-10-10');
    const reseeded = await getDueDetail(device, fixture.fseiban);
    expect(partFor(reseeded.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-09-21');
    expect(partFor(reseeded.alternate, `${fixture.prefix}-P2`).effectiveDueDate).toBe('2099-10-10');
    await putDueScope(device, fixture.fseiban, reseeded, { kind: 'seiban' }, '');
    const releasedAgain = await getDueDetail(device, fixture.fseiban);

    const processingScopes = await db().productionScheduleGrindingPlanningBoardDueScope.findMany({ where: { siteKey: device.siteKey, fseiban: fixture.fseiban, scopeKind: 'processing' }, select: { scopeKey: true, dueDate: true } });
    expect(processingScopes).toHaveLength(0);
    const processingRows = await db().csvDashboardRow.findMany({ where: { id: { in: [processingRow, secondProcessingRow, ordinaryRow] } }, select: { id: true, rowData: true } });
    const processingItemKeys = processingRows.map((row) => buildGrindingPlanningBoardRowItemId(row.rowData as Record<string, unknown>));
    const processingOverrides = await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: device.siteKey, itemKey: { in: processingItemKeys } }, select: { itemKey: true, overrideDueDate: true } });
    for (const itemKey of processingItemKeys) {
      expect(processingOverrides.find((row) => row.itemKey === itemKey)?.overrideDueDate ?? null).toBeNull();
    }

    // Once the planning overlays are released, later original-data changes
    // must be visible without another planning write.
    await db().productionScheduleSeibanProcessingDueDate.update({ where: { csvDashboardId_fseiban_processingType: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fixture.fseiban, processingType: 'P1' } }, data: { dueDate: date('2099-09-22')! } });
    await db().productionScheduleRowNote.update({ where: { csvDashboardRowId: processingRow }, data: { dueDate: date('2099-09-22') } });
    await db().productionScheduleRowNote.update({ where: { csvDashboardRowId: secondProcessingRow }, data: { dueDate: date('2099-09-24') } });
    await db().productionScheduleRowNote.update({ where: { csvDashboardRowId: ordinaryRow }, data: { dueDate: date('2099-09-24') } });
    const followedOriginal = await getDueDetail(device, fixture.fseiban);
    expect(partFor(followedOriginal.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-09-22');
    const followedBoard = await getMainBoard(device);
    expect(itemFor(followedBoard, (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-09-22');
    expect(itemFor(followedBoard, (item) => item.sourceRowId === secondProcessingRow).effectiveDueDate).toBe('2099-09-24');
    expect(itemFor(followedBoard, (item) => item.sourceRowId === ordinaryRow).effectiveDueDate).toBe('2099-09-24');
    expect(releasedAgain.scopeRevision).not.toBe(reseeded.scopeRevision);
  });

  it('clears a processing scope to the CSV planned end date without mutating original dues, and leaves an unset CSV date unset', async () => {
    const fixture = await createFixture({ originalProcessing: { P1: '2099-09-21' } });
    const [rowId] = await addRows(fixture, [{
      fseiban: fixture.fseiban,
      fhincd: `${fixture.prefix}-CSV-FALLBACK`,
      productNo: '1',
      resourceCd: '305',
      processOrder: '1',
      processingType: 'P1',
      dueDate: '2099-09-21',
      plannedEndDate: '2099-09-30',
      alternateRank: 5
    }]);
    const device = fixture.devices[0]!;
    const originalSource = await captureSource(fixture);
    const initial = await getDueDetail(device, fixture.fseiban);
    expect(initial.original.processingTypeDueDates).toEqual([{ processingType: 'P1', dueDate: '2099-09-21' }]);

    await putDueScope(device, fixture.fseiban, initial, { kind: 'processing', processingType: 'P1' }, '2099-10-01');
    const setBoard = await getMainBoard(device);
    const setItem = itemFor(setBoard, (item) => item.sourceRowId === rowId);
    expect(setItem.effectiveDueDate).toBe('2099-10-01');
    await db().productionScheduleGrindingPlanningBoardOverride.update({
      where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: device.siteKey, itemKey: setItem.itemId } },
      data: { alternateRank: 5 }
    });

    const beforeClear = await getDueDetail(device, fixture.fseiban);
    await putDueScope(device, fixture.fseiban, beforeClear, { kind: 'processing', processingType: 'P1' }, '');
    const cleared = await getDueDetail(device, fixture.fseiban);
    const clearedBoard = await getMainBoard(device);
    expect(partFor(cleared.alternate, `${fixture.prefix}-CSV-FALLBACK`).effectiveDueDate).toBe('2099-09-30');
    expect(itemFor(clearedBoard, (item) => item.sourceRowId === rowId).effectiveDueDate).toBe('2099-09-30');
    expect(itemFor(clearedBoard, (item) => item.sourceRowId === rowId).alternateRank).toBeNull();
    expect(cleared.original.processingTypeDueDates).toEqual([{ processingType: 'P1', dueDate: '2099-09-21' }]);

    await putPlanningRank(device, clearedBoard, itemFor(clearedBoard, (item) => item.sourceRowId === rowId), 7);
    const rankOnlyBoard = await getMainBoard(device);
    expect(itemFor(rankOnlyBoard, (item) => item.sourceRowId === rowId)).toMatchObject({ effectiveDueDate: '2099-09-30', alternateRank: 7 });
    await putPlanningResource(device, rankOnlyBoard, itemFor(rankOnlyBoard, (item) => item.sourceRowId === rowId), '581');
    const resourceOnlyBoard = await getMainBoard(device);
    expect(itemFor(resourceOnlyBoard, (item) => item.sourceRowId === rowId)).toMatchObject({ effectiveDueDate: '2099-09-30', effectiveResourceCd: '581', alternateRank: null });
    await putPlanningRank(device, resourceOnlyBoard, itemFor(resourceOnlyBoard, (item) => item.sourceRowId === rowId), 9);
    const rankReseatedBoard = await getMainBoard(device);
    expect(itemFor(rankReseatedBoard, (item) => item.sourceRowId === rowId)).toMatchObject({ effectiveDueDate: '2099-09-30', effectiveResourceCd: '581', alternateRank: 9 });

    await putPlanningOverride(device, rankReseatedBoard, itemFor(rankReseatedBoard, (item) => item.sourceRowId === rowId), { kind: 'restore' });
    const restored = await getDueDetail(device, fixture.fseiban);
    const restoredBoard = await getMainBoard(device);
    expect(partFor(restored.alternate, `${fixture.prefix}-CSV-FALLBACK`).effectiveDueDate).toBe('2099-09-21');
    expect(itemFor(restoredBoard, (item) => item.sourceRowId === rowId)).toMatchObject({ effectiveDueDate: '2099-09-21', effectiveResourceCd: '581', alternateRank: null });
    expect(await captureSource(fixture)).toEqual(originalSource);

    const unsetFixture = await createFixture({ originalProcessing: { P1: '2099-09-21' } });
    const [unsetRowId] = await addRows(unsetFixture, [{
      fseiban: unsetFixture.fseiban,
      fhincd: `${unsetFixture.prefix}-CSV-UNSET`,
      productNo: '1',
      resourceCd: '305',
      processOrder: '1',
      processingType: 'P1',
      dueDate: '2099-09-21',
      plannedEndDate: null,
      splits: [{ dueDate: null, rank: 6, alternateRank: 5 }]
    }]);
    const unsetDevice = unsetFixture.devices[0]!;
    expect((await db().productionScheduleOrderSupplement.findUniqueOrThrow({ where: { csvDashboardRowId: unsetRowId }, select: { plannedEndDate: true } })).plannedEndDate).toBeNull();
    const unsetSource = await captureSource(unsetFixture);
    const unsetInitial = await getDueDetail(unsetDevice, unsetFixture.fseiban);
    await putDueScope(unsetDevice, unsetFixture.fseiban, unsetInitial, { kind: 'processing', processingType: 'P1' }, '2099-10-01');
    const unsetBeforeClear = await getDueDetail(unsetDevice, unsetFixture.fseiban);
    await putDueScope(unsetDevice, unsetFixture.fseiban, unsetBeforeClear, { kind: 'processing', processingType: 'P1' }, '');
    const unsetCleared = await getDueDetail(unsetDevice, unsetFixture.fseiban);
    const unsetBoard = await getMainBoard(unsetDevice);
    expect(partFor(unsetCleared.alternate, `${unsetFixture.prefix}-CSV-UNSET`).effectiveDueDate).toBeNull();
    expect(itemFor(unsetBoard, (item) => item.sourceRowId === unsetRowId).effectiveDueDate).toBeNull();
    const unsetSplit = itemFor(unsetBoard, (item) => item.sourceRowId === unsetRowId);
    expect(unsetSplit.effectiveDueDate).toBeNull();
    await putPlanningRank(unsetDevice, unsetBoard, unsetSplit, 5);
    const unsetRankedBoard = await getMainBoard(unsetDevice);
    expect(itemFor(unsetRankedBoard, (item) => item.sourceRowId === unsetRowId)).toMatchObject({ effectiveDueDate: null, alternateRank: 5 });
    await putPlanningOverride(unsetDevice, unsetRankedBoard, itemFor(unsetRankedBoard, (item) => item.sourceRowId === unsetRowId), { kind: 'restore' });
    const unsetRestoredBoard = await getMainBoard(unsetDevice);
    // Since #2570 this item is the parent row (legacy split dates and ranks are ignored), so restore
    // drops the override and shows the row's original due, like the CSV-fallback row above.
    expect(itemFor(unsetRestoredBoard, (item) => item.sourceRowId === unsetRowId)).toMatchObject({ effectiveDueDate: '2099-09-21', alternateRank: null });
    expect(await captureSource(unsetFixture)).toEqual(unsetSource);
  });

  it('changes only the parent due and rank while ignoring all legacy dates and overrides', async () => {
    const fixture = await createFixture();
    const [rowId] = await addRows(fixture, [{ fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-LEGACY`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20', rank: 3, alternateRank: 3, splits: [{ dueDate: '2099-09-21', rank: 4, alternateRank: 4 }, { dueDate: null, rank: 6, alternateRank: 7, overrideDueDate: '2099-09-23' }] }]);
    const device = fixture.devices[0]!;
    const legacyBefore = await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: device.siteKey, itemKey: { startsWith: 'split:' } }, orderBy: { itemKey: 'asc' } });
    const initialBoard = await getMainBoard(device);
    expect(initialBoard.items).toHaveLength(1);
    const parent = itemFor(initialBoard, (item) => item.sourceRowId === rowId);
    expect(parent).toMatchObject({ kind: 'row', effectiveDueDate: '2099-09-20', alternateRank: 3 });
    await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'seiban' }, '2099-09-20');
    expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === rowId).alternateRank).toBe(3);
    for (const due of ['2099-09-25', '2099-09-26', '']) {
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'seiban' }, due);
      const board = await getMainBoard(device);
      expect(board.items).toHaveLength(1);
      expect(itemFor(board, (item) => item.sourceRowId === rowId)).toMatchObject({ effectiveDueDate: due || '2099-09-20', alternateRank: null });
    }
    expect(await db().productionScheduleGrindingPlanningBoardOverride.findMany({ where: { siteKey: device.siteKey, itemKey: { startsWith: 'split:' } }, orderBy: { itemKey: 'asc' } })).toEqual(legacyBefore);
  });

  it('preserves rank for same effective due dates, including plannedEndDate, and clears it only on an effective change', async () => {
    const fixture = await createFixture();
    const [plannedEndRow, ordinaryRow] = await addRows(fixture, [
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-PLANNED-END`, productNo: '1', resourceCd: '305', processOrder: '1', noteDueDate: null, plannedEndDate: '2099-09-20', rank: 3, alternateRank: 3 },
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-NOTE`, productNo: '2', resourceCd: '305', processOrder: '2', dueDate: '2099-09-20', rank: 4, alternateRank: 4 }
    ]);
    const device = fixture.devices[0]!;
    const initialBoard = await getMainBoard(device);
    const plannedEndItem = itemFor(initialBoard, (item) => item.sourceRowId === plannedEndRow);
    const ordinaryItem = itemFor(initialBoard, (item) => item.sourceRowId === ordinaryRow);
    const initial = await getDueDetail(device, fixture.fseiban);
    await putDueScope(device, fixture.fseiban, initial, { kind: 'seiban' }, '2099-09-20');
    const sameDateBoard = await getMainBoard(device);
    expect(itemFor(sameDateBoard, (item) => item.itemId === plannedEndItem.itemId).effectiveDueDate).toBe('2099-09-20');
    expect(itemFor(sameDateBoard, (item) => item.itemId === plannedEndItem.itemId).alternateRank).toBe(3);
    expect(itemFor(sameDateBoard, (item) => item.itemId === ordinaryItem.itemId).alternateRank).toBe(4);

    const changed = await getDueDetail(device, fixture.fseiban);
    await putDueScope(device, fixture.fseiban, changed, { kind: 'seiban' }, '2099-09-21');
    const changedBoard = await getMainBoard(device);
    expect(itemFor(changedBoard, (item) => item.itemId === plannedEndItem.itemId).alternateRank).toBeNull();
    expect(itemFor(changedBoard, (item) => item.itemId === ordinaryItem.itemId).alternateRank).toBeNull();
  });

  it('restores parent overrides without clearing an unchanged rank and rejects stale parent writes with legacy records', async () => {
    const fixture = await createFixture();
    const [rowId] = await addRows(fixture, [{ fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-RESTORE`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20', alternateRank: 5, splits: [{ dueDate: null, rank: 6, alternateRank: 5, overrideDueDate: '2099-09-25' }] }]);
    const device = fixture.devices[0]!;
    const initialBoard = await getMainBoard(device);
    const parent = itemFor(initialBoard, (item) => item.sourceRowId === rowId);
    await putPlanningOverride(device, initialBoard, parent, { kind: 'restore' });
    const restoredBoard = await getMainBoard(device);
    const restored = itemFor(restoredBoard, (item) => item.sourceRowId === rowId);
    expect(restored).toMatchObject({ effectiveDueDate: '2099-09-20', alternateRank: 5 });
    await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'seiban' }, '2099-09-26');
    await putPlanningRankExpectConflict(device, restoredBoard, restored, 5);
    expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === rowId)).toMatchObject({ effectiveDueDate: '2099-09-26', alternateRank: null });
  });

  it('returns 409 and leaves no partial writes for stale target and source snapshots, while legacy insertion and deletion do not invalidate snapshots', async () => {
    const staleFixture = await createFixture();
    await addRows(staleFixture, [{ fseiban: staleFixture.fseiban, fhincd: `${staleFixture.prefix}-STALE`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20' }]);
    const staleDevice = staleFixture.devices[0]!;
    const staleSnapshot = await getDueDetail(staleDevice, staleFixture.fseiban);
    await putDueScope(staleDevice, staleFixture.fseiban, staleSnapshot, { kind: 'seiban' }, '2099-09-25');
    await putDueScopeExpectConflict(staleDevice, staleFixture.fseiban, staleSnapshot, { kind: 'seiban' }, '2099-09-26');
    expect(await db().productionScheduleGrindingPlanningBoardDueScope.count({ where: { siteKey: staleDevice.siteKey, fseiban: staleFixture.fseiban, dueDate: date('2099-09-25') } })).toBe(1);

    const rawFixture = await createFixture();
    const [rawRow] = await addRows(rawFixture, [{ fseiban: rawFixture.fseiban, fhincd: `${rawFixture.prefix}-RAW`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20' }]);
    const rawDevice = rawFixture.devices[0]!;
    const rawSnapshot = await getDueDetail(rawDevice, rawFixture.fseiban);
    const rawBefore = await db().csvDashboardRow.findUniqueOrThrow({ where: { id: rawRow }, select: { rowData: true } });
    await db().csvDashboardRow.update({ where: { id: rawRow }, data: { rowData: { ...(rawBefore.rowData as Record<string, unknown>), FHINMEI: 'changed source' } } });
    await putDueScopeExpectConflict(rawDevice, rawFixture.fseiban, rawSnapshot, { kind: 'seiban' }, '2099-09-25');
    expect(await db().productionScheduleGrindingPlanningBoardDueScope.count({ where: { siteKey: rawDevice.siteKey, fseiban: rawFixture.fseiban } })).toBe(0);
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: rawDevice.siteKey } })).toBe(0);

    const fingerprintFixture = await createFixture({ originalSeibanDue: '2099-09-20' });
    const [fingerprintRow] = await addRows(fingerprintFixture, [{ fseiban: fingerprintFixture.fseiban, fhincd: `${fingerprintFixture.prefix}-FINGERPRINT`, productNo: '1', resourceCd: '305', processOrder: '1', processingType: 'P1', dueDate: '2099-09-20' }]);
    const fingerprintDevice = fingerprintFixture.devices[0]!;
    const noteBefore = await db().productionScheduleRowNote.findUniqueOrThrow({ where: { csvDashboardRowId: fingerprintRow }, select: { updatedAt: true } });
    const supplementBefore = await db().productionScheduleOrderSupplement.findUniqueOrThrow({ where: { csvDashboardRowId: fingerprintRow }, select: { updatedAt: true } });
    const processingBefore = await db().productionSchedulePartProcessingType.findUniqueOrThrow({ where: { csvDashboardId_fhincd: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fhincd: `${fingerprintFixture.prefix}-FINGERPRINT` } }, select: { updatedAt: true } });
    const originalSeibanBefore = await db().productionScheduleSeibanDueDate.findUniqueOrThrow({ where: { csvDashboardId_fseiban: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fingerprintFixture.fseiban } }, select: { updatedAt: true } });
    const progressBaseline = await db().productionScheduleProgress.create({
      data: {
        csvDashboardRowId: fingerprintRow,
        csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID,
        isCompleted: false,
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
        updatedAt: new Date('2026-09-01T00:00:00.000Z')
      },
      select: { updatedAt: true }
    });
    const fingerprintSnapshot = await getDueDetail(fingerprintDevice, fingerprintFixture.fseiban);
    let latestFingerprintSnapshot = fingerprintSnapshot;
    const expectFingerprintConflict = async (staleSnapshot: DueSnapshot): Promise<void> => {
      const currentSnapshot = await getDueDetail(fingerprintDevice, fingerprintFixture.fseiban);
      expect(currentSnapshot.sourceGenerationToken).toBe(fingerprintSnapshot.sourceGenerationToken);
      expect(currentSnapshot.scopeRevision).not.toBe(staleSnapshot.scopeRevision);
      await putDueScopeExpectConflict(fingerprintDevice, fingerprintFixture.fseiban, staleSnapshot, { kind: 'seiban' }, '2099-09-25');
      expect(await db().productionScheduleGrindingPlanningBoardDueScope.count({ where: { siteKey: fingerprintDevice.siteKey, fseiban: fingerprintFixture.fseiban } })).toBe(0);
      expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: fingerprintDevice.siteKey } })).toBe(0);
      latestFingerprintSnapshot = currentSnapshot;
    };

    await db().productionScheduleRowNote.update({ where: { csvDashboardRowId: fingerprintRow }, data: { dueDate: date('2099-09-22'), updatedAt: noteBefore.updatedAt } });
    await expectFingerprintConflict(latestFingerprintSnapshot);

    await db().productionScheduleOrderSupplement.update({ where: { csvDashboardRowId: fingerprintRow }, data: { plannedEndDate: date('2099-09-22'), updatedAt: supplementBefore.updatedAt } });
    await expectFingerprintConflict(latestFingerprintSnapshot);

    await db().productionSchedulePartProcessingType.update({ where: { csvDashboardId_fhincd: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fhincd: `${fingerprintFixture.prefix}-FINGERPRINT` } }, data: { processingType: 'P2', updatedAt: processingBefore.updatedAt } });
    await expectFingerprintConflict(latestFingerprintSnapshot);

    await db().productionScheduleProgress.update({ where: { csvDashboardRowId: fingerprintRow }, data: { isCompleted: true, updatedAt: progressBaseline.updatedAt } });
    await expectFingerprintConflict(latestFingerprintSnapshot);

    await db().productionScheduleSeibanDueDate.update({ where: { csvDashboardId_fseiban: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, fseiban: fingerprintFixture.fseiban } }, data: { dueDate: date('2099-09-22')!, updatedAt: originalSeibanBefore.updatedAt } });
    await expectFingerprintConflict(latestFingerprintSnapshot);

    const addedFixture = await createFixture();
    const [addedRow] = await addRows(addedFixture, [{ fseiban: addedFixture.fseiban, fhincd: `${addedFixture.prefix}-ADD`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20' }]);
    const addedDevice = addedFixture.devices[0]!;
    const addedSnapshot = await getDueDetail(addedDevice, addedFixture.fseiban);
    const addedSplit = await db().productionScheduleOrderSplit.create({ data: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, parentCsvDashboardRowId: addedRow, splitNo: 1, splitQuantity: 1 }, select: { id: true } });
    addedFixture.splitIds.push(addedSplit.id);
    await putDueScope(addedDevice, addedFixture.fseiban, addedSnapshot, { kind: 'seiban' }, '2099-09-25');
    expect(await db().productionScheduleGrindingPlanningBoardDueScope.count({ where: { siteKey: addedDevice.siteKey, fseiban: addedFixture.fseiban } })).toBe(1);
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: addedDevice.siteKey } })).toBe(1);

    const deletedFixture = await createFixture();
    const [deletedRow] = await addRows(deletedFixture, [{ fseiban: deletedFixture.fseiban, fhincd: `${deletedFixture.prefix}-DELETE`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20', splits: [{}] }]);
    const deletedDevice = deletedFixture.devices[0]!;
    const deletedSnapshot = await getDueDetail(deletedDevice, deletedFixture.fseiban);
    const deletedSplitId = deletedFixture.splitIds[0]!;
    await db().productionScheduleOrderSplit.delete({ where: { id: deletedSplitId } });
    await putDueScope(deletedDevice, deletedFixture.fseiban, deletedSnapshot, { kind: 'seiban' }, '2099-09-25');
    expect(await db().productionScheduleGrindingPlanningBoardDueScope.count({ where: { siteKey: deletedDevice.siteKey, fseiban: deletedFixture.fseiban } })).toBe(1);
    expect(await db().productionScheduleGrindingPlanningBoardOverride.count({ where: { siteKey: deletedDevice.siteKey } })).toBe(1);
    expect(deletedRow).toBeTruthy();
  });

  it('shows the seiban and processing dues in the detail by the bar rule: Excel wins over a scope saved before the Excel change', async () => {
    const fixture = await createFixture({ originalSeibanDue: '2099-09-20' });
    const [ordinaryRow, processingRow] = await addRows(fixture, [
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-ORDINARY`, productNo: '1', resourceCd: '305', processOrder: '1', dueDate: '2099-09-20' },
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-P1`, productNo: '2', resourceCd: '305', processOrder: '2', processingType: 'P1', dueDate: '2099-09-20' }
    ]);
    const excel = await addExcelDue(fixture, '2099-11-15', new Date('2000-01-01T00:00:00Z'));
    try {
      const device = fixture.devices[0]!;
      // Excel exists but the manual seiban due was entered after it: both the bar and the detail show the manual due.
      const initial = await getDueDetail(device, fixture.fseiban);
      expect(initial.alternate.dueDate).toBe('2099-09-20');
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === ordinaryRow).effectiveDueDate).toBe('2099-09-20');

      await putDueScope(device, fixture.fseiban, initial, { kind: 'seiban' }, '2099-10-05');
      const seibanSet = await getDueDetail(device, fixture.fseiban);
      await putDueScope(device, fixture.fseiban, seibanSet, { kind: 'processing', processingType: 'P1' }, '2099-10-01');
      const saved = await getDueDetail(device, fixture.fseiban);
      expect(saved.alternate.dueDate).toBe('2099-10-05');
      expect(saved.alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-10-01');

      // The Excel date changes after the scopes were saved: the bar shows Excel, and so must the detail.
      await excel.setChangedAt(new Date());
      const board = await getMainBoard(device);
      expect(itemFor(board, (item) => item.sourceRowId === ordinaryRow).effectiveDueDate).toBe('2099-11-15');
      expect(itemFor(board, (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-11-15');
      const afterExcel = await getDueDetail(device, fixture.fseiban);
      expect(afterExcel.alternate.dueDate).toBe('2099-11-15');
      expect(afterExcel.alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-11-15');
      expect(partFor(afterExcel.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-11-15');

      // SCAW terminals ignore Excel: the saved scopes still win there, on the bar and in the detail.
      const scawBoard = await getMainBoard(device, 'category=grinding&view=seiban&completionFilter=incomplete&pageSize=160&dueSource=scaw');
      expect(itemFor(scawBoard, (item) => item.sourceRowId === ordinaryRow).effectiveDueDate).toBe('2099-10-05');
      expect(itemFor(scawBoard, (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-10-01');
      const scaw = await getDueDetail(device, fixture.fseiban, '?dueSource=scaw');
      expect(scaw.alternate.dueDate).toBe('2099-10-05');
      expect(scaw.alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-10-01');

      // A new seiban due entered after the Excel change wins again on both. The older P1 due was made
      // inactive by Excel, so it counts as removed: the seiban due applies to the P1 rows too.
      await putDueScope(device, fixture.fseiban, afterExcel, { kind: 'seiban' }, '2099-10-08');
      const resavedBoard = await getMainBoard(device);
      expect(itemFor(resavedBoard, (item) => item.sourceRowId === ordinaryRow).effectiveDueDate).toBe('2099-10-08');
      expect(itemFor(resavedBoard, (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-10-08');
      const resaved = await getDueDetail(device, fixture.fseiban);
      expect(resaved.alternate.dueDate).toBe('2099-10-08');
      expect(resaved.alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-10-08');
      expect(partFor(resaved.alternate, `${fixture.prefix}-P1`).effectiveDueDate).toBe('2099-10-08');
      // SCAW terminals read the same stored dues: the seiban due saved later is on the P1 rows there too.
      const resavedScaw = await getDueDetail(device, fixture.fseiban, '?dueSource=scaw');
      expect(resavedScaw.alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-10-08');
      expect(itemFor(await getMainBoard(device, 'category=grinding&view=seiban&completionFilter=incomplete&pageSize=160&dueSource=scaw'), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-10-08');
    } finally {
      await excel.cleanup();
    }
  });

  it('returns a cleared processing due to the seiban due on the bar too, keeping the seiban due set time', async () => {
    const fixture = await createFixture({ originalSeibanDue: '2099-09-20' });
    const [processingRow] = await addRows(fixture, [
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-P1`, productNo: '1', resourceCd: '305', processOrder: '1', processingType: 'P1', dueDate: '2099-09-20' }
    ]);
    const excel = await addExcelDue(fixture, '2099-11-15', new Date('2000-01-01T00:00:00Z'));
    try {
      const device = fixture.devices[0]!;
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'seiban' }, '2099-10-05');
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'processing', processingType: 'P1' }, '2099-10-01');
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-10-01');
      const seibanScopeBefore = await db().productionScheduleGrindingPlanningBoardDueScope.findFirstOrThrow({ where: { siteKey: device.siteKey, fseiban: fixture.fseiban, scopeKind: 'seiban' } });

      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'processing', processingType: 'P1' }, '');
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-10-05');
      const cleared = await getDueDetail(device, fixture.fseiban);
      expect(cleared.alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-10-05');
      const seibanScopeAfter = await db().productionScheduleGrindingPlanningBoardDueScope.findFirstOrThrow({ where: { siteKey: device.siteKey, fseiban: fixture.fseiban, scopeKind: 'seiban' } });
      expect(seibanScopeAfter.updatedAt.getTime()).toBe(seibanScopeBefore.updatedAt.getTime());
      const processingItemKey = buildGrindingPlanningBoardRowItemId((await db().csvDashboardRow.findUniqueOrThrow({ where: { id: processingRow }, select: { rowData: true } })).rowData as Record<string, unknown>);
      const override = await db().productionScheduleGrindingPlanningBoardOverride.findUniqueOrThrow({ where: { csvDashboardId_siteKey_itemKey: { csvDashboardId: PRODUCTION_SCHEDULE_DASHBOARD_ID, siteKey: device.siteKey, itemKey: processingItemKey } } });
      expect(override.overrideDueDateSetAt?.getTime()).toBe(seibanScopeBefore.updatedAt.getTime());

      // Once Excel changes after the seiban due was set, the bar and the detail both fall back to Excel.
      await excel.setChangedAt(new Date());
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-11-15');
      expect((await getDueDetail(device, fixture.fseiban)).alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-11-15');
    } finally {
      await excel.cleanup();
    }
  });

  it('returns a cleared processing due to Excel on the bar when the seiban due it falls back to is older than Excel, even with the same date', async () => {
    const fixture = await createFixture({ originalSeibanDue: '2099-09-20' });
    const [processingRow] = await addRows(fixture, [
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-P1`, productNo: '1', resourceCd: '305', processOrder: '1', processingType: 'P1', dueDate: '2099-09-20' }
    ]);
    const excel = await addExcelDue(fixture, '2099-11-15', new Date('2000-01-01T00:00:00Z'));
    try {
      const device = fixture.devices[0]!;
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'seiban' }, '2099-10-05');
      await excel.setChangedAt(new Date());
      // The same date as the (now inactive) seiban due, saved after the Excel change.
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'processing', processingType: 'P1' }, '2099-10-05');
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-10-05');

      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'processing', processingType: 'P1' }, '');
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-11-15');
      expect((await getDueDetail(device, fixture.fseiban)).alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-11-15');
    } finally {
      await excel.cleanup();
    }
  });

  it('returns a cleared processing due to the original seiban due on the bar and in the detail when no planning seiban due exists', async () => {
    // Both original dues were entered after the Excel change, so the original seiban due is what the seiban shows.
    const fixture = await createFixture({ originalSeibanDue: '2099-09-20', originalProcessing: { P1: '2099-09-25' } });
    const [processingRow] = await addRows(fixture, [
      { fseiban: fixture.fseiban, fhincd: `${fixture.prefix}-P1`, productNo: '1', resourceCd: '305', processOrder: '1', processingType: 'P1', dueDate: '2099-09-25' }
    ]);
    const excel = await addExcelDue(fixture, '2099-11-15', new Date('2000-01-01T00:00:00Z'));
    try {
      const device = fixture.devices[0]!;
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'processing', processingType: 'P1' }, '2099-10-01');
      await putDueScope(device, fixture.fseiban, await getDueDetail(device, fixture.fseiban), { kind: 'processing', processingType: 'P1' }, '');
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-09-20');
      expect((await getDueDetail(device, fixture.fseiban)).alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-09-20');

      // An Excel change after the original seiban due sends both back to Excel.
      await excel.setChangedAt(new Date());
      expect(itemFor(await getMainBoard(device), (item) => item.sourceRowId === processingRow).effectiveDueDate).toBe('2099-11-15');
      expect((await getDueDetail(device, fixture.fseiban)).alternate.processingTypeDueDates.find((entry) => entry.processingType === 'P1')?.dueDate).toBe('2099-11-15');
    } finally {
      await excel.cleanup();
    }
  });
});
