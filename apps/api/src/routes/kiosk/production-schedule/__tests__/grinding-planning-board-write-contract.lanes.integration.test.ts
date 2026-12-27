import { beforeEach, describe, expect, it } from 'vitest';

import type {
  GrindingPlanningBoardItem,
  GrindingPlanningBoardOverridesResponse,
  GrindingPlanningBoardResponse,
  GrindingPlanningBoardTestBarMutationResponse
} from '@raspi-system/shared-types';

import { PRODUCTION_SCHEDULE_DASHBOARD_ID as dashboardId } from '../../../../services/production-schedule/constants.js';

import {
  describeDatabase,
  prisma,
  splitPieces,
  app,
  site,
  seiban,
  part,
  rowIds,
  request,
  board,
  itemFor,
  expectConflict,
  registerWriteContractHooks
} from './grinding-planning-board-write-contract.fixture.js';

describeDatabase('planning board HTTP write contract (real Postgres)', () => {
  registerWriteContractHooks();

  describe('lane revisions across terminals', () => {
    beforeEach(async () => {
      await prisma.productionScheduleResourceMaster.createMany({ data: ['1', '2'].map(resourceCd => ({
        resourceCd, resourceName: site, resourceClassCd: 'M02', resourceGroupCd: 'IT'
      })) });
      const row = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[1] } });
      await prisma.csvDashboardRow.update({ where: { id: row.id }, data: { rowData: { ...(row.rowData as object), FSIGENCD: '2' } } });
    });

    it.each(['rank', 'test bar', 'auto split'] as const)('allows a save after a different lane changes its %s', async (change) => {
      await exerciseLaneChange('2', change, 200);
    });

    it.each(['rank', 'test bar', 'auto split', 'move in'] as const)('rejects a save after the same lane changes its %s', async (change) => {
      await exerciseLaneChange('1', change, 409);
    });

    // #3361: a row superseded by an order renumbering is off the board, so it must not count in the saved lane revision either.
    async function addSupersededRow(productNo: string, supplement = true) {
      const superseded = await prisma.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date('2026-11-10T00:00:00Z'), dataHash: `${site}-superseded-${productNo}`,
        supersededAt: new Date('2026-11-11T00:00:00Z'),
        rowData: { FSEIBAN: seiban, FHINCD: part, FSIGENCD: '1', FKOJUN: '1', ProductNo: productNo, FSIGENSHOYORYO: '100' }
      } });
      rowIds.push(superseded.id);
      if (supplement) await prisma.productionScheduleOrderSupplement.create({ data: {
        csvDashboardId: dashboardId, csvDashboardRowId: superseded.id, sourceCsvDashboardId: site,
        productNo, resourceCd: '1', processOrder: '1', plannedQuantity: 5, plannedEndDate: new Date('2026-11-20T00:00:00Z')
      } });
      return superseded.id;
    }

    function expectSavedLane(saved: Awaited<ReturnType<typeof request>>, current: GrindingPlanningBoardResponse) {
      expect(saved.statusCode, saved.body).toBe(200);
      const revision = saved.json<{ laneRevisions?: Record<string, string> }>().laneRevisions?.['1'];
      expect(revision).toEqual(expect.any(String));
      expect(revision).toBe(current.laneRevisions?.['1']);
    }

    const laneChanges = [
      ['rank', 'excel'], ['rank', 'scaw'], ['test bar', 'excel'], ['move in', 'excel'], ['override move', 'excel'], ['reorder', 'excel'], ['split', 'excel']
    ] as const;

    /** Saves one kind of change on lane 1 while `hiddenId` is off the board, and checks the saved lane revision against a fresh read. */
    async function saveLaneChange(change: typeof laneChanges[number][0], dueSource: 'excel' | 'scaw', hiddenId: string) {
      let initial = await board(dueSource, true);
      expect(initial.items.some((item) => item.sourceRowId === hiddenId)).toBe(false);
      if (change === 'split') {
        const item = itemFor(initial);
        const split = await splitPieces({ siteKey: site, parentItemId: item.itemId, itemRevision: item.itemRevision,
          expectedPieceSetVersion: item.pieceSetVersion ?? 0, quantities: [2, 3] });
        expect(split.pieces).toHaveLength(2);
        initial = await board(dueSource, true);
      }
      const body = { sourceRevision: initial.sourceRevision, laneRevisions: initial.laneRevisions, ...(dueSource === 'scaw' ? { dueSource } : {}) };
      const moving = reference(itemFor(initial, rowIds[1]));
      const saved = change === 'rank' || change === 'split' ? await request('PUT', '/rank', { ...body, ...reference(itemFor(initial)), alternateRank: 5 })
        : change === 'test bar' ? await request('POST', '/test-bars', { ...body, resourceCd: '1', minutes: 20 })
        : change === 'move in' ? await request('PUT', '/resource-move', { ...body, move: { ...moving, resourceCd: '1' }, items: [moving] })
        : change === 'override move' ? await request('PUT', '/overrides', { ...body, items: [{ ...moving, resourceCd: '1' }] })
        : await request('PUT', '/resource-order/bulk', { ...body, resourceCd: '1', items: [reference(itemFor(initial))] });
      expectSavedLane(saved, await board(dueSource, true));
    }

    it.each(laneChanges)('accepts a %s save (%s due) on a lane that holds a superseded order row', async (change, dueSource) => {
      await saveLaneChange(change, dueSource, await addSupersededRow('9'));
    });

    it('keeps the live row and accepts a save when a newer superseded row shares its whole row key', async () => {
      // Counted after ranking instead of before, the superseded row would win the key and hide the live row.
      // The live row's supplement already holds this order number, so the superseded row gets none.
      const supersededId = await addSupersededRow('1', false);
      const initial = await board('excel', true);
      expect(initial.items.some((item) => item.sourceRowId === supersededId)).toBe(false);
      const saved = await request('PUT', '/rank', { sourceRevision: initial.sourceRevision, laneRevisions: initial.laneRevisions,
        ...reference(itemFor(initial)), alternateRank: 5 });
      expectSavedLane(saved, await board('excel', true));
    });

    it('still rejects a save after another terminal changes a lane that holds a superseded order row', async () => {
      await addSupersededRow('9');
      const initial = await board('excel', true);
      const body = { sourceRevision: initial.sourceRevision, laneRevisions: initial.laneRevisions };
      const changed = await request('PUT', '/rank', { ...body, ...reference(itemFor(initial)), alternateRank: 17 }, 'B');
      expect(changed.statusCode, changed.body).toBe(200);
      expectConflict(await request('POST', '/test-bars', { ...body, resourceCd: '1', minutes: 20 }), 'STALE_PLANNING_BOARD_LANE');
    });

    // The board hides any row (finished or not) that the last complete day of schedule mail no longer carried.
    async function withPresenceCutoff(latestComplete: boolean, run: (droppedId: string) => Promise<void>) {
      const earlierDay = new Date('2099-01-01T01:00:00Z');
      const latestDay = new Date('2099-01-01T23:00:00Z');
      const latestCutoff = new Date('2099-01-01T15:00:00Z'); // 2099-01-02 00:00 JST
      const dropped = await prisma.csvDashboardRow.create({ data: {
        csvDashboardId: dashboardId, occurredAt: new Date('2026-11-10T00:00:00Z'), dataHash: `${site}-dropped`,
        rowData: { FSEIBAN: seiban, FHINCD: `${part}-dropped`, FSIGENCD: '1', FKOJUN: '1', ProductNo: '7', FSIGENSHOYORYO: '100' }
      } });
      rowIds.push(dropped.id);
      await prisma.productionScheduleOrderSupplement.create({ data: {
        csvDashboardId: dashboardId, csvDashboardRowId: dropped.id, sourceCsvDashboardId: site,
        productNo: '7', resourceCd: '1', processOrder: '1', plannedQuantity: 5, plannedEndDate: new Date('2026-11-20T00:00:00Z')
      } });
      // Live rows were seen exactly at the latest cutoff, which still counts; the dropped row 1 ms before it.
      const seen = [[`${site}-0`, latestCutoff], [`${site}-1`, latestCutoff], [`${site}-dropped`, new Date(latestCutoff.getTime() - 1)]] as const;
      const runs = [{ id: 'earlier', at: earlierDay }, { id: 'latest', at: latestDay }];
      try {
        await prisma.productionScheduleRowSeen.createMany({ data: seen.map(([dataHash, lastSeenAt]) => ({ dataHash, lastSeenAt })) });
        await prisma.csvDashboardIngestRun.createMany({ data: runs.map(({ id, at }) => ({
          csvDashboardId: dashboardId, status: 'COMPLETED' as const, messageId: `${site}-mail-${id}`, messageSubject: site,
          startedAt: at, sourceReceivedAt: at, scheduleDayCompletedAt: id === 'earlier' || latestComplete ? at : null, completedAt: at
        })) });
        await run(dropped.id);
      } finally {
        try {
          await prisma.csvDashboardIngestRun.deleteMany({ where: { messageSubject: site } });
        } finally {
          await prisma.productionScheduleRowSeen.deleteMany({ where: { dataHash: { in: seen.map(([dataHash]) => dataHash) } } });
        }
      }
    }

    it.each(laneChanges)('accepts a %s save (%s due) on a lane that holds a row dropped from the schedule mail', async (change, dueSource) => {
      await withPresenceCutoff(true, (droppedId) => saveLaneChange(change, dueSource, droppedId));
    });

    it('falls back to the earlier complete mail day, which still carried the dropped row, while the latest day is incomplete', async () => {
      await withPresenceCutoff(false, async (droppedId) => {
        const initial = await board('excel', true);
        expect(initial.items.some((item) => item.sourceRowId === droppedId)).toBe(true);
        const saved = await request('PUT', '/rank', { sourceRevision: initial.sourceRevision, laneRevisions: initial.laneRevisions,
          ...reference(itemFor(initial)), alternateRank: 5 });
        expectSavedLane(saved, await board('excel', true));
      });
    });

    it('still rejects a save after another terminal changes a lane that holds a dropped row', async () => {
      await withPresenceCutoff(true, async () => {
        const initial = await board('excel', true);
        const body = { sourceRevision: initial.sourceRevision, laneRevisions: initial.laneRevisions };
        const changed = await request('PUT', '/rank', { ...body, ...reference(itemFor(initial)), alternateRank: 17 }, 'B');
        expect(changed.statusCode, changed.body).toBe(200);
        expectConflict(await request('POST', '/test-bars', { ...body, resourceCd: '1', minutes: 20 }), 'STALE_PLANNING_BOARD_LANE');
      });
    });

    async function exerciseLaneChange(resource: string, change: 'rank' | 'test bar' | 'auto split' | 'move in', status: number) {
      const initial = await board('excel', true);
      const item = itemFor(initial, rowIds[resource === '1' && change !== 'move in' ? 0 : 1]);
      const reference = { itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version };
      const laneRevisions = { [resource]: initial.laneRevisions![resource] };
      const body = { sourceRevision: initial.sourceRevision, laneRevisions };
      if (change === 'auto split') {
        const enabled = await request('PUT', '/resource-capacity', { resourceCd: resource, unitSplitEnabled: true }, 'B');
        expect(enabled.statusCode, enabled.body).toBe(200);
        const split = await splitPieces({ siteKey: site, parentItemId: item.itemId, itemRevision: item.itemRevision,
          expectedPieceSetVersion: item.pieceSetVersion ?? 0, quantities: [1, 1, 1, 1, 1], autoUnitSplit: true });
        expect(split.pieces).toHaveLength(5);
      } else {
        const changed = change === 'rank' ? await request('PUT', '/rank', { ...reference, ...body, alternateRank: 17 }, 'B')
          : change === 'test bar' ? await request('POST', '/test-bars', { ...body, resourceCd: resource, minutes: 20 }, 'B')
          : await request('PUT', '/resource-move', { ...body, laneRevisions: initial.laneRevisions,
            move: { ...reference, resourceCd: '1' }, items: [reference] }, 'B');
        expect(changed.statusCode, changed.body).toBe(200);
        const current = await board('excel', true, 'B');
        const changedLanes = changed.json<GrindingPlanningBoardTestBarMutationResponse>().laneRevisions;
        const touched = change === 'move in' ? ['1', '2'] : [resource];
        expect(changedLanes).toEqual(Object.fromEntries(touched.map(cd => [cd, current.laneRevisions![cd]])));
      }
      const originalRequest = { sourceRevision: initial.sourceRevision, resourceCd: '1', minutes: 30, partName: '加工A' };
      // Old screens keep the whole-board check. Rank and move saves do not move the board version, as before.
      if (change === 'test bar' || change === 'auto split') {
        const legacy = await request('POST', '/test-bars', originalRequest);
        expectConflict(legacy, 'STALE_PLANNING_BOARD_ORDER');
      }
      const saved = await request('POST', '/test-bars', { ...originalRequest, laneRevisions: { '1': initial.laneRevisions!['1'] } });
      expect(saved.statusCode, saved.body).toBe(status);
      if (status === 409) {
        expectConflict(saved, 'STALE_PLANNING_BOARD_LANE');
      } else {
        const result = saved.json<GrindingPlanningBoardTestBarMutationResponse>();
        const next = await request('POST', '/test-bars', { ...originalRequest, laneRevisions: result.laneRevisions,
          sourceRevision: result.sourceRevision, partName: '加工B' });
        expect(next.statusCode, next.body).toBe(200);
      }
    }

    const reference = (item: GrindingPlanningBoardItem) => ({
      itemId: item.itemId, itemRevision: item.itemRevision, overrideVersion: item.version
    });

    it('keeps writing the lane after due, special due, pin and row completion saves', async () => {
      const initial = await board('excel', true);
      const rank = await request('PUT', '/rank', { ...reference(itemFor(initial)), sourceRevision: initial.sourceRevision,
        laneRevisions: initial.laneRevisions, alternateRank: 7 });
      expect(rank.statusCode, rank.body).toBe(200);
      let current = await board('excel', true);
      for (const patch of [{ due: { kind: 'date', date: '2026-12-31' } }, { specialDue: 'overnight' }]) {
        const saved = await request('PUT', '/overrides', { sourceRevision: current.sourceRevision, laneCategory: 'cutting',
          laneRevisions: current.laneRevisions, items: [{ ...reference(itemFor(current)), ...patch }] });
        expect(saved.statusCode, saved.body).toBe(200);
        const after = saved.json<GrindingPlanningBoardOverridesResponse>();
        current = await board('excel', true);
        expect(after.laneRevisions?.['1']).toBe(current.laneRevisions?.['1']);
        const reordered = await request('PUT', '/resource-order/bulk', { sourceRevision: after.sourceRevision,
          laneCategory: 'cutting', laneRevisions: after.laneRevisions, resourceCd: '1', items: [reference(after.items[0]!)] });
        expect(reordered.statusCode, reordered.body).toBe(200);
        current = await board('excel', true);
      }
      const pinned = await request('PUT', '/pins', { sourceRevision: current.sourceRevision, pinned: true,
        items: [reference(itemFor(current))] });
      expect(pinned.statusCode, pinned.body).toBe(200);
      expect((await board('excel', true)).laneRevisions).toEqual(current.laneRevisions);
      const withPin = pinned.json<GrindingPlanningBoardOverridesResponse>().items[0]!;
      const reordered = await request('PUT', '/resource-order/bulk', { sourceRevision: current.sourceRevision,
        laneRevisions: current.laneRevisions, resourceCd: '1', items: [reference(withPin)] });
      expect(reordered.statusCode, reordered.body).toBe(200);
      const completed = await app!.inject({ method: 'PUT', url: `/kiosk/production-schedule/${rowIds[0]}/completion`,
        headers: { 'x-client-key': 'A' }, payload: { intent: 'complete' } });
      expect(completed.statusCode, completed.body).toBe(200);
      const refreshed = await board('excel', true);
      expect(refreshed.laneRevisions?.['1']).not.toBe(current.laneRevisions?.['1']);
      const added = await request('POST', '/test-bars', { sourceRevision: refreshed.sourceRevision,
        laneRevisions: refreshed.laneRevisions, resourceCd: '1', minutes: 10 });
      expect(added.statusCode, added.body).toBe(200);
    });

    it('keeps the 022 lane revision when the leading 021 operation range is ranked', async () => {
      const row = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[0] } });
      await prisma.csvDashboardRow.update({ where: { id: row.id }, data: { rowData: { ...(row.rowData as object), FSIGENCD: '021' } } });
      const set = await prisma.productionScheduleSessakuPieceSet.create({ data: {
        csvDashboardId: dashboardId, fseiban: seiban, fhincd: part, fsigencd: '021', fkojun: '1', productNo: '1',
        plannedQuantity: 5, nextPosition: 2, pieces: { create: [{ position: 1, quantity: 5,
          opSplits: { create: { fromOpNo: 2, sourceResourceCd: '022', leadingSourceResourceCd: '021' } } }] }
      }, include: { pieces: true } });
      const piece = set.pieces[0]!;
      const tailId = `pieceops:${piece.id}:2`;
      await prisma.productionScheduleGrindingPlanningBoardOverride.create({ data: {
        csvDashboardId: dashboardId, siteKey: site, itemKey: tailId, overrideResourceCd: '022'
      } });
      const before = await board('excel', true);
      const leading = before.items.find((item) => item.itemId === `piece:${piece.id}`)!;
      const ranked = await request('PUT', '/rank', { sourceRevision: before.sourceRevision, laneRevisions: before.laneRevisions,
        ...reference(leading), alternateRank: 8 });
      expect(ranked.statusCode, ranked.body).toBe(200);
      const after = await board('excel', true);
      expect(after.laneRevisions?.['022']).toBe(before.laneRevisions?.['022']);
      const tail = after.items.find((item) => item.itemId === tailId)!;
      const saved = await request('PUT', '/rank', { sourceRevision: after.sourceRevision, laneRevisions: before.laneRevisions,
        ...reference(tail), alternateRank: 4 });
      expect(saved.statusCode, saved.body).toBe(200);
    });

    it('moves a single item with its item revision even when the destination lane changed', async () => {
      const before = await board('excel', true);
      const other = await request('PUT', '/rank', { sourceRevision: before.sourceRevision, laneRevisions: before.laneRevisions,
        ...reference(itemFor(before, rowIds[1])), alternateRank: 9 }, 'B');
      expect(other.statusCode, other.body).toBe(200);
      const moved = await request('PUT', '/overrides', { sourceRevision: before.sourceRevision, laneRevisions: before.laneRevisions,
        items: [{ ...reference(itemFor(before)), resourceCd: '2' }] });
      expect(moved.statusCode, moved.body).toBe(200);
      const after = await board('excel', true);
      const result = moved.json<GrindingPlanningBoardOverridesResponse>();
      expect(result.laneRevisions).toMatchObject({ '1': after.laneRevisions?.['1'], '2': after.laneRevisions?.['2'] });
      expect(result.previousLaneRevisions?.['2']).not.toBe(before.laneRevisions?.['2']);
    });

    it('uses the same normalized resource and source category in the read and write paths', async () => {
      const row = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[0] } });
      const other = await prisma.csvDashboardRow.findUniqueOrThrow({ where: { id: rowIds[1] } });
      await prisma.csvDashboardRow.update({ where: { id: row.id }, data: { rowData: { ...(row.rowData as object), FSIGENCD: '  aBc ' } } });
      await prisma.csvDashboardRow.update({ where: { id: other.id }, data: { rowData: { ...(other.rowData as object), FSIGENCD: '305' } } });
      const all = await request('GET', '?category=all&view=resource&includeLoad=false&includePieces=true');
      const hidden = itemFor(all.json<GrindingPlanningBoardResponse>(), rowIds[1]);
      await prisma.productionScheduleGrindingPlanningBoardOverride.create({ data: {
        csvDashboardId: dashboardId, siteKey: site, itemKey: hidden.itemId, overrideResourceCd: ' abc '
      } });
      const before = await board('excel', true);
      expect(itemFor(before).effectiveResourceCd).toBe('ABC');
      expect(before.items.some((item) => item.itemId === hidden.itemId)).toBe(false);
      const saved = await request('PUT', '/rank', { sourceRevision: before.sourceRevision, laneCategory: 'cutting',
        laneRevisions: before.laneRevisions, ...reference(itemFor(before)), alternateRank: 3 });
      expect(saved.statusCode, saved.body).toBe(200);
      expect(saved.json().laneRevisions.ABC).toBe((await board('excel', true)).laneRevisions?.ABC);
    });

    it('checks the viewed checkbox set even when a local lane save advanced the board revision', async () => {
      const initial = await board('excel', true);
      const changed = await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision: initial.sourceRevision, uncheckedFseibans: [seiban] }, 'B');
      expect(changed.statusCode, changed.body).toBe(200);
      const added = await request('POST', '/test-bars', { sourceRevision: initial.sourceRevision,
        laneCategory: initial.category, laneRevisions: initial.laneRevisions, resourceCd: '1', minutes: 10 });
      expect(added.statusCode, added.body).toBe(200);
      const sourceRevision = added.json<GrindingPlanningBoardTestBarMutationResponse>().sourceRevision;
      expectConflict(await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision,
        expectedUncheckedFseibans: [], uncheckedFseibans: [] }), 'STALE_PLANNING_BOARD_ORDER');
      expectConflict(await request('PUT', '/seiban-order', { process: 'cutting', sourceRevision,
        expectedUncheckedFseibans: [], fseibans: [] }), 'STALE_PLANNING_BOARD_ORDER');
      const ordered = await request('PUT', '/seiban-order', { process: 'cutting', sourceRevision, expectedUncheckedFseibans: [seiban], fseibans: [] });
      expect(ordered.statusCode, ordered.body).toBe(200);
    });

    it('still rejects whole-list writes when another terminal changes the checks or order', async () => {
      const initial = await board();
      const checked = await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision: initial.sourceRevision, uncheckedFseibans: [seiban] }, 'B');
      expect(checked.statusCode, checked.body).toBe(200);
      expectConflict(await request('PUT', '/seiban-checks', { process: 'cutting', sourceRevision: initial.sourceRevision, uncheckedFseibans: [] }), 'STALE_PLANNING_BOARD_ORDER');
      expectConflict(await request('PUT', '/seiban-order', { process: 'cutting', sourceRevision: initial.sourceRevision, fseibans: [seiban] }), 'STALE_PLANNING_BOARD_ORDER');
      const current = await board();
      expect(current.uncheckedFseibans).toEqual([seiban]);
      const ordered = await request('PUT', '/seiban-order', { process: 'cutting', sourceRevision: current.sourceRevision, fseibans: [] });
      expect(ordered.statusCode, ordered.body).toBe(200);
      expectConflict(await request('PUT', '/seiban-order', { process: 'cutting', sourceRevision: current.sourceRevision, fseibans: [seiban] }), 'STALE_PLANNING_BOARD_ORDER');
    });
  });

});
