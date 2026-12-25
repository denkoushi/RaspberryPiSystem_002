import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { expect, vi } from 'vitest';
import { sha256Hex } from '../../../lib/sha256.js';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID as csvDashboardId,
  PRODUCTION_SCHEDULE_SEIBAN_MACHINE_NAME_SUPPLEMENT_DASHBOARD_ID as machine } from '../constants.js';
import * as board from '../grinding-planning-board.service.js';
import * as loads from '../grinding-planning-board-load-summary.js';
import * as source from '../grinding-planning-board/planning-source.js';
import * as delta from '../grinding-planning-board/planning-source-delta.js';
import { clearPlanningSourcesForTests } from '../grinding-planning-board/planning-source-cache.js';
import { clearLeaderboardMaterializedWinnerCacheForTests } from '../leaderboard/leaderboard-materialized-winner-cache.js';

type Request = Parameters<typeof board.getGrindingPlanningBoard>[0];
type Store = NonNullable<Request['snapshotStore']>;
type Fixture = { siteKey: string; seibans: string[]; rowIds: string[] };

export async function compareIncrementalBoard(db: PrismaClient, f: Fixture, store: () => Store,
  scenario: 'edits' | 'random' | 'presence' | 'transactions' | 'general' | 'dCompany' | 'registration') {
  const { siteKey } = f;
  const a = f.seibans[0]!, b = f.seibans[1]!;
  const id = f.rowIds[0]!;
  const row = { csvDashboardId, csvDashboardRowId: id };
  const initial = await db.csvDashboardRow.findUniqueOrThrow({ where: { id } });
  const data = initial.rowData as Record<string, string>;
  const warm = store();
  const defaults = { category: 'grinding', view: 'resource', completionFilter: 'all',
    includePieces: true, includeLoad: true, pageSize: 1 } as const;

  async function pages(snapshotStore: Store, options: Partial<Request>) {
    const results = [];
    let snapshotId: string | undefined;
    let cursor = 0;
    for (;;) {
      const conditions = { ...defaults, ...options, cursor };
      const { snapshotId: handle, ...page } = await board.getGrindingPlanningBoard({
        siteKey, ...conditions, snapshotStore, snapshotId
      });
      if (snapshotId) expect(handle).toBe(snapshotId);
      snapshotId = handle;
      const etag = `W/"pb-${sha256Hex(JSON.stringify({ siteKey, conditions, page })).slice(0, 32)}"`;
      results.push({ page, etag });
      if (page.nextCursor == null) return results;
      cursor = Number(page.nextCursor);
      expect(cursor).toBe(results.length);
    }
  }

  async function cold(options: Partial<Request> = {}) {
    const restore = clearPlanningSourcesForTests();
    clearLeaderboardMaterializedWinnerCacheForTests();
    const summarize = loads.readGrindingPlanningBoardLoadSummary;
    const spy = vi.spyOn(loads, 'readGrindingPlanningBoardLoadSummary')
      .mockImplementation(input => summarize({ ...input, cache: undefined }));
    try {
      return await pages(store(), options);
    } finally {
      spy.mockRestore();
      restore();
    }
  }

  async function check(options: Partial<Request> = {}) {
    const actual = await pages(warm, options);
    expect(actual).toEqual(await cold(options));
    return actual;
  }

  clearPlanningSourcesForTests();
  async function checkScoped(options: Partial<Request>, expected: string[]) {
    const read = vi.spyOn(source, 'readPlanningSource');
    const winners = await import('../row-resolver/max-product-no-winner-materialization.js');
    const all = vi.spyOn(winners, 'fetchMaxProductNoWinnerRowIdsForDashboard');
    try {
      const actual = await pages(warm, options);
      expect(read.mock.calls.map(([p]) => [p.fseibans, p.scopedWinners])).toEqual(expected.map(f => [[f], true]));
      expect(all.mock.calls.filter(([p]) => !p.filter)).toEqual([]);
      expect(actual).toEqual(await cold(options));
      return actual;
    } finally { read.mockRestore(); all.mockRestore(); }
  }

  if (scenario === 'registration') {
    const options = { includeLoad: false };
    for (let count = 1; count <= f.seibans.length; count++) {
      const seibanOrder = f.seibans.slice(0, count);
      await db.productionScheduleGrindingPlanningBoardState.updateMany({ where: { siteKey },
        data: { seibanOrder, version: { increment: 1 } } });
      const result = count === 1 ? await check(options) : await checkScoped(options, [seibanOrder[count - 1]!]);
      expect(result[0]!.page.registeredFseibans).toEqual(seibanOrder);
      expect(result).toHaveLength(count);
    }
    return;
  }

  const start = await check();
  expect(start).toHaveLength(4);
  expect(start[0]!.page.laneRevisions).toBeDefined();
  const progress = db.productionScheduleProgress;
  const complete = (isCompleted: boolean) => progress.upsert({ where: { csvDashboardRowId: id },
    create: { ...row, isCompleted }, update: { isCompleted } });
  const note = (dueDate: Date) => db.productionScheduleRowNote.updateMany({ where: row, data: { dueDate } });
  const change = (FSEIBAN: string) => db.csvDashboardRow.update({ where: { id }, data: { rowData: { ...data, FSEIBAN } } });

  if (scenario === 'general' || scenario === 'dCompany') {
    const options = { scheduleSource: scenario, includeLoad: false } as const;
    const meetingDate = new Date('2026-09-09');
    const run = await db.productionScheduleDScheduleMinutesImportRun.create({ data: {
      gmailMessageId: siteKey, subject: siteKey, filename: siteKey, meetingDate, receivedAt: meetingDate,
      status: 'COMPLETED', warnings: [], autoRegisteredSeibans: [],
      kindMemberships: { create: [a, b].map(fseiban => ({ csvDashboardId, fseiban, lastMeetingDate: meetingDate,
        kind: (fseiban === a) === (scenario === 'general') ? 'D_COMPANY' : 'INTERNAL' })) }
    } });
    try {
      const lane = (results: Awaited<ReturnType<typeof pages>>) => {
        expect(results.flatMap(r => r.page.items.map(item => item.fseiban))).toEqual([b, b]);
        const revision = results[0]!.page.laneRevisions?.['305'];
        expect(revision).toBeDefined();
        return revision;
      };
      let previous = lane(await check(options));
      async function changed(expected: string[]) {
        const next = lane(await checkScoped(options, expected));
        expect(next).not.toBe(previous);
        previous = next;
      }
      await complete(true);
      await changed([a]);
      await db.csvDashboardRow.update({ where: { id }, data: { rowData: { ...data, FKOJUN: '9' } } });
      await changed([a]);
      await db.productionScheduleSessakuPieceSet.create({ data: {
        csvDashboardId, fseiban: a, fhincd: a, fsigencd: '305', fkojun: '9', productNo: '1',
        pieces: { create: [{ position: 1, quantity: 2 }, { position: 2, quantity: 3 }] }
      } });
      await changed([]);
    } finally {
      await db.productionScheduleDScheduleMinutesKindMembership.deleteMany({ where: { lastSourceRunId: run.id } });
      await db.productionScheduleDScheduleMinutesImportRun.delete({ where: { id: run.id } });
    }
    return;
  }

  if (scenario === 'random') {
    let seed = 12345;
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
    for (let i = 0; i < 20; i++) {
      const index = random() % 5;
      if (index < 2) await complete(Boolean(index));
      else if (index === 2) await note(new Date(Date.UTC(2026, 11, random() % 28 + 1)));
      else await change(index === 3 ? a : b);
      await check();
    }
    return;
  }

  if (scenario === 'presence') {
    const seen = db.productionScheduleRowSeen;
    const hashes = (await db.csvDashboardRow.findMany({ where: { id: { in: f.rowIds } } })).map(r => r.dataHash!);
    const midnight = new Date('2099-01-01T15:00:00Z');
    const earlier = new Date(+midnight - 1);
    const later = new Date(+midnight + 86400000);
    try {
      await seen.createMany({ data: hashes.map(dataHash => ({ dataHash,
        lastSeenAt: dataHash === initial.dataHash ? earlier : midnight })) });
      await check();
      await db.csvDashboardIngestRun.createMany({ data: hashes.slice(0, 1).map(messageId => ({
        csvDashboardId, status: 'COMPLETED', messageId, sourceReceivedAt: midnight, scheduleDayCompletedAt: midnight
      })) });
      expect(await check()).toHaveLength(3);
      // An ongoing import must not affect the earlier reader.
      const where = { dataHash: { in: hashes } };
      await db.$transaction(async tx => {
        await tx.productionScheduleRowSeen.updateMany({ where, data: { lastSeenAt: later } });
        expect(await pages(warm, {})).toHaveLength(3);
      });
      expect(await check()).toHaveLength(4);
      await seen.update({ where: { dataHash: initial.dataHash! }, data: { lastSeenAt: earlier } });
      expect(await check()).toHaveLength(3);
      const { recordScheduleRowsSeen } = await import('../schedule-row-seen.service.js');
      await Promise.all([recordScheduleRowsSeen(hashes, later), recordScheduleRowsSeen(hashes, new Date(+later + 86400000))]);
      expect(await check()).toHaveLength(4);
    } finally {
      await db.csvDashboardIngestRun.deleteMany({ where: { csvDashboardId, messageId: { in: hashes } } });
      await seen.deleteMany({ where: { dataHash: { in: hashes } } });
    }
    return;
  }

  if (scenario === 'transactions') {
    const readSource = source.readPlanningSource;
    const compareSnapshots = delta.isSourceUnchanged;
    const joined = vi.spyOn(delta, 'isSourceUnchanged');
    let second: ReturnType<typeof pages> | undefined;
    clearPlanningSourcesForTests();
    const shared = store();
    const firstRead = vi.spyOn(source, 'readPlanningSource').mockImplementationOnce(async params => {
      await db.$executeRaw`SELECT pg_current_xact_id()`;
      const compared = new Promise<void>(resolve => {
        joined.mockImplementationOnce(async (...args) => {
          const result = await compareSnapshots(...args);
          setTimeout(resolve, 50);
          return result;
        });
      });
      second = pages(shared, { pageSize: 100 });
      await compared;
      return readSource(params);
    });
    try {
      const first = await pages(shared, { pageSize: 100 });
      expect(await second).toEqual(first);
      expect(firstRead).toHaveBeenCalledTimes(1);
    } finally { firstRead.mockRestore(); joined.mockRestore(); }
    await check();
    const blue = clearPlanningSourcesForTests();
    const green = store();
    await pages(green, {});
    await db.$transaction(async tx => {
      await tx.productionScheduleRowNote.updateMany({ where: row, data: { dueDate: new Date('2027-05-01') } });
      await db.productionScheduleExternalCompletion.create({ data: { ...row, isExternallyCompleted: true } });
      expect(await pages(green, {})).toEqual(await cold());
    });
    expect(await pages(green, {})).toEqual(await cold());
    blue();
    const before = await check();
    const snapshot = delta.readSourceSnapshot;
    const barrier = vi.spyOn(delta, 'readSourceSnapshot').mockImplementationOnce(async client => {
      const token = await snapshot(client);
      await complete(true);
      return token;
    });
    try {
      expect(await pages(warm, {})).toEqual(before);
    } finally { barrier.mockRestore(); }
    await check();
    await complete(false);
    await note(new Date('2027-08-01'));
    await db.$executeRaw`DELETE FROM "ProductionSchedulePlanningSourceChange"
      WHERE source = 'ProductionScheduleRowNote' AND fseiban = ${a}`;
    const reread = vi.spyOn(source, 'readPlanningSource');
    try {
      await pages(warm, {});
      expect(reread.mock.calls[0]![0].fseibans).toEqual([a, b]);
    } finally { reread.mockRestore(); }
    await check();
    return;
  }

  const items = start.flatMap(r => r.page.items).reverse();
  const first = start[0]!.page;
  await board.updateGrindingPlanningBoardResourceOrderBulk({ siteKey, sourceRevision: first.sourceRevision,
    resourceCd: '305', items: items.map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) });
  const moved = (await check())[0]!.page;
  const item = moved.items[0]!;
  await board.updateGrindingPlanningBoardOverrides({ siteKey, sourceRevision: moved.sourceRevision,
    items: [{ itemId: item.itemId, itemRevision: item.itemRevision, resourceCd: '581' }] });
  await check();
  const noLoad = { includeLoad: false };
  await check(noLoad);
  await complete(true);
  await checkScoped(noLoad, [a]);
  await check();
  await complete(false);
  await check();
  await progress.create({ data: { csvDashboardId, csvDashboardRowId: f.rowIds[1]!, isCompleted: true } });
  await check();
  await progress.update({ where: { csvDashboardRowId: id }, data: { isCompleted: true, updatedAt: new Date(0) } });
  await check();
  await progress.delete({ where: { csvDashboardRowId: id } });
  await check();
  const set = await db.productionScheduleSessakuPieceSet.create({ data: {
    csvDashboardId, fseiban: a, fhincd: a, fsigencd: '305', fkojun: '1', productNo: '1',
    pieces: { create: [{ position: 1, quantity: 2 }, { position: 2, quantity: 3 }] }
  } });
  await check();
  await db.productionScheduleSessakuPieceSet.delete({ where: { id: set.id } });
  await check();
  for (const seibanOrder of [[b], [b, a], [a, b]]) {
    await db.productionScheduleGrindingPlanningBoardState.updateMany({ where: { siteKey },
      data: { seibanOrder, version: { increment: 1 } } });
    expect((await check())[0]!.page.registeredFseibans).toEqual(seibanOrder);
  }
  for (const checked of [true, false]) {
    const current = (await pages(warm, {}))[0]!.page;
    await board.updateGrindingPlanningBoardSeibanChecks({ siteKey, process: 'grinding', sourceRevision: current.sourceRevision,
      uncheckedFseibans: [], alternateChange: { keys: [JSON.stringify([a, a, '1', '305'])], checked } });
    await check();
  }
  await note(new Date('2027-01-01'));
  await check();
  await db.productionScheduleRowNote.deleteMany({ where: row });
  await check();
  const due = await db.productionScheduleSeibanDueDate.create({ data: { csvDashboardId, fseiban: a, dueDate: new Date('2027-01-02') } });
  await check();
  await db.productionScheduleSeibanDueDate.delete({ where: { id: due.id } });
  await check();
  const types = db.productionSchedulePartProcessingType;
  const part = await types.create({ data: { csvDashboardId, fhincd: a, processingType: 'A' } });
  try {
    await check();
    await types.update({ where: { id: part.id }, data: { processingType: 'B' } });
    await check();
  } finally { await types.delete({ where: { id: part.id } }); }
  await check();
  const mail = db.productionScheduleFkojunstMailStatus;
  const status = await mail.create({ data: { ...row, sourceCsvDashboardId: siteKey, fkojun: '1',
    fkoteicd: '305', fsezono: '1', statusCode: 'C', sourceUpdatedAt: new Date() } });
  await check();
  await mail.update({ where: { id: status.id }, data: { statusCode: 'X' } });
  await check();
  await mail.delete({ where: { id: status.id } });
  await check();
  const names = db.productionScheduleSeibanMachineNameSupplement;
  const name = await names.create({ data: { sourceCsvDashboardId: machine, fseiban: a, machineName: 'A' } });
  try {
    await check();
    await db.$executeRaw`UPDATE "ProductionScheduleSeibanMachineNameSupplement" SET "machineName"='B' WHERE id=${name.id}`;
    expect((await check())[0]!.page.machineNames?.[a]).toBe('B');
  } finally { await names.delete({ where: { id: name.id } }); }
  await check();
  for (const FSEIBAN of [b, ' ' + b + ' ', '　' + a + '　', a]) {
    await change(FSEIBAN);
    await check();
  }
  const winner = await db.csvDashboardRow.create({ data: { csvDashboardId, occurredAt: new Date(),
    dataHash: randomUUID(), rowData: { ...data, ProductNo: '5', FHINMEI: 'replacement' } } });
  f.rowIds.push(winner.id);
  await db.csvDashboardRow.update({ where: { id }, data: { supersededAt: new Date() } });
  const replaced = (await check()).flatMap(result => result.page.items.map(i => i.sourceRowId));
  expect(replaced).toContain(winner.id);
  expect(replaced).not.toContain(id);
  await db.csvDashboardRow.update({ where: { id: winner.id }, data: { supersededAt: new Date() } });
  await check();
  await check({ plant: 'sendai' });
  await check({ scheduleSource: 'general' });
  await check({ completionFilter: 'complete', fseibans: [b] });
  await check({ plant: 'sendai' });
  await check();
}
