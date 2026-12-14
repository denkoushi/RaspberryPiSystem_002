import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const findMany = vi.hoisted(() => vi.fn());

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    selfInspectionSession: { findMany },
  },
}));

import {
  fetchSelfInspectionMachineBoardActiveSessions,
  SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT,
  type SelfInspectionMachineBoardActiveSession,
} from '../self-inspection-machine-board-active.repository.js';

function row(index: number): SelfInspectionMachineBoardActiveSession {
  return {
    id: `session-${index}`,
    sessionBusinessKey: `P-${index}::CUTTING::R1::row-${index}`,
    productNo: `P-${index}`,
    processGroup: 'CUTTING' as const,
    resourceCd: 'R1',
    scheduleRowId: `row-${index}`,
    fseiban: `S-${index}`,
    fhincd: `H-${index}`,
    fhinmei: `品名-${index}`,
    machineName: null,
    plannedQuantity: 1,
    expectedEntryCount: 1,
    completedAt: null,
    updatedAt: new Date(2026, 7, 25, 0, 0, index),
    template: {
      selfInspectionMode: 'SINGLE' as const,
      selfInspectionFixedCount: null,
      selfInspectionSampleSize: null,
      items: [{ id: 'item-1' }],
    },
    inspectorRemeasurementRequiredAt: null,
    recordApproval: null,
    entries: [
      {
        entryIndex: 0,
        persistenceStatus: 'DRAFT' as const,
        values: [],
      },
    ],
    inspectorEntries: [],
  };
}

describe('self-inspection-machine-board-active.repository', () => {
  beforeEach(() => {
    findMany.mockReset();
    findMany.mockResolvedValue([]);
  });

  afterEach(() => vi.useRealTimers());

  it('queries non-invalidated active sessions with DRAFT-presence and returns 200+hasMore', async () => {
    findMany.mockResolvedValueOnce(
      Array.from({ length: SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT + 1 }, (_, i) =>
        row(i)
      )
    );

    const result = await fetchSelfInspectionMachineBoardActiveSessions();

    expect(result.sessions).toHaveLength(SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT);
    expect(result.limit).toBe(SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT);
    expect(result.hasMore).toBe(true);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          invalidatedAt: null,
          supersededAt: null,
          completedAt: null,
          entries: { some: {} },
        }),
        orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
        take: SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT + 1,
      })
    );
    expect(findMany.mock.calls[0]?.[0].select).toMatchObject({
      entries: { select: { values: { select: { templateItemId: true } } } },
      inspectorEntries: {
        select: {
          values: {
            select: {
              finalJudgementStatus: true,
            },
          },
        },
      },
    });
  });

  it('caps caller limit at 200 and returns false when the DB result fits', async () => {
    findMany.mockResolvedValueOnce([row(1)]);

    const result = await fetchSelfInspectionMachineBoardActiveSessions({ limit: 999 });

    expect(result.limit).toBe(SELF_INSPECTION_MACHINE_BOARD_ACTIVE_SESSION_LIMIT);
    expect(result.hasMore).toBe(false);
    expect(result.sessions).toHaveLength(1);
  });

  it('includes a pass at 11h59m and at 12h, and excludes a pass at 12h01m', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
    const candidates = [
      '2026-12-11T00:01:00Z',
      '2026-12-11T00:00:00Z',
      '2026-12-10T23:59:00Z',
    ].map((time, index) => ({ ...row(index), completedAt: new Date(time) }));
    findMany.mockResolvedValueOnce([row(3)]).mockImplementationOnce(async ({ where }) =>
      candidates.filter(({ completedAt }) =>
        completedAt >= where.completedAt.gte && completedAt <= where.completedAt.lte
      )
    );

    const result = await fetchSelfInspectionMachineBoardActiveSessions();

    expect(findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: {
        invalidatedAt: null,
        supersededAt: null,
        entries: { some: {} },
        completedAt: { gte: new Date('2026-12-11T00:00:00Z'), lte: new Date() },
        id: { notIn: ['session-3'] },
      },
      orderBy: [{ completedAt: 'desc' }, { updatedAt: 'desc' }, { id: 'desc' }],
    }));
    expect(result.sessions.map(({ id }) => id)).toEqual(['session-3', 'session-0', 'session-1']);
    expect(result.hasMore).toBe(false);
  });

  it('fills the spare slot with a pass despite newer completed rejections and pending reviews', async () => {
    const completedAt = new Date();
    const completed = (index: number, result: 'FAIL' | 'PENDING') => ({
      ...row(index),
      completedAt,
      entries: [{
        entryIndex: 0,
        persistenceStatus: 'CONFIRMED',
        values: [{
          templateItemId: 'item-1',
          judgementResult: result === 'FAIL' ? 'FAIL' : null,
          reviewStatus: result === 'PENDING' ? 'PENDING' : 'NOT_REQUIRED',
          finalReviewStatus: null,
        }],
      }],
    });
    findMany
      .mockResolvedValueOnce([row(1)])
      .mockResolvedValueOnce([completed(2, 'FAIL'), completed(3, 'PENDING'), completed(4, 'FAIL')])
      .mockResolvedValueOnce([{ ...row(5), completedAt }, { ...row(6), completedAt }]);

    const result = await fetchSelfInspectionMachineBoardActiveSessions({ limit: 2 });

    expect(findMany).toHaveBeenNthCalledWith(3, expect.objectContaining({
      cursor: { id: 'session-4' },
      skip: 1,
    }));
    expect(result.sessions.map(({ id }) => id)).toEqual(['session-1', 'session-5']);
    expect(result.hasMore).toBe(true);
  });

});
