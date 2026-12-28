import { gunzipSync } from 'node:zlib';

import { boardHeaders } from '@raspi-system/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { productionScheduleQueryKeys } from '../queryKeys/productionSchedule';


const get = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const put = vi.hoisted(() => vi.fn());
const remove = vi.hoisted(() => vi.fn());
const terminal = vi.hoisted(() => ({ key: 'terminal-a' }));
vi.mock('../http', () => ({ api: { get, post, put, delete: remove }, getResolvedClientKey: () => terminal.key }));

import { updateKioskGrindingPlanningBoardResourceMove, updateKioskGrindingPlanningBoardResourceOrderBulk, splitKioskSessakuPieceOps, mergeKioskSessakuPieceOps, autoUnitSplitKioskSessakuPieces, setKioskSessakuPieceOpCompletion, getKioskGrindingPlanningBoardResourceMinutes, updateKioskGrindingPlanningBoardResourceMinutesSource, updateKioskGrindingPlanningBoardResourcePartMinutes, updateKioskGrindingPlanningBoardFirstProcessArrival, splitKioskSessakuPieces, mergeKioskSessakuPieces, setKioskSessakuPieceCompletion, updateKioskGrindingPlanningBoardArrival, getKioskGrindingPlanningBoard, getKioskGrindingPlanningBoardLoad, getKioskGrindingPlanningBoardProcessChips, getKioskGrindingPlanningBoardSnapshot } from './production-schedule';
import { setKioskProductionScheduleRowCompletion } from './production-schedule/schedule';

describe('grinding planning board requests', () => {
  beforeEach(() => { vi.stubGlobal('CompressionStream', undefined); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('sends only intent and the open lane category on the board and only intent elsewhere', async () => {
    put.mockResolvedValue({ data: {} });
    const path = '/kiosk/production-schedule/r/completion';
    await setKioskProductionScheduleRowCompletion('r', 'complete', 'all');
    expect(put).toHaveBeenLastCalledWith(path, { intent: 'complete', laneCategory: 'all' });
    await setKioskProductionScheduleRowCompletion('r', 'incomplete');
    expect(put).toHaveBeenLastCalledWith(path, { intent: 'incomplete' });
  });

  it('sends a resource move and destination ranks in a single PUT', async () => {
    const item = { itemId: 'row:a', itemRevision: 'r', overrideVersion: 1 };
    const payload = { sourceRevision: 'board', dueSource: 'scaw' as const, scheduleSource: 'general' as const,
      move: { ...item, resourceCd: '581' }, items: [item] };
    const data = { sourceRevision: 'board', items: [] }; put.mockResolvedValue({ data });
    await expect(updateKioskGrindingPlanningBoardResourceMove(payload)).resolves.toEqual(data);
    expect(put).toHaveBeenCalledExactlyOnceWith('/kiosk/production-schedule/grinding-planning-board/resource-move', payload);
  });
  it('posts an empty body for bounded automatic unit splitting', async () => {
    const data = { splitCount: 5, skippedCount: 2, hasMore: true };
    post.mockResolvedValue({ data });
    await expect(autoUnitSplitKioskSessakuPieces()).resolves.toEqual(data);
    expect(post).toHaveBeenCalledExactlyOnceWith('/kiosk/production-schedule/grinding-planning-board/pieces/auto-unit-split', {});
  });
  it('puts operation completion with the encoded piece ID and existing concurrency fields', async () => {
    const payload = { intent: 'complete' as const, expectedPieceSetVersion: 2, itemRevision: 'revision' };
    const data = { pieces: [] }; put.mockResolvedValue({ data });
    await expect(setKioskSessakuPieceOpCompletion('piece/id', 20, payload)).resolves.toEqual(data);
    expect(put).toHaveBeenCalledExactlyOnceWith('/kiosk/production-schedule/grinding-planning-board/pieces/piece%2Fid/ops/20/completion', payload);
  });
  it('separates board and snapshot piece requests while keeping one load cache key', () => {
    const params = { category: 'cutting' as const, view: 'resource' as const };
    expect(productionScheduleQueryKeys.grindingPlanningBoard(params)).not.toEqual(productionScheduleQueryKeys.grindingPlanningBoard({ ...params, includePieces: true }));
    expect(productionScheduleQueryKeys.grindingPlanningBoardSnapshot(params)).not.toEqual(productionScheduleQueryKeys.grindingPlanningBoardSnapshot({ ...params, includePieces: true }));
    expect(productionScheduleQueryKeys.grindingPlanningBoardLoad('cutting')).toEqual(['kiosk-grinding-planning-board', 'load', 'cutting']);
  });
  it('preserves includePieces through snapshot continuation', async () => {
    get.mockResolvedValueOnce({ data: { items: [], sourceRevision: 'r', snapshotId: 's', nextCursor: '1' } })
      .mockResolvedValueOnce({ data: { items: [], sourceRevision: 'r', snapshotId: 's', nextCursor: null } });
    await getKioskGrindingPlanningBoardSnapshot({ category: 'cutting', view: 'resource', includePieces: true });
    expect(get).toHaveBeenCalledTimes(2);
    for (const [, config] of get.mock.calls) expect(config.params.includePieces).toBe(true);
  });
  it('keeps piece reads and mutations explicit without changing old requests', async () => {
    get.mockResolvedValue({ data: { items: [], sourceRevision: 'r', nextCursor: null } });
    await getKioskGrindingPlanningBoard({ category: 'cutting', view: 'resource', includePieces: true });
    expect(get).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board', expect.objectContaining({ params: expect.objectContaining({ includePieces: true }) }));
    await getKioskGrindingPlanningBoardLoad('cutting');
    expect(get).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/load', { params: { category: 'cutting' } });
    post.mockResolvedValue({ data: {} }); put.mockResolvedValue({ data: {} });
    const split = { parentItemId: 'row:parent', quantities: [2, 3], expectedPieceSetVersion: 0, itemRevision: 'r' };
    await splitKioskSessakuPieces(split); expect(post).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/pieces/split', split);
    const merge = { parentItemId: 'row:parent', pieceIds: ['a', 'b'], expectedPieceSetVersion: 1, itemRevisions: { 'piece:a': 'a', 'piece:b': 'b' } };
    await mergeKioskSessakuPieces(merge); expect(post).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/pieces/merge', merge);
    const completion = { intent: 'incomplete' as const, expectedPieceSetVersion: 2, itemRevision: 'r2' };
    await setKioskSessakuPieceCompletion('a', completion); expect(put).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/pieces/a/completion', completion);
  });
  it.each(['excel', 'scaw'] as const)('sends dueSource=%s on all snapshot pages', async (dueSource) => {
    get.mockResolvedValue({ data: { items: [], sourceRevision: 'r', nextCursor: null } });
    await getKioskGrindingPlanningBoardSnapshot({ category: 'grinding', view: 'seiban', dueSource });
    expect(get).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board', expect.objectContaining({ params: expect.objectContaining({ dueSource }) }));
  });
  beforeEach(() => { get.mockReset(); post.mockReset(); put.mockReset(); remove.mockReset(); });

  it.each([true, false])('sends arrival recorded=%s with the item revision', async (recorded) => {
    const body = { itemId: 'row:a', itemRevision: 'r1', overrideVersion: 2 };
    const data = { itemId: body.itemId, manualArrivalDate: recorded ? '2026-11-06' : null };
    (recorded ? put : remove).mockResolvedValue({ data });
    await expect(updateKioskGrindingPlanningBoardArrival({ ...body, recorded })).resolves.toEqual(data);
    const url = '/kiosk/production-schedule/grinding-planning-board/arrival';
    if (recorded) expect(put).toHaveBeenCalledExactlyOnceWith(url, body);
    else expect(remove).toHaveBeenCalledExactlyOnceWith(url, { data: body });
  });

  it.each(['arrived', 'excluded', null] as const)('sends first-process state %s with the item revision', async (state) => {
    const body = { itemId: 'row:a', itemRevision: 'r1', overrideVersion: 2, state };
    const data = { itemId: body.itemId, firstProcessState: state };
    put.mockResolvedValue({ data });
    await expect(updateKioskGrindingPlanningBoardFirstProcessArrival(body)).resolves.toEqual(data);
    expect(put).toHaveBeenCalledExactlyOnceWith('/kiosk/production-schedule/grinding-planning-board/first-process-arrival', body);
  });

  it('limits overlapping chip reads to two in-flight requests', async () => {
    const parts = Array.from({ length: 3001 }, (_, i) => ({ fseiban: String(i), productNo: '', fhincd: 'p' }));
    let active = 0;
    let peak = 0;
    post.mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await Promise.resolve();
      active--;
      return { data: { chipsByPartKey: {} } };
    });
    await Promise.all([getKioskGrindingPlanningBoardProcessChips({ parts }), getKioskGrindingPlanningBoardProcessChips({ parts })]);
    expect(peak).toBe(2);
    expect(post).toHaveBeenCalledTimes(8);
  });

  it('aborts the other chip batch on failure and skips the rest', async () => {
    const parts = Array(3001).fill({ fseiban: '1', productNo: '', fhincd: 'p' });
    let finish!: () => void;
    post.mockRejectedValueOnce(new Error('failed')).mockImplementationOnce(() =>
      new Promise(resolve => { finish = () => resolve({ data: { chipsByPartKey: {} } }); }));
    await expect(getKioskGrindingPlanningBoardProcessChips({ parts }, 'both', new AbortController().signal)).rejects.toThrow('failed');
    finish();
    await Promise.resolve();
    expect(post.mock.calls[1]?.[2]?.signal.aborted).toBe(true);
    expect(post).toHaveBeenCalledTimes(2);
  });

  it('chunks chip requests at 1000 parts and merges their maps', async () => {
    const parts = Array.from({ length: 1001 }, (_, i) => ({ fseiban: `ORDER-${i}`, productNo: '', fhincd: 'PART' }));
    const first = { ['ORDER-0\0\0PART']: [{ rowId: 'a', resourceCd: '305', isCompleted: true }] };
    const second = { ['ORDER-1000\0\0PART']: [{ rowId: 'b', resourceCd: '306', isCompleted: false }] };
    post.mockResolvedValueOnce({ data: { chipsByPartKey: first } }).mockResolvedValueOnce({ data: { chipsByPartKey: second } });
    await expect(getKioskGrindingPlanningBoardProcessChips({ parts })).resolves.toEqual({ chipsByPartKey: { ...first, ...second } });
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenNthCalledWith(1, '/kiosk/production-schedule/grinding-planning-board/process-chips', { parts: parts.slice(0, 1000), version: '' });
    expect(post).toHaveBeenNthCalledWith(2, '/kiosk/production-schedule/grinding-planning-board/process-chips', { parts: parts.slice(1000), version: '' });
  });

  it.each(['general', 'dCompany', 'both'] as const)('scopes every page, load, chips and query keys to %s', async (scheduleSource) => {
    const first = { items: [{ itemId: 'first' }], sourceRevision: 'r1', snapshotId: 's1', nextCursor: '1' };
    const second = { ...first, items: [{ itemId: 'second' }], nextCursor: null };
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: second });
    await getKioskGrindingPlanningBoardSnapshot({ category: 'grinding', view: 'seiban', scheduleSource });
    for (const call of get.mock.calls) expect(call[1].params).toEqual(expect.objectContaining({ scheduleSource }));
    get.mockResolvedValue({ data: { load: [] } });
    await getKioskGrindingPlanningBoardLoad('grinding', scheduleSource);
    expect(get).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/load', { params: { category: 'grinding', scheduleSource } });
    const parts = [{ fseiban: 'ORDER', productNo: '001', fhincd: 'PART' }];
    post.mockResolvedValue({ data: { chipsByPartKey: {} } });
    await getKioskGrindingPlanningBoardProcessChips({ parts }, scheduleSource);
    expect(post).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/process-chips', { parts, version: '' }, { params: { scheduleSource } });
    expect(productionScheduleQueryKeys.grindingPlanningBoardLoad('grinding', scheduleSource)).toContain(scheduleSource);
    expect(productionScheduleQueryKeys.grindingPlanningBoardProcessChips(parts, scheduleSource)).toContain(scheduleSource);
    expect(productionScheduleQueryKeys.grindingPlanningBoard({ category: 'grinding', view: 'seiban', scheduleSource }))
      .toContainEqual(expect.objectContaining({ scheduleSource }));
  });

  it('separates plants in each page, load and board cache key', async () => {
    const keys = productionScheduleQueryKeys;
    const mishima = { category: 'all', view: 'resource', plant: 'mishima' } as const;
    const sendai = { ...mishima, plant: 'sendai' } as const;
    expect(keys.grindingPlanningBoard(sendai)).not.toEqual(keys.grindingPlanningBoard(mishima));
    expect(keys.grindingPlanningBoardSnapshot(sendai)).not.toEqual(keys.grindingPlanningBoardSnapshot(mishima));
    expect(keys.grindingPlanningBoardSeibanCandidates(sendai)).not.toEqual(keys.grindingPlanningBoardSeibanCandidates(mishima));
    expect(keys.grindingPlanningBoardLoad('all', 'both', 'sendai')).not.toEqual(keys.grindingPlanningBoardLoad('all', 'both', 'mishima'));
    expect(keys.grindingPlanningBoardProcessChips([], 'both', 'sendai')).not.toEqual(keys.grindingPlanningBoardProcessChips([], 'both', 'mishima'));
    const first = { items: [{ itemId: 'first' }], sourceRevision: 'r1', snapshotId: 's1', nextCursor: '1' };
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: { ...first, items: [], nextCursor: null } })
      .mockResolvedValueOnce({ data: { load: [] } });
    await getKioskGrindingPlanningBoardSnapshot(sendai);
    await getKioskGrindingPlanningBoardLoad('all', 'both', 'sendai');
    expect(get.mock.calls.map(([, config]) => config.params.plant)).toEqual(['sendai', 'sendai', 'sendai']);
  });

  it('gzips a 1000-part chip request and keeps the schedule source', async () => {
    vi.unstubAllGlobals();
    const parts = Array.from({ length: 1000 }, (_, i) => ({ fseiban: `ORDER-${i}`, productNo: '', fhincd: 'PART' }));
    post.mockResolvedValue({ data: { chipsByPartKey: {} } });
    await getKioskGrindingPlanningBoardProcessChips({ parts }, 'both');
    const [, body, config] = post.mock.calls[0]!;
    expect(config).toEqual({ params: { scheduleSource: 'both' }, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' } });
    expect(JSON.parse(gunzipSync(Buffer.from(body as ArrayBuffer)).toString())).toEqual({ parts, version: '' });
  });

  describe('omitted unchanged chip answers', () => {
    const chip = (rowId: string) => [{ rowId, resourceCd: '305', isCompleted: false }];
    const part = (fseiban: string) => ({ fseiban, productNo: '', fhincd: 'PART' });
    const sentVersions = () => post.mock.calls.map(([, body]) => body.version);

    it('sends the last version and returns the same object for an omitted answer', async () => {
      const parts = [part('same-1')];
      post.mockResolvedValueOnce({ data: { chipsByPartKey: { a: chip('a') }, version: 'v1' } })
        .mockResolvedValueOnce({ data: { unchanged: true, version: 'v1' } });
      const first = await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      const second = await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      expect(sentVersions()).toEqual(['', 'v1']);
      expect(second).toBe(first);
    });

    it('renews only the batch that changed', async () => {
      const parts = Array.from({ length: 1001 }, (_, i) => part(`one-${i}`));
      const a = { chipsByPartKey: { a: chip('a') }, version: 'a1' };
      const b = { chipsByPartKey: { b: chip('b') }, version: 'b1' };
      post.mockResolvedValueOnce({ data: a }).mockResolvedValueOnce({ data: b });
      const first = await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      post.mockResolvedValueOnce({ data: { unchanged: true, version: 'a1' } })
        .mockResolvedValueOnce({ data: { chipsByPartKey: { b: chip('b2') }, version: 'b2' } });
      const second = await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      expect(second).not.toBe(first);
      expect(second.chipsByPartKey.a).toBe(first.chipsByPartKey.a);
      expect(second.chipsByPartKey.b).toEqual(chip('b2'));
    });

    it('asks once more without a version when the kept copy is missing, then fails', async () => {
      const parts = [part('missing-1')];
      post.mockResolvedValueOnce({ data: { unchanged: true, version: 'x' } })
        .mockResolvedValueOnce({ data: { chipsByPartKey: { a: chip('a') }, version: 'x' } });
      await expect(getKioskGrindingPlanningBoardProcessChips({ parts }, 'general')).resolves.toEqual({ chipsByPartKey: { a: chip('a') } });
      expect(sentVersions()).toEqual(['', '']);
      post.mockClear();
      post.mockResolvedValue({ data: { unchanged: true, version: 'y' } });
      await expect(getKioskGrindingPlanningBoardProcessChips({ parts: [part('missing-2')] }, 'general')).rejects.toThrow('Invalid board response');
      expect(post).toHaveBeenCalledTimes(2);
    });

    it('keeps each schedule source and terminal key apart', async () => {
      const parts = [part('apart-1')];
      post.mockResolvedValue({ data: { chipsByPartKey: { a: chip('a') }, version: 'v1' } });
      await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      await getKioskGrindingPlanningBoardProcessChips({ parts }, 'both');
      await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      expect(sentVersions()).toEqual(['', '', 'v1']);
      terminal.key = 'terminal-b';
      await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      terminal.key = 'terminal-a';
      expect(sentVersions()).toEqual(['', '', 'v1', '']);
      await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      expect(sentVersions()).toEqual(['', '', 'v1', '', 'v1']);
    });

    it('drops the answers of part lists before the last two', async () => {
      post.mockResolvedValue({ data: { chipsByPartKey: { a: chip('a') }, version: 'v1' } });
      const list = (n: number) => [part(`import-${n}`), ...Array.from({ length: 1000 }, (_, i) => part(`kept-${i}`))];
      const read = async (n: number) => {
        post.mockClear();
        await getKioskGrindingPlanningBoardProcessChips({ parts: list(n) }, 'general');
        return sentVersions();
      };
      expect(await read(1)).toEqual(['', '']);
      expect(await read(2)).toEqual(['', 'v1']); // Only the first batch differs here.
      expect(await read(1)).toEqual(['v1', 'v1']);
      expect(await read(3)).toEqual(['', 'v1']);
      expect(await read(2)).toEqual(['', 'v1']);
    });

    it('still works with an old server that sends no version', async () => {
      const parts = [part('old-1')];
      post.mockResolvedValue({ data: { chipsByPartKey: { a: chip('a') } } });
      await getKioskGrindingPlanningBoardProcessChips({ parts }, 'general');
      await expect(getKioskGrindingPlanningBoardProcessChips({ parts }, 'general')).resolves.toEqual({ chipsByPartKey: { a: chip('a') } });
      expect(sentVersions()).toEqual(['', '']);
    });
  });

  it('gzips a long lane order with the operation headers and leaves a short one plain', async () => {
    vi.unstubAllGlobals();
    put.mockResolvedValue({ data: { items: [] } });
    const request = (count: number) => ({ sourceRevision: 'board', resourceCd: '021', movedIds: ['row:0'],
      items: Array.from({ length: count }, (_, i) => ({ itemId: `row:${i}`, itemRevision: `revision-${i}`, overrideVersion: 1 })) });
    await updateKioskGrindingPlanningBoardResourceOrderBulk(request(300), 'operation-1');
    const [, body, config] = put.mock.calls[0]!;
    expect(config.headers).toEqual({ ...boardHeaders('operation-1').headers, 'content-type': 'application/json', 'content-encoding': 'gzip' });
    expect(JSON.parse(gunzipSync(Buffer.from(body as ArrayBuffer)).toString())).toEqual(request(300));
    await updateKioskGrindingPlanningBoardResourceOrderBulk(request(2));
    expect(put.mock.calls[1]).toEqual([expect.stringContaining('/resource-order/bulk'), request(2)]);
  });

  it('does not request chips for an empty board', async () => {
    await expect(getKioskGrindingPlanningBoardProcessChips({ parts: [] })).resolves.toEqual({ chipsByPartKey: {} });
    expect(post).not.toHaveBeenCalled();
  });

  it('defers load for every snapshot page', async () => {
    const first = { items: [{ itemId: 'first' }], sourceRevision: 'r1', snapshotId: 's1', nextCursor: '1', load: [], loadDeferred: true };
    const second = { ...first, items: [{ itemId: 'second' }], nextCursor: null };
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: second });
    const result = await getKioskGrindingPlanningBoardSnapshot({ category: 'grinding', view: 'seiban', completionFilter: 'incomplete' });
    expect(result.items.map((item) => item.itemId)).toEqual(['first', 'second']);
    expect(get).toHaveBeenNthCalledWith(1, '/kiosk/production-schedule/grinding-planning-board', {
      params: { category: 'grinding', view: 'seiban', completionFilter: 'incomplete', cursor: 0, pageSize: 160, includeLoad: false }
    });
    expect(get).toHaveBeenNthCalledWith(2, '/kiosk/production-schedule/grinding-planning-board', {
      params: { category: 'grinding', view: 'seiban', completionFilter: 'incomplete', cursor: 1, pageSize: 3840, snapshotId: 's1', includeLoad: false, boardFields: 'first' }
    });
  });

  it('joins pages that carry only the snapshot and items, and rejects another snapshot', async () => {
    const first = { items: [{ itemId: 'first' }], sourceRevision: 'r1', snapshotId: 's1', nextCursor: '1' };
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: { snapshotId: 's1', items: [{ itemId: 'second' }], nextCursor: null } });
    const result = await getKioskGrindingPlanningBoardSnapshot({ category: 'grinding', view: 'seiban' });
    expect(result).toMatchObject({ sourceRevision: 'r1', snapshotId: 's1', nextCursor: null });
    expect(result.items.map((item) => item.itemId)).toEqual(['first', 'second']);
    get.mockResolvedValueOnce({ data: first }).mockResolvedValueOnce({ data: { snapshotId: 's2', items: [], nextCursor: null } });
    await expect(getKioskGrindingPlanningBoardSnapshot({ category: 'grinding', view: 'seiban' })).rejects.toThrow();
  });

  it('defers load for individual progressive pages and requests load separately', async () => {
    get.mockResolvedValue({ data: { load: [], unknownRequiredMinutesCount: 1 } });
    await getKioskGrindingPlanningBoard({ category: 'cutting', view: 'resource' });
    expect(get).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board', {
      params: { category: 'cutting', view: 'resource', includeLoad: false }
    });
    await expect(getKioskGrindingPlanningBoardLoad('cutting')).resolves.toEqual({ load: [], unknownRequiredMinutesCount: 1 });
    expect(get).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/load', { params: { category: 'cutting' } });
  });
});

describe('resource minutes requests', () => {
  it('uses the settings GET and both PUT endpoints and preserves clearing', async () => {
    const settings = { ownSourceResourceCds: [], values: [] };
    get.mockResolvedValue({ data: settings }); put.mockResolvedValue({ data: settings });
    expect(await getKioskGrindingPlanningBoardResourceMinutes()).toEqual(settings);
    expect(get).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board/resource-minutes');
    const source = { resourceCd: '305', source: 'own' as const };
    expect(await updateKioskGrindingPlanningBoardResourceMinutesSource(source)).toEqual(settings);
    expect(put).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board/resource-minutes/source', source);
    const value = { resourceCd: '305', fhincd: 'P1', perUnitMinutes: null, setupMinutes: 0 };
    expect(await updateKioskGrindingPlanningBoardResourcePartMinutes(value)).toEqual(settings);
    expect(put).toHaveBeenCalledWith('/kiosk/production-schedule/grinding-planning-board/resource-minutes/value', value);
  });
});

it('posts operation split and merge with item revision, version and due source', async () => {
  const payload = { itemId: 'pieceops:a:20', expectedPieceSetVersion: 4, itemRevision: 'revision', dueSource: 'scaw' as const };
  const data = { pieces: [], affectedItemIds: [payload.itemId], pieceSetVersion: 5 };
  post.mockResolvedValue({ data });
  await expect(splitKioskSessakuPieceOps({ ...payload, fromOpNo: 30 })).resolves.toEqual(data);
  expect(post).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/pieces/ops/split', { ...payload, fromOpNo: 30 });
  await expect(mergeKioskSessakuPieceOps(payload)).resolves.toEqual(data);
  expect(post).toHaveBeenLastCalledWith('/kiosk/production-schedule/grinding-planning-board/pieces/ops/merge', payload);
});
