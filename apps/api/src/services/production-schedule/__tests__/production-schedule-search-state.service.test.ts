import { beforeEach, describe, expect, it, vi } from 'vitest';

import { ApiError } from '../../../lib/errors.js';
import { prisma } from '../../../lib/prisma.js';
import {
  getProductionScheduleHistoryProgress,
  getProductionScheduleSearchState,
  updateProductionScheduleSearchHistory,
  updateProductionScheduleSearchState,
} from '../production-schedule-search-state.service.js';
import { fetchSeibanProgressRows } from '../seiban-progress.service.js';

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    kioskProductionScheduleSearchState: {
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
  },
}));

vi.mock('../seiban-progress.service.js', () => ({
  fetchSeibanProgressRows: vi.fn(),
}));

describe('production-schedule-search-state.service', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getProductionScheduleSearchState は shared 状態を優先し履歴を正規化して返す', async () => {
    vi.mocked(prisma.kioskProductionScheduleSearchState.findUnique).mockResolvedValueOnce({
      state: { history: ['A', 'A', ' ', 'B'] },
      updatedAt: new Date('2026-02-12T00:00:00Z'),
    } as never);

    const result = await getProductionScheduleSearchState('kiosk-1');

    expect(result.state.history).toEqual(['A', 'B']);
    expect(result.etag).toContain('W/');
  });

  it('getProductionScheduleHistoryProgress は進捗を history 順で返す', async () => {
    vi.mocked(prisma.kioskProductionScheduleSearchState.findUnique)
      .mockResolvedValueOnce({
        state: { history: ['S-002', 'S-001'] },
        updatedAt: new Date('2026-02-12T00:00:00Z'),
      } as never)
      .mockResolvedValueOnce(null as never);
    vi.mocked(fetchSeibanProgressRows).mockResolvedValue([
      { fseiban: 'S-001', total: 3, completed: 3, incompleteProductNames: [], machineName: null },
      { fseiban: 'S-002', total: 5, completed: 2, incompleteProductNames: ['P1'], machineName: 'mha-1' },
    ]);

    const result = await getProductionScheduleHistoryProgress('kiosk-1');

    expect(result.history).toEqual(['S-002', 'S-001']);
    expect(result.progressBySeiban['S-002']).toEqual({
      total: 5,
      completed: 2,
      status: 'incomplete',
      machineName: 'mha-1',
    });
    expect(result.progressBySeiban['S-001']).toEqual({
      total: 3,
      completed: 3,
      status: 'complete',
      machineName: null,
    });
  });

  it('updateProductionScheduleSearchState は If-Match 未指定で428を返す', async () => {
    await expect(
      updateProductionScheduleSearchState({
        locationKey: 'kiosk-1',
        ifMatchHeader: undefined,
        incomingHistory: ['S-001'],
      })
    ).rejects.toThrow(ApiError);
  });

  it.each(['before write', 'during write'])('returns the winning history and ETag on a conflict %s', async timing => {
    const store = prisma.kioskProductionScheduleSearchState;
    const before = new Date('2026-12-30T00:00:00.000Z');
    const after = new Date('2026-12-30T00:00:01.000Z');
    if (timing === 'during write') {
      vi.mocked(store.findUnique).mockResolvedValueOnce({ state: { history: ['BASE'] }, updatedAt: before } as never);
      vi.mocked(store.updateMany).mockResolvedValueOnce({ count: 0 });
    }
    vi.mocked(store.findUnique).mockResolvedValueOnce({ state: { history: ['OTHER', 'BASE'] }, updatedAt: after } as never);
    await expect(updateProductionScheduleSearchState({
      locationKey: 'kiosk-1', ifMatchHeader: `W/"${before.toISOString()}"`, incomingHistory: ['NEW', 'BASE']
    })).rejects.toMatchObject({
      statusCode: 409, code: 'SEARCH_STATE_CONFLICT',
      details: { state: { history: ['OTHER', 'BASE'] }, etag: `W/"${after.toISOString()}"`, updatedAt: after }
    });
    expect(store.updateMany).toHaveBeenCalledTimes(timing === 'during write' ? 1 : 0);
    expect(store.create).not.toHaveBeenCalled();
  });

  it('replaces the shared list with the normalized request when If-Match is current', async () => {
    const store = prisma.kioskProductionScheduleSearchState;
    const before = new Date('2026-12-30T00:00:00.000Z');
    const after = new Date('2026-12-30T00:00:01.000Z');
    const state = { history: ['B', 'BASE'] };
    vi.mocked(store.findUnique)
      .mockResolvedValueOnce({ state: { history: ['A', 'BASE'] }, updatedAt: before } as never)
      .mockResolvedValueOnce({ state, updatedAt: after } as never);
    vi.mocked(store.updateMany).mockResolvedValueOnce({ count: 1 });
    const result = await updateProductionScheduleSearchState({
      locationKey: 'kiosk-1', ifMatchHeader: `W/"${before.toISOString()}"`, incomingHistory: [' B ', 'BASE', 'B', '']
    });
    expect(store.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({ location: 'shared', updatedAt: before }), data: { state }
    });
    expect(result).toEqual({ state, updatedAt: after, etag: `W/"${after.toISOString()}"` });
  });

  it('returns history and ETag from the same row if another kiosk writes immediately after our update', async () => {
    const store = prisma.kioskProductionScheduleSearchState;
    const before = new Date('2026-12-30T00:00:00Z');
    const after = new Date('2026-12-30T00:00:02Z');
    const latest = { history: ['OTHER', 'NEW', 'BASE'] };
    vi.mocked(store.findUnique)
      .mockResolvedValueOnce({ state: { history: ['BASE'] }, updatedAt: before } as never)
      .mockResolvedValueOnce({ state: latest, updatedAt: after } as never);
    vi.mocked(store.updateMany).mockResolvedValueOnce({ count: 1 });

    const result = await updateProductionScheduleSearchState({
      locationKey: 'kiosk-1', ifMatchHeader: `W/"${before.toISOString()}"`, incomingHistory: ['NEW', 'BASE']
    });

    expect(store.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { state: { history: ['NEW', 'BASE'] } }
    }));
    expect(result).toEqual({ state: latest, updatedAt: after, etag: `W/"${after.toISOString()}"` });
  });

  it('updateProductionScheduleSearchHistory は履歴を正規化して保存する', async () => {
    vi.mocked(prisma.kioskProductionScheduleSearchState.upsert).mockResolvedValue({
      updatedAt: new Date('2026-02-12T00:00:00Z'),
    } as never);

    const result = await updateProductionScheduleSearchHistory({
      locationKey: 'kiosk-1',
      history: ['S-001', 'S-001', '  ', 'S-002'],
    });

    expect(result.history).toEqual(['S-001', 'S-002']);
    expect(prisma.kioskProductionScheduleSearchState.upsert).toHaveBeenCalled();
  });
});
