import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import type { GrindingPlanningBoardResponse } from '@raspi-system/shared-types';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID, PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID } from '../../../../services/production-schedule/constants.js';
import { ciWorkerDatabaseUrl } from '../../../../test/ci-worker-database.js';

const url = process.env.TEST_DATABASE_URL?.trim() || ciWorkerDatabaseUrl();
const dedicated = url && url === process.env.DATABASE_URL &&
  !['/', '/borrow_return', '/postgres', '/template1'].includes(new URL(url).pathname);

it.skipIf(!dedicated)('matches every conditional HTTP page against a fresh selected-only Postgres read', async () => {
  const { prisma: db } = await import('../../../../lib/prisma.js');
  const { registerProductionScheduleGrindingPlanningBoardRoute: register } =
    await import('../grinding-planning-board.js');
  const { createInMemoryLeaderboardShellSnapshotStore: store } = await import('../../../../services/production-schedule/leaderboard/leaderboard-shell-snapshot.store.js');
  const { clearLeaderboardMaterializedWinnerCacheForTests } = await import('../../../../services/production-schedule/leaderboard/leaderboard-materialized-winner-cache.js');
  const { resolveSeibanMachineDisplayNamesBatched } = await import('../../../../services/production-schedule/seiban-machine-display-names.service.js');
  const { getOrCreateState, reusablePlanningPayloads, upsertProcessState } = await import('../../../../services/production-schedule/grinding-planning-board/state.js');
  const { updateGrindingPlanningBoardOverrides, updateGrindingPlanningBoardResourceOrderBulk } = await import('../../../../services/production-schedule/grinding-planning-board/write.js');
  const cache = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-cache.js');
  const reader = await import('../../../../services/production-schedule/grinding-planning-board/planning-source.js');
  const load = await import('../../../../services/production-schedule/grinding-planning-board-load-summary.js');
  const csvDashboardId = PRODUCTION_SCHEDULE_DASHBOARD_ID;
  const mailId = PRODUCTION_SCHEDULE_FKOJUNST_STATUS_MAIL_DASHBOARD_ID;
  const siteKey = randomUUID();
  const second = randomUUID();
  const different = randomUUID();
  let activeSite = siteKey;
  const key = { csvDashboardId, siteKey };
  const sites = { csvDashboardId, siteKey: { in: [siteKey, second, different] } };
  const { getResourceCategoryPolicy } = await import('../../../../services/production-schedule/policies/resource-category-policy.service.js');
  const tag = siteKey.slice(0, 8);
  const [a, b, c] = ['A', 'B', 'C'].map(f => tag + f);
  const fhincd = 'PART-' + tag;
  const seibans = [a, b, c, a];
  const hashes = seibans.map(() => randomUUID());
  const ids = seibans.map(() => randomUUID());
  const rowId = ids[0];
  const resourceName = 'reuse-' + siteKey;
  const now = new Date();
  const deps = {
    requireClientDevice: async () => ({ clientDevice: { id: activeSite }, clientKey: activeSite }),
    resolveLocationScopeContext: () => ({ siteKey: activeSite, deviceScopeKey: activeSite }),
    leaderboardShellSnapshotStore: store({ defaultTtlMs: 60000 })
  };
  const app = Fastify();
  await register(app, deps as Parameters<typeof register>[1]);
  const path = '/kiosk/production-schedule/grinding-planning-board';
  const headers = { 'x-planning-board-conditional': '1' };
  const query = { category: 'grinding', view: 'resource', includePieces: 'true', pageSize: '1' };
  const pages = async (extra: Record<string, string> = {}) => {
    const result: { body: string; etag: string; page: GrindingPlanningBoardResponse }[] = [];
    let next: Record<string, string> = {};
    for (;;) {
      const res = await app.inject({ url: path, headers, query: { ...query, ...extra, ...next } });
      expect(res.statusCode, res.body).toBe(200);
      const { snapshotId, ...page } = res.json<GrindingPlanningBoardResponse>();
      expect(res.headers.etag).toMatch(/^W\/"pb-/);
      expect(res.headers['x-planning-board-snapshot-id']).toBe(snapshotId);
      result.push({ body: JSON.stringify(page), etag: String(res.headers.etag), page: { ...page, snapshotId } });
      if (!page.nextCursor) return result;
      next = { cursor: page.nextCursor, snapshotId: snapshotId! };
    }
  };
  const { readPlanningLanes } = await import('../../../../services/production-schedule/grinding-planning-board/test-bars.js');
  const { savedPlanningLaneRevisions } = await import('../../../../services/production-schedule/grinding-planning-board/lane-revisions.js');
  const { readOverrideLanes } = await import('../../../../services/production-schedule/grinding-planning-board/override-lanes.js');
  const winners = vi.spyOn(await import('../../../../services/production-schedule/grinding-planning-board/source.js'), 'readWinnerRowsByFseibans');
  const delta = await import('../../../../services/production-schedule/grinding-planning-board/planning-source-delta.js');
  async function compareLane(expectedReads: string[][], mode: 'save' | 'complete' | 'test' | 'override' = 'save',
    resources = ['305'], ref?: GrindingPlanningBoardResponse['items'][number], laneSite = siteKey) {
    const read = () => db.$transaction(async tx => {
      const state = await getOrCreateState(laneSite, tx, 'grinding');
      const policy = await getResourceCategoryPolicy({ siteKey: laneSite }, tx);
      const current = mode === 'override' && ref
        ? (await readOverrideLanes({ client: tx, siteKey: laneSite, policy, laneCategory: 'grinding',
          requests: [{ itemId: ref.itemId, itemRevision: ref.itemRevision, alternateRank: 1 }],
          sourceRowIds: new Map([[ref.itemId, ref.sourceRowId]]) }, state, [ref.sourceRowId]))!.current
        : await readPlanningLanes(tx, laneSite, state, policy, undefined, resources, ref ? [ref.itemId, ref.itemId] : [],
          { category: 'grinding', placementOnly: mode === 'complete', extraRowIds: mode === 'complete' ? [rowId] : [],
            includeProgress: mode === 'test' });
      return { rowIds: current.rows.map(row => row.id).sort(), items: [...current.byItemId], progress: current.progressRows,
        revisions: savedPlanningLaneRevisions(current, current.byItemId.values(), [], resources, 'grinding') };
    });
    winners.mockClear();
    const warm = await read();
    expect(winners.mock.calls.map(call => call[1])).toEqual(expectedReads);
    const restore = cache.clearPlanningSourcesForTests();
    try {
      winners.mockClear();
      expect(await read()).toEqual(warm);
      expect(winners).toHaveBeenCalledOnce();
    } finally {
      restore();
    }
    return warm;
  }
  const source = vi.spyOn(reader, 'readPlanningSource');
  const prepare = vi.spyOn(cache, 'preparePlanningSource');
  const fullLoad = load.readGrindingPlanningBoardLoadSummary;
  const summary = vi.spyOn(load, 'readGrindingPlanningBoardLoadSummary');
  async function compare(read: 'all' | 'none' | 'added' | 'changed' | string[], extra: Record<string, string> = {}) {
    source.mockClear();
    prepare.mockClear();
    const warm = await pages(extra);
    if (Array.isArray(read)) expect(source).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fseibans: expect.arrayContaining(read), scopedWinners: true
    }));
    if (Array.isArray(read)) expect(source.mock.calls[0]![0].fseibans).toHaveLength(read.length);
    if (read === 'none') {
      expect(prepare).toHaveBeenCalledOnce();
      expect(source).not.toHaveBeenCalled();
    }
    if (read === 'added') expect(source).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fseibans: [c] }));
    if (read === 'changed') expect(source).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ fseibans: [a], scopedWinners: true }));
    if (read === 'all') expect(source).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fseibans: expect.arrayContaining(warm[0].page.registeredFseibans)
    }));
    // The reference takes the pre-reuse path, with independent winner, payload and load reads.
    const saved = deps.leaderboardShellSnapshotStore;
    deps.leaderboardShellSnapshotStore = store({ defaultTtlMs: 60000 });
    clearLeaderboardMaterializedWinnerCacheForTests();
    prepare.mockImplementationOnce(async ({ selected, order, generation, ...params }) => ({
      policy: await getResourceCategoryPolicy({ siteKey: params.siteKey }),
      source: await reader.readPlanningSource({ ...params, registeredFseibans: order, fseibans: selected,
        leaderboardGenerationToken: generation.leaderboardGeneration }),
      names: (await resolveSeibanMachineDisplayNamesBatched(order)).machineNames,
      retain: () => undefined
    }));
    if (extra.includeLoad !== 'false') summary.mockImplementationOnce(params => fullLoad({ ...params, cache: undefined }));
    const cold = await pages(extra);
    deps.leaderboardShellSnapshotStore = saved;
    expect(warm.map(({ body, etag }) => [body, etag])).toEqual(cold.map(({ body, etag }) => [body, etag]));
    const conditional = await app.inject({ url: path, query: { ...query, ...extra },
      headers: { ...headers, 'if-none-match': cold[0].etag } });
    expect(conditional.statusCode).toBe(304);
    return { ...warm[0].page, items: warm.flatMap(({ page }) => page.items) };
  }
  async function otherSite(read: 'all' | 'none' | 'added' | 'changed', site = second) {
    activeSite = site;
    reusablePlanningPayloads.get(deps.leaderboardShellSnapshotStore)?.clear();
    try {
      const result = await compare(read);
      expect(result.registeredFseibans).toEqual([c, a]);
      return result;
    } finally {
      activeSite = siteKey;
      reusablePlanningPayloads.get(deps.leaderboardShellSnapshotStore)?.clear();
    }
  }
  const changeState = async (seibanOrder: string[], alternatePartKeys: string[] = []) => {
    await db.productionScheduleGrindingPlanningBoardState.updateMany({
      where: key, data: { version: { increment: 1 }, seibanOrder, alternatePartKeys }
    });
    await upsertProcessState(db, key, 'grinding', { seibanOrder, alternatePartKeys, uncheckedFseibans: [] });
  };
  const where = { csvDashboardId, fseiban: a };
  const mailHash = randomUUID();
  const messages = ids.map(id => siteKey + id);
  try {
    for (const id of [csvDashboardId, mailId]) await db.csvDashboard.upsert({
      where: { id }, update: {}, create: { id, name: resourceName + id, columnDefinitions: [],
        templateType: 'TABLE', templateConfig: {}, ingestMode: 'DEDUP', dedupKeyColumns: ['FSEIBAN'] }
    });
    await db.productionScheduleResourceMaster.createMany({ data: ['305', '581'].map(resourceCd => ({
      resourceCd, resourceName, resourceClassCd: 'M02', resourceGroupCd: resourceCd === '305' ? 'IT' : 'S-2'
    })) });
    await db.productionScheduleGrindingPlanningBoardState.create({ data: { ...key, seibanOrder: [a, b] } });
    for (const id of [second, different]) {
      const other = { csvDashboardId, siteKey: id };
      await db.productionScheduleGrindingPlanningBoardState.create({ data: { ...other, seibanOrder: [c, a] } });
      await upsertProcessState(db, other, 'grinding', { seibanOrder: [c, a], alternatePartKeys: [], uncheckedFseibans: [] });
    }
    await db.productionScheduleResourceCategoryConfig.create({ data: {
      csvDashboardId, location: different, cuttingExcludedResourceCds: ['305']
    } });
    await changeState([a, b]);
    await db.csvDashboardRow.createMany({ data: seibans.map((fseiban, i) => ({
      id: ids[i], csvDashboardId, dataHash: hashes[i], occurredAt: now,
      rowData: { FSEIBAN: fseiban, FHINCD: fhincd, FSIGENCD: i === 3 ? '581' : '305',
        FKOJUN: '1', ProductNo: String(i + 1), FHINMEI: 'fixture', FSIGENSHOYORYO: '30' }
    })) });
    await db.productionScheduleRowSeen.createMany({ data: hashes.map(dataHash => ({ dataHash, lastSeenAt: now })) });
    await db.productionScheduleOrderSupplement.createMany({ data: ids.map((csvDashboardRowId, i) => ({
      csvDashboardRowId, csvDashboardId, sourceCsvDashboardId: siteKey, productNo: String(i + 1),
      resourceCd: i === 3 ? '581' : '305', processOrder: '1', plannedQuantity: 2, plannedEndDate: now
    })) });
    let board = await compare('all');
    expect(board.items).toHaveLength(2);
    expect(board.laneRevisions).toBeDefined();
    const initial = board;
    await compareLane([], 'save', ['305'], board.items[0]);
    await compareLane([], 'test');
    await compareLane([[c, a]], 'save', ['305'], undefined, different);
    await compareLane([], 'override', ['305'], board.items[0]);
    await compareLane([[a, b]], 'save', ['305', '581']);
    vi.spyOn(delta, 'readSourceDelta').mockResolvedValueOnce(undefined);
    await compareLane([[a, b]]);
    await compareLane([[c]], 'save', ['305'], undefined, second);
    await otherSite('added');
    await otherSite('all', different);
    await updateGrindingPlanningBoardResourceOrderBulk({ siteKey, sourceRevision: board.sourceRevision, resourceCd: '305',
      items: [...board.items].reverse().map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) });
    board = await compare('none');
    expect(board.items.map(item => item.itemId)).toEqual(initial.items.map(item => item.itemId).reverse());
    await otherSite('none');
    const continuation = { ...query, cursor: '1', snapshotId: initial.snapshotId! };
    const continued = await app.inject({ url: path, query: continuation, headers });
    expect(continued.json().items).toEqual(initial.items.slice(1));
    deps.leaderboardShellSnapshotStore.delete(initial.snapshotId!);
    expect((await app.inject({ url: path, query: continuation, headers })).statusCode).toBe(409);

    const item = board.items[0];
    await updateGrindingPlanningBoardOverrides({ siteKey, sourceRevision: board.sourceRevision,
      items: [{ itemId: item.itemId, itemRevision: item.itemRevision, due: { kind: 'date', date: '2030-01-23' } }] });
    await compare('none');
    await changeState([a, b], [JSON.stringify([a, fhincd, '1', '305'])]);
    expect((await compare('none')).alternatePartKeys).toHaveLength(1);
    await changeState([a, b]);
    const beforeCompletion = await compare('none');
    const { readMovedLaneItems } = await import('../../../../services/production-schedule/grinding-planning-board/read.js');
    const saved = await readPlanningLanes(db, siteKey, await getOrCreateState(siteKey, db, 'grinding'),
      await getResourceCategoryPolicy({ siteKey }), undefined, ['305'], [], { category: 'grinding', lockRows: false });
    const lane = () => readMovedLaneItems(db, siteKey, 'grinding', saved, '305', beforeCompletion.items);
    source.mockClear();
    const cached = await lane();
    expect(cached).toHaveLength(2);
    expect(source).not.toHaveBeenCalled();
    cache.clearPlanningSourcesForTests();
    expect(JSON.stringify(await lane())).toBe(JSON.stringify(cached));
    expect(source).toHaveBeenCalledOnce();
    reusablePlanningPayloads.get(deps.leaderboardShellSnapshotStore)?.clear();
    await compare('all');
    source.mockClear();
    await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: rowId, isCompleted: true } });
    await compareLane([], 'complete');
    await compareLane([]);
    expect(await lane()).toBeUndefined();
    expect(source).toHaveBeenCalledOnce();
    await compare('changed');
    await otherSite('added');
    await compare('none', { fseibans: a, completionFilter: 'complete', includeLoad: 'false' });
    expect((await compare('all', { plant: 'sendai' })).items.length).toBeGreaterThan(0);
    reusablePlanningPayloads.get(deps.leaderboardShellSnapshotStore)?.clear();
    await compare('none');
    await db.productionScheduleProgress.deleteMany({ where: { csvDashboardRowId: rowId } });
    await compare('changed');
    // Two terminals complete at once: the older timestamp commits after the board read the newer one.
    const newer = new Date();
    const older = new Date(newer.getTime() - 1000);
    await db.productionScheduleProgress.createMany({ data: [
      { csvDashboardId, csvDashboardRowId: rowId, isCompleted: false, updatedAt: older },
      { csvDashboardId, csvDashboardRowId: ids[1], isCompleted: true, updatedAt: newer }
    ] });
    const isDone = (page: Awaited<ReturnType<typeof compare>>) => page.items.find(i => i.sourceRowId === rowId)?.isCompleted;
    expect(isDone(await compare('all'))).toBe(false);
    await db.productionScheduleProgress.update({ where: { csvDashboardRowId: rowId }, data: { isCompleted: true, updatedAt: older } });
    expect(isDone(await compare('changed'))).toBe(true);
    await db.productionScheduleProgress.deleteMany({ where: { csvDashboardRowId: { in: [rowId, ids[1]] } } });
    await compare('all');

    await otherSite('none');
    const set = await db.productionScheduleSessakuPieceSet.create({ data: { ...where, fhincd, fsigencd: '305',
      fkojun: '1', productNo: '1', plannedQuantity: 2, nextPosition: 3,
      pieces: { create: [1, 2].map(position => ({ position, quantity: 1 })) } } });
    expect((await compare('none')).items.filter(i => i.pieceId)).toHaveLength(2);
    expect((await otherSite('none')).items.filter(i => i.pieceId)).toHaveLength(2);
    await db.productionScheduleSessakuPieceSet.update({ where: { id: set.id }, data: {
      version: { increment: 1 },
      pieces: { updateMany: { where: { position: 1 }, data: { isCompleted: true, completedAt: now } } }
    } });
    await compare('none');
    await otherSite('none');
    await db.productionScheduleSessakuPieceSet.delete({ where: { id: set.id } });
    await compare('none');
    await otherSite('none');
    await changeState([a, b, c]);
    await compare('none');
    await otherSite('none');
    await changeState([c, a, b]);
    await compare('none');
    await changeState([a, b]);
    await compare('none');

    await otherSite('none');
    const due = await db.productionScheduleSeibanDueDate.create({ data: { ...where, dueDate: now, updatedAt: new Date(0) } });
    await compare('changed');
    await db.productionScheduleSeibanDueDate.update({ where: { id: due.id }, data: { dueDate: new Date('2031-02-03') } });
    await compare('changed');
    await db.productionScheduleSeibanDueDate.delete({ where: { id: due.id } });
    await compare('changed');
    const part = await db.productionSchedulePartProcessingType.create({ data: { csvDashboardId, fhincd, processingType: 'LSLH' } });
    await compare('all');
    await db.productionSchedulePartProcessingType.update({ where: { id: part.id }, data: { processingType: 'OTHER' } });
    await compare('all');
    await db.productionSchedulePartProcessingType.delete({ where: { id: part.id } });
    await compare('all');
    const status = await db.productionScheduleFkojunstMailStatus.create({ data: {
      csvDashboardId, csvDashboardRowId: rowId, sourceCsvDashboardId: siteKey, fkojun: '1', fkoteicd: '305',
      fsezono: '1', statusCode: '1', sourceUpdatedAt: now, updatedAt: new Date(0)
    } });
    await compare('changed');
    await db.productionScheduleFkojunstMailStatus.delete({ where: { id: status.id } });
    await compare('changed');
    await db.csvDashboardRow.create({ data: { csvDashboardId: mailId, occurredAt: now, dataHash: mailHash,
      rowData: { FSEZONO: '1', FKOJUN: '2', FKOTEICD: '305' } } });
    await compare('none');
    await db.csvDashboardRow.deleteMany({ where: { dataHash: mailHash } });
    await compare('none');
    // Keep the display snapshot while another writer changes placement, CSV content and the winner.
    const displayed = await compareLane([]);
    const reorder = () => updateGrindingPlanningBoardResourceOrderBulk({ siteKey, resourceCd: '305', laneCategory: 'grinding',
      sourceRevision: 'board', laneRevisions: displayed.revisions,
      items: displayed.items.map(([, item]) => item).sort((x, y) => y.alternateRank! - x.alternateRank!)
        .map(item => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) });
    const saves = await Promise.allSettled([reorder(), reorder()]);
    expect(saves.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(saves.find(result => result.status === 'rejected')).toMatchObject({ reason: { statusCode: 409 } });
    const before = await compareLane([]);
    const moved = before.items.find(([, item]) => item.fseiban === a)![1];
    await db.productionScheduleGrindingPlanningBoardOverride.update({
      where: { csvDashboardId_siteKey_itemKey: { ...key, itemKey: moved.itemId } },
      data: { overrideResourceCd: '582', version: { increment: 1 } }
    });
    const inbound = await compareLane([], 'save', ['582']);
    expect(inbound.rowIds).toEqual([rowId]);
    const data = { FSEIBAN: a, FHINCD: fhincd, FSIGENCD: '305', FKOJUN: '1', ProductNo: '1',
      FSIGENSHOYORYO: '77', extra: 'raw CSV' };
    await db.csvDashboardRow.update({ where: { id: rowId }, data: { rowData: data } });
    const changed = await compareLane([[a]], 'save', ['305', '582']);
    expect(changed.items.find(([, item]) => item.sourceRowId === rowId)?.[1].originalRequiredMinutes).toBe(77);
    const replacement = randomUUID();
    hashes.push(randomUUID());
    await db.productionScheduleRowSeen.create({ data: { dataHash: hashes.at(-1)!, lastSeenAt: now } });
    await db.csvDashboardRow.create({ data: { id: replacement, csvDashboardId, occurredAt: now,
      createdAt: new Date('2098-01-01'), dataHash: hashes.at(-1), rowData: data } });
    const replaced = await compareLane([[a]], 'save', ['305', '582']);
    expect(replaced.rowIds).toContain(replacement);
    expect(replaced.rowIds).not.toContain(rowId);
    await expect(updateGrindingPlanningBoardResourceOrderBulk({ siteKey, resourceCd: '582', laneCategory: 'grinding',
      sourceRevision: 'board', laneRevisions: inbound.revisions,
      items: inbound.items.map(([, item]) => ({ itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version })) }))
      .rejects.toMatchObject({ statusCode: 409 });
    await db.csvDashboardRow.updateMany({ where: { id: { in: [rowId, replacement] } }, data: { supersededAt: now } });
    expect((await compareLane([[a]], 'save', ['305', '582'])).rowIds).toEqual([ids[1]]);
    await db.csvDashboardIngestRun.createMany({ data: messages.slice(0, 1).map(messageId => ({
      csvDashboardId, messageId, status: 'COMPLETED' as const, scheduleDayCompletedAt: now, sourceReceivedAt: new Date('2099-01-01')
    })) });
    await compareLane([[a, b]]);
    expect((await compare('all')).items).toHaveLength(0);

    const prior = new Date('2099-01-01T00:00:00+09:00');
    const next = new Date('2099-01-02T00:00:00+09:00');
    const dayRows = ['stay', 'drop', 'return', 'edit', 'done'].map((name, i) => ({
      id: randomUUID(), csvDashboardId, occurredAt: now, dataHash: randomUUID(),
      rowData: { ...data, FSEIBAN: tag + name, ProductNo: String(i + 10) }
    }));
    hashes.push(...dayRows.map(r => r.dataHash));
    await db.csvDashboardRow.createMany({ data: dayRows });
    await db.productionScheduleRowSeen.createMany({ data: dayRows.map(({ dataHash }, i) => ({
      dataHash, lastSeenAt: i === 2 ? now : prior
    })) });
    await db.productionScheduleProgress.create({ data: { csvDashboardId, csvDashboardRowId: dayRows[4]!.id, isCompleted: true } });
    const order = dayRows.map(r => r.rowData.FSEIBAN);
    await changeState(order);
    cache.clearPlanningSourcesForTests();
    await compare('all');
    const outside = Array.from({ length: 401 }, (_, i) => ({
      csvDashboardId, occurredAt: now, dataHash: randomUUID(), rowData: { ...data, FSEIBAN: tag + i }
    }));
    hashes.push(...outside.map(r => r.dataHash));
    await db.csvDashboardRow.createMany({ data: outside });
    await compare('none');
    await db.productionScheduleRowSeen.updateMany({
      where: { dataHash: { in: [0, 2, 3].map(i => dayRows[i]!.dataHash) } }, data: { lastSeenAt: next }
    });
    const edit = dayRows[3]!;
    await db.csvDashboardRow.update({ where: { id: edit.id }, data: { rowData: { ...edit.rowData, FSIGENSHOYORYO: '88' } } });
    await db.csvDashboardIngestRun.create({ data: {
      csvDashboardId, messageId: messages[1]!, status: 'COMPLETED', scheduleDayCompletedAt: next, sourceReceivedAt: next
    } });
    await compare(order.slice(1));

    const following = new Date('2099-01-03T00:00:00+09:00');
    await db.productionScheduleRowSeen.updateMany({
      where: { dataHash: { in: [0, 2].map(i => dayRows[i]!.dataHash) } }, data: { lastSeenAt: following }
    });
    // Build the source after the last import, so only the day switch is left to explain.
    await db.csvDashboardRow.update({ where: { id: edit.id }, data: { rowData: { ...edit.rowData, FSIGENSHOYORYO: '99' } } });
    await compare([edit.rowData.FSEIBAN]);
    await db.$transaction([
      db.csvDashboardIngestRun.create({ data: {
        csvDashboardId, messageId: messages[2]!, status: 'COMPLETED', scheduleDayCompletedAt: following, sourceReceivedAt: following
      } }),
      db.$executeRaw`SELECT "bump_production_schedule_raw_revision"()`
    ]);
    await compare([edit.rowData.FSEIBAN]);
  } finally {
    vi.restoreAllMocks();
    cache.clearPlanningSourcesForTests();
    await app.close();
    await db.csvDashboardIngestRun.deleteMany({ where: { csvDashboardId, messageId: { in: messages } } });
    await db.productionScheduleGrindingPlanningBoardOverride.deleteMany({ where: key });
    await db.productionScheduleGrindingPlanningBoardState.deleteMany({ where: sites });
    await db.productionScheduleResourceCategoryConfig.deleteMany({ where: { csvDashboardId, location: different } });
    await db.productionScheduleGrindingPlanningBoardLaneVersion.deleteMany({ where: { siteKey } });
    await db.productionScheduleSessakuPieceSet.deleteMany({ where });
    await db.productionSchedulePartProcessingType.deleteMany({ where: { csvDashboardId, fhincd } });
    await db.productionScheduleSeibanDueDate.deleteMany({ where });
    await db.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: hashes } } });
    await db.csvDashboardRow.deleteMany({ where: { dataHash: { in: [...hashes, mailHash] } } });
    await db.productionScheduleResourceMaster.deleteMany({ where: { resourceName } });
  }
}, 180000);
