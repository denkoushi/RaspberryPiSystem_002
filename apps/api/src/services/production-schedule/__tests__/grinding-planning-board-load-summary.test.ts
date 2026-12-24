vi.mock('../grinding-planning-board-resource-minutes.service.js', () => ({ getGrindingPlanningBoardResourceMinutes: vi.fn().mockResolvedValue({ ownSourceResourceCds: [], values: [] }) }));
import type { GrindingPlanningBoardCategory } from '@raspi-system/shared-types';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';

import {
  buildGrindingPlanningBoardLoadSummary,
  readGrindingPlanningBoardLoadSummary,
  type GrindingPlanningBoardLoadSummaryRow
} from '../grinding-planning-board-load-summary.js';
import { planningGenerationToken } from './planning-generation-token.js';

const row = (
  itemId: string,
  overrides: Partial<GrindingPlanningBoardLoadSummaryRow> = {}
): GrindingPlanningBoardLoadSummaryRow => ({
  itemId,
  sourceRowId: 'source-1',
  kind: 'row',
  originalResourceCd: 'G-01',
  effectiveResourceCd: 'G-01',
  requiredMinutes: 100,
  requiredMinutesKnown: true,
  isCompleted: false,
  ...overrides
});

describe('grinding-planning-board-load-summary', () => {
  it('keeps original and effective resource totals separate and counts unknowns', () => {
    const result = buildGrindingPlanningBoardLoadSummary([
      row('moved', { effectiveResourceCd: 'G-02' }),
      row('unknown', { itemId: 'unknown', requiredMinutes: null, requiredMinutesKnown: false }),
      row('done', { itemId: 'done', isCompleted: true, effectiveResourceCd: 'G-03' })
    ]);

    expect(result).toEqual({
      load: [
        {
          resourceCd: 'G-01',
          originalItemCount: 2,
          alternateItemCount: 1,
          originalRequiredMinutes: 100,
          alternateRequiredMinutes: null,
          unfinishedItemCount: 1,
          requiredMinutes: null,
          unknownItemCount: 1,
          originalUnknownItemCount: 1,
          alternateUnknownItemCount: 1
        },
        {
          resourceCd: 'G-02',
          originalItemCount: 0,
          alternateItemCount: 1,
          originalRequiredMinutes: 0,
          alternateRequiredMinutes: 100,
          unfinishedItemCount: 1,
          requiredMinutes: 100,
          unknownItemCount: 0,
          originalUnknownItemCount: 0,
          alternateUnknownItemCount: 0
        }
      ],
      unknownRequiredMinutesCount: 1
    });
  });

  it('counts a logical parent once even if the source repeats it', () => {
    const result = buildGrindingPlanningBoardLoadSummary([
      row('row:source-1', { requiredMinutes: 100 }),
      row('row:source-1', { requiredMinutes: 100 })
    ]);

    expect(result.load).toEqual([
      {
        resourceCd: 'G-01',
        originalItemCount: 1,
        alternateItemCount: 1,
        originalRequiredMinutes: 100,
        alternateRequiredMinutes: 100,
        unfinishedItemCount: 1,
        requiredMinutes: 100,
        unknownItemCount: 0,
        originalUnknownItemCount: 0,
        alternateUnknownItemCount: 0
      }
    ]);
    expect(result.unknownRequiredMinutesCount).toBe(0);
  });

  it('aggregates rows from unselected seiban and ignores rows without a resource', () => {
    const result = buildGrindingPlanningBoardLoadSummary([
      row('selected', { sourceRowId: 'selected-source', originalResourceCd: 'G-01', effectiveResourceCd: 'G-02' }),
      row('unselected', { itemId: 'unselected', sourceRowId: 'unselected-source', originalResourceCd: 'G-03', effectiveResourceCd: 'G-03', requiredMinutes: 12 }),
      row('unassigned', { itemId: 'unassigned', sourceRowId: 'unassigned-source', originalResourceCd: null, effectiveResourceCd: null, requiredMinutes: null, requiredMinutesKnown: false })
    ]);

    expect(result.load.map((entry) => [entry.resourceCd, entry.originalItemCount, entry.alternateItemCount])).toEqual([
      ['G-01', 1, 0],
      ['G-02', 0, 1],
      ['G-03', 1, 1]
    ]);
    expect(result.unknownRequiredMinutesCount).toBe(0);
  });

  it.each([true, false])('disables JIT on the aggregate transaction (root client: %s)', async (root) => {
    const calls: string[] = [];
    const tx = {
      $executeRaw: vi.fn(async (sql: TemplateStringsArray) => { calls.push(sql.join('')); return 0; }),
      $queryRaw: vi.fn(async () => { calls.push('aggregate'); return []; })
    };
    const transaction = vi.fn(async (read) => read(tx));
    const client = root ? { $queryRaw: vi.fn().mockResolvedValue([]), $executeRaw: vi.fn(), $transaction: transaction } : tx;
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: client as never, siteKey: 'site-a', category: 'grinding',
      leaderboardMaterializedBaseWhere: Prisma.sql`TRUE`,
      resourceMinutes: { ownSourceResourceCds: [], values: [] },
      isResourceInCategory: () => true
    });
    expect(calls).toEqual(root ? ['SET LOCAL jit = off', 'aggregate'] : ['aggregate', 'SET LOCAL jit = off', 'aggregate', 'aggregate']);
    if (root) {
      expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), { timeout: 120_000, maxWait: 15_000 });
      expect(client.$executeRaw).not.toHaveBeenCalled();
      expect((tx.$queryRaw.mock.calls[0] as unknown as [Prisma.Sql])[0].sql).toContain('effectiveItems');
    } else expect(transaction).not.toHaveBeenCalled();
  });

  it('reduces materialized aggregate rows without changing the load payload contract', async () => {
    const queryRaw = vi.fn().mockResolvedValue([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          originalResourceCd: ' G-01 ',
          effectiveResourceCd: 'G-02',
          itemCount: 2n,
          unknownItemCount: 1n,
          requiredMinutesSum: 5
        },
        {
          originalResourceCd: null,
          effectiveResourceCd: 'G-03',
          itemCount: 4n,
          unknownItemCount: 4n,
          requiredMinutesSum: null
        }
      ]);

    const result = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a',
      category: 'grinding',
      leaderboardMaterializedBaseWhere: Prisma.sql`TRUE`,
      isResourceInCategory: (resourceCd, category) => category === 'grinding' && resourceCd.startsWith('G-')
    });

    expect(queryRaw).toHaveBeenCalledTimes(3);
    expect((queryRaw.mock.calls[2][0] as Prisma.Sql).sql).toContain('ProductionScheduleGrindingPlanningBoardTestBar');
    expect(result).toEqual({
      load: [
        {
          resourceCd: 'G-01',
          originalItemCount: 2,
          alternateItemCount: 0,
          originalRequiredMinutes: 5,
          alternateRequiredMinutes: 0,
          unfinishedItemCount: 0,
          requiredMinutes: 0,
          unknownItemCount: 0,
          originalUnknownItemCount: 1,
          alternateUnknownItemCount: 0
        },
        {
          resourceCd: 'G-02',
          originalItemCount: 0,
          alternateItemCount: 2,
          originalRequiredMinutes: 0,
          alternateRequiredMinutes: 5,
          unfinishedItemCount: 2,
          requiredMinutes: 5,
          unknownItemCount: 1,
          originalUnknownItemCount: 0,
          alternateUnknownItemCount: 1
        }
      ],
      unknownRequiredMinutesCount: 1
    });
  });

  it('uses the saved swap to include a row from another resource category', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]).mockResolvedValueOnce([
      { id: 'source-1', fseiban: 'S1', fhinCd: 'H1', productNo: '1', processOrder: '10',
        resourceCd: '051', resourceSwapCd: '503', requiredMinutesRaw: '40', requiredMinutes: 40,
        isCompleted: false, plannedQuantity: 1 },
    ]);
    const result = await readGrindingPlanningBoardLoadSummary({
      missingStandardHoursRows: [], client: { $queryRaw: queryRaw } as never, siteKey: 'site-a',
      category: 'grinding', winnerRowIds: ['source-1'], isResourceInCategory: (cd) => cd === '503'
    });
    expect((queryRaw.mock.calls[0][0] as Prisma.Sql).sql).toContain('"ext"."loadResourceCdFromFkojunstResourceSwap" AS "resourceSwapCd"');
    expect(result.load).toEqual([expect.objectContaining({
      resourceCd: '503', originalItemCount: 1, alternateItemCount: 1, originalRequiredMinutes: 40, requiredMinutes: 40
    })]);
  });

  it('preserves fractional piece minutes and unsplit row minutes in the source-row path', async () => {
    const source = {
      id: 'source-1', fseiban: 'S1', fhinCd: 'H1', productNo: null,
      resourceCd: 'G-01', processOrder: '1', requiredMinutesRaw: '1', requiredMinutes: 1,
      isCompleted: false, plannedQuantity: 3, quantityWarning: null
    };
    const queryRaw = vi.fn().mockResolvedValue([]).mockResolvedValueOnce([
      { ...source, pieceId: 'piece-1', pieceQuantity: 1, pieceTotalQuantity: 3 },
      { ...source, pieceId: 'piece-2', pieceQuantity: 2, pieceTotalQuantity: 3 },
      { ...source, id: 'source-2', fhinCd: 'H2', resourceCd: 'G-02', requiredMinutes: 1.2345 }
    ]).mockResolvedValueOnce([]);

    const result = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'grinding', winnerRowIds: ['source-1', 'source-2'],
      isResourceInCategory: () => true
    });

    expect(result.load).toEqual([
      expect.objectContaining({ resourceCd: 'G-01', originalItemCount: 2, requiredMinutes: 1 }),
      expect.objectContaining({ resourceCd: 'G-02', originalItemCount: 1, requiredMinutes: 1.2345 })
    ]);
    const pieceOnlyQuery = vi.fn().mockResolvedValue([]).mockResolvedValueOnce([
      { ...source, pieceId: 'piece-1', pieceQuantity: 1, pieceTotalQuantity: 3 }
    ]).mockResolvedValueOnce([]);
    const pieceOnly = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: { $executeRaw: vi.fn(), $queryRaw: pieceOnlyQuery } as never,
      siteKey: 'site-a', category: 'grinding', winnerRowIds: ['source-1'],
      isResourceInCategory: () => true
    });
    expect(pieceOnly.load[0]?.requiredMinutes).toBe(1 / 3);
  });

  it.each([0, null])('treats pieces of a %s-minute parent as unknown without changing unsplit rows', async (minutes) => {
    const source = { id: 'source-1', fseiban: 'S1', fhinCd: 'H1', productNo: null,
      resourceCd: 'G-01', processOrder: '1', requiredMinutesRaw: minutes == null ? null : '0', requiredMinutes: minutes,
      isCompleted: false, plannedQuantity: 3, quantityWarning: null };
    const queryRaw = vi.fn().mockResolvedValue([]).mockResolvedValueOnce([
      { ...source, pieceId: 'piece-1', pieceQuantity: 1, pieceTotalQuantity: 3 },
      { ...source, pieceId: 'piece-2', pieceQuantity: 2, pieceTotalQuantity: 3 },
      { ...source, id: 'source-2', fhinCd: 'H2', resourceCd: 'G-02' }
    ]).mockResolvedValueOnce([]);
    const result = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'grinding', winnerRowIds: ['source-1', 'source-2'], isResourceInCategory: () => true });
    expect(result.load).toEqual([
      expect.objectContaining({ resourceCd: 'G-01', originalItemCount: 2, requiredMinutes: null, unknownItemCount: 2 }),
      expect.objectContaining({ resourceCd: 'G-02', originalItemCount: 1, requiredMinutes: minutes, unknownItemCount: minutes == null ? 1 : 0 })
    ]);
    expect(result.unknownRequiredMinutesCount).toBe(minutes == null ? 3 : 2);
  });

  it('selects unrounded piece minutes while leaving unsplit minutes unchanged in aggregate SQL', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'grinding', leaderboardMaterializedBaseWhere: Prisma.sql`TRUE`,
      isResourceInCategory: () => true
    });

    const aggregateSql = (queryRaw.mock.calls[1]?.[0] as Prisma.Sql).sql;
    expect(aggregateSql).toContain('WHEN b."pieceId" IS NULL THEN b."requiredMinutes"');
    expect(aggregateSql).toContain('THEN b."requiredMinutes" * b."pieceQuantity" / b."pieceTotalQuantity" ELSE NULL');
    expect(aggregateSql).not.toMatch(/FLOOR\(|ROUND\(/i);
    expect(aggregateSql).toContain('SUM("requiredMinutes")');
    expect(aggregateSql).not.toMatch(/SUM\([^)]*ORDER BY/i);
  });

  it('uses matching C-collated deduplication keys and keeps the original source row tie-breaker', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'grinding', leaderboardMaterializedBaseWhere: Prisma.sql`TRUE`,
      isResourceInCategory: () => true
    });

    const aggregateSql = (queryRaw.mock.calls[1]?.[0] as Prisma.Sql).sql;
    const deduplication = aggregateSql.match(/SELECT DISTINCT ON \(([\s\S]*?)\) "items"\.\*\s+FROM "items"\s+ORDER BY ([\s\S]*?)\s*\),\s*"overrides" AS/);
    expect(deduplication).not.toBeNull();
    const keys = [
      `(COALESCE("items"."fseiban", '') COLLATE "C")`,
      `(COALESCE("items"."productNo", '') COLLATE "C")`,
      `(COALESCE("items"."fhincd", '') COLLATE "C")`,
      `(COALESCE("items"."processOrder", '') COLLATE "C")`,
      `(COALESCE("items"."originalResourceCd", '') COLLATE "C")`,
      '("items"."pieceId" COLLATE "C")',
      '"items"."opBarFromOpNo"'
    ].join(', ');
    const normalizeWhitespace = (sql: string) => sql.replace(/\s+/g, ' ').trim();
    expect(normalizeWhitespace(deduplication![1])).toBe(keys);
    expect(normalizeWhitespace(deduplication![2])).toBe(`${keys}, "items"."sourceRowId"`);
  });

  it('joins row overrides without an itemKind filter that misleads the planner', async () => {
    const queryRaw = vi.fn().mockResolvedValue([]);
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [],
      client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'grinding', leaderboardMaterializedBaseWhere: Prisma.sql`TRUE`,
      isResourceInCategory: () => true
    });

    const aggregateSql = (queryRaw.mock.calls[1]?.[0] as Prisma.Sql).sql;
    expect(aggregateSql).toContain('LEFT JOIN "overrides" AS "rowOverrides"');
    expect(aggregateSql).not.toContain('"rowOverrides"."itemKind"');
  });
});

describe('materialized load aggregate cache', () => {
  function setup() {
    const aggregates = [
      { originalResourceCd: 'G-01', effectiveResourceCd: 'G-02', itemCount: 2n, unknownItemCount: 1n, requiredMinutesSum: 20 },
      { originalResourceCd: 'C-01', effectiveResourceCd: 'C-01', itemCount: 1n, unknownItemCount: 0n, requiredMinutesSum: 5 }
    ];
    const queryRaw = vi.fn(async (sql: Prisma.Sql) => sql.sql.includes('effectiveItems') ? aggregates : []);
    const readGenerationToken = vi.fn().mockResolvedValue('generation-1');
    const measure = vi.fn<(phase: string) => void>();
    const params = {
      client: { $executeRaw: vi.fn(), $queryRaw: queryRaw,
        $transaction: vi.fn(async (read) => read({ $executeRaw: vi.fn(), $queryRaw: queryRaw })) } as never,
      siteKey: 'site-a', category: 'grinding' as const,
      leaderboardMaterializedBaseWhere: Prisma.sql`"CsvDashboardRow"."id" = ANY(${['row-2', 'row-1']}::text[])`,
      isResourceInCategory: (cd: string, category: GrindingPlanningBoardCategory) => cd.startsWith(category === 'grinding' ? 'G-' : 'C-'),
      cache: { generationToken: 'generation-1', readGenerationToken, performance: {
        async measure<T>(phase: string, work: () => Promise<T>): Promise<T> {
          measure(phase);
          return work();
        },
        flush: vi.fn()
      } }
    };
    const aggregateCalls = () => queryRaw.mock.calls.filter(([sql]: [Prisma.Sql]) => sql.sql.includes('effectiveItems')).length;
    return { params, aggregates, queryRaw, readGenerationToken, measure, aggregateCalls };
  }

  it('shares concurrent SQL, reduces each category separately and normalizes winner membership order', async () => {
    const { params, queryRaw, aggregates, measure, aggregateCalls } = setup();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
      if (!sql.sql.includes('effectiveItems')) return [];
      await gate;
      return aggregates;
    });
    const grinding = readGrindingPlanningBoardLoadSummary(params);
    const cutting = readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, category: 'cutting',
      leaderboardMaterializedBaseWhere: Prisma.sql`"CsvDashboardRow"."id" = ANY(${['row-1', 'row-2']}::text[])` });
    await vi.waitFor(() => expect(aggregateCalls()).toBe(1));
    release?.();
    expect((await grinding).unknownRequiredMinutesCount).toBe(1);
    expect((await cutting).load[0]).toMatchObject({ resourceCd: 'C-01', requiredMinutes: 5 });
    await readGrindingPlanningBoardLoadSummary(params);
    expect(aggregateCalls()).toBe(1);
    expect(measure.mock.calls.map(([phase]) => phase)).toEqual(['loadSummaryCompute', 'loadSummaryCacheHit', 'loadSummaryCacheHit']);
  });

  it('recomputes on generation changes and discards the previous generation', async () => {
    const { params, readGenerationToken, aggregateCalls } = setup();
    await readGrindingPlanningBoardLoadSummary(params);
    readGenerationToken.mockResolvedValue('generation-2');
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, cache: { ...params.cache, generationToken: 'generation-2' } });
    readGenerationToken.mockResolvedValue('generation-1');
    await readGrindingPlanningBoardLoadSummary(params);
    expect(aggregateCalls()).toBe(3);
  });

  it('isolates sites and base predicates', async () => {
    const { params, aggregateCalls } = setup();
    await readGrindingPlanningBoardLoadSummary(params);
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, siteKey: 'site-b' });
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, leaderboardMaterializedBaseWhere: Prisma.sql`FALSE` });
    expect(aggregateCalls()).toBe(3);
  });

  it('removes a failed shared promise and allows a subsequent retry', async () => {
    const { params, queryRaw, aggregates, aggregateCalls } = setup();
    const failure = new Error('aggregate SQL failed');
    let fail = true;
    queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
      if (!sql.sql.includes('effectiveItems')) return [];
      if (fail) throw failure;
      return aggregates;
    });
    const results = await Promise.allSettled([
      readGrindingPlanningBoardLoadSummary(params), readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, category: 'cutting' })
    ]);
    expect(results).toEqual([{ status: 'rejected', reason: failure }, { status: 'rejected', reason: failure }]);
    fail = false;
    await readGrindingPlanningBoardLoadSummary(params);
    expect(aggregateCalls()).toBe(2);
  });

  it('does not retain results when the generation changes during SQL', async () => {
    const { params, readGenerationToken, aggregateCalls } = setup();
    readGenerationToken.mockResolvedValueOnce('generation-2');
    await expect(readGrindingPlanningBoardLoadSummary(params)).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
    await readGrindingPlanningBoardLoadSummary(params);
    expect(aggregateCalls()).toBe(2);
  });

  it('accepts a generation that differs only in the raw row revision', async () => {
    const { params, readGenerationToken, aggregateCalls } = setup();
    const token = (rowsRevision: string) => planningGenerationToken(rowsRevision);
    readGenerationToken.mockResolvedValue(token('2'));
    const drifted = { ...params, cache: { ...params.cache, generationToken: token('1') } };
    await expect(readGrindingPlanningBoardLoadSummary(drifted)).resolves.toBeDefined();
    // The drifted aggregate is not kept, so the same key computes again.
    await readGrindingPlanningBoardLoadSummary(drifted);
    expect(aggregateCalls()).toBe(2);
  });

  function baseReads(oversized = false) {
    const { params, queryRaw, readGenerationToken } = setup();
    const paths: string[] = [];
    let failure: Error | undefined;
    queryRaw.mockImplementation(async (query: Prisma.Sql) => {
      if (!query.sql.includes('effectiveItems')) return [];
      const path = query.sql.includes('packedBase') ? 'pack' : query.sql.includes('"baseRows"') ? 'full' : 'cached';
      paths.push(path);
      if (path === 'cached' && failure) throw failure;
      if (path !== 'pack') return [];
      const columns = Array(14).fill('{}');
      if (oversized) columns[0] = 'a'.repeat(16 * 1024 * 1024);
      return [{ packedBase: JSON.stringify(columns) }] as never;
    });
    const token = (fingerprint: string, revision = '1') => JSON.stringify({
      leaderboardGeneration: JSON.stringify({ rowsRevision: revision }), overrideResourceFingerprint: fingerprint
    });
    const read = (before: string, after = before, siteKey = 'site-a') => {
      readGenerationToken.mockResolvedValue(after);
      return readGrindingPlanningBoardLoadSummary({ ...params, siteKey, missingStandardHoursRows: [],
        cache: { ...params.cache, generationToken: before } });
    };
    return { paths, read, token, fail: (error: Error) => { failure = error; } };
  }

  it('keeps six scopes across moves', async () => {
    const { paths, read, token } = baseReads();
    for (let i = 0; i < 6; i++) await read(token('a'), token('a'), String(i));
    await read(token('b'), token('b'), '0');
    expect(paths).toEqual([...Array(6).fill('pack'), 'cached']);
  });

  it('skips oversized packs until the base generation changes', async () => {
    const { paths, read, token } = baseReads(true);
    await read(token('a'));
    await read(token('b'));
    await read(token('c', '2'));
    expect(paths).toEqual(['pack', 'full', 'pack']);
  });

  it('evicts a failed base and retries once without packing', async () => {
    const { paths, read, token, fail } = baseReads();
    await read(token('a'));
    fail(new Error('unnest failed'));
    await read(token('b'));
    await read(token('c'));
    expect(paths).toEqual(['pack', 'cached', 'full', 'pack']);
  });

  it('does not retry a stale cached read', async () => {
    const { paths, read, token, fail } = baseReads();
    const { ApiError } = await import('../../../lib/errors.js');
    await read(token('a'));
    const stale = new ApiError(409, 'stale', undefined, 'STALE_PLANNING_BOARD_SNAPSHOT');
    fail(stale);
    await expect(read(token('b'))).rejects.toBe(stale);
    expect(paths).toEqual(['pack', 'cached']);
  });

  it('discards the cold base when source rows drift', async () => {
    const { paths, read, token } = baseReads();
    await read(token('a'), token('a', '2'));
    await read(token('b'));
    expect(paths).toEqual(['pack', 'pack']);
  });

  it('keeps the base across a cold move conflict without renewing its lifetime', async () => {
    const { paths, read, token } = baseReads();
    const now = vi.spyOn(Date, 'now').mockReturnValue(0);
    try {
      await expect(read(token('a'), token('b'))).rejects.toMatchObject({ statusCode: 409 });
      await read(token('b'));
      now.mockReturnValue(12 * 60 * 60 * 1000);
      await read(token('d'));
      now.mockReturnValue(12 * 60 * 60 * 1000 + 1);
      await read(token('d'));
      expect(paths).toEqual(['pack', 'cached', 'cached', 'pack']);
    } finally {
      now.mockRestore();
    }
  });

  it('recomputes a completed aggregate after its fixed lifetime', async () => {
    const { params, aggregateCalls } = setup();
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    try {
      await readGrindingPlanningBoardLoadSummary(params);
      now.mockReturnValue(1_000_000 + 12 * 60 * 60 * 1000 - 1);
      await readGrindingPlanningBoardLoadSummary(params);
      expect(aggregateCalls()).toBe(1);
      now.mockReturnValue(1_000_000 + 12 * 60 * 60 * 1000);
      await readGrindingPlanningBoardLoadSummary(params);
      expect(aggregateCalls()).toBe(1);
      now.mockReturnValue(1_000_000 + 12 * 60 * 60 * 1000 + 1);
      await readGrindingPlanningBoardLoadSummary(params);
      expect(aggregateCalls()).toBe(2);
    } finally {
      now.mockRestore();
    }
  });

  it('keeps a newer in-flight aggregate when an older generation arrives late', async () => {
    const { params, queryRaw, aggregates, readGenerationToken, aggregateCalls } = setup();
    readGenerationToken.mockResolvedValue('generation-2');
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    queryRaw.mockImplementation(async (sql: Prisma.Sql) => {
      if (!sql.sql.includes('effectiveItems')) return [];
      await gate;
      return aggregates;
    });
    const newer = { ...params, cache: { ...params.cache, generationToken: 'generation-2' } };
    const first = readGrindingPlanningBoardLoadSummary(newer);
    const late = readGrindingPlanningBoardLoadSummary(params);
    const second = readGrindingPlanningBoardLoadSummary(newer);
    await vi.waitFor(() => expect(aggregateCalls()).toBe(2));
    release?.();
    await expect(late).rejects.toMatchObject({ code: 'STALE_PLANNING_BOARD_SNAPSHOT' });
    await Promise.all([first, second]);
    expect(aggregateCalls()).toBe(2);
  });

  it('bounds retained entries', async () => {
    const { params, aggregateCalls } = setup();
    for (let site = 0; site < 129; site += 1) {
      await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, siteKey: `site-${site}` });
    }
    await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], ...params, siteKey: 'site-0' });
    expect(aggregateCalls()).toBe(130);
  });
});


describe('own minutes in load summary paths', () => {
  const settings = { ownSourceResourceCds: ['G-02'], values: [
    { resourceCd: 'G-02', fhincd: 'part', perUnitMinutes: 10, setupMinutes: 30 }
  ] };
  it.each([false, true])('resolves first-piece setup and unknown CSV (materialized=%s)', async (materialized) => {
    const sources = [1, 3].map((quantity, index) => ({ id: 'row', fseiban: 'S1', fhinCd: ' part ', productNo: '1',
      resourceCd: 'G-02', processOrder: '1', requiredMinutesRaw: '', requiredMinutes: null, plannedQuantity: 4,
      isCompleted: false, pieceId: `piece-${index}`, pieceQuantity: quantity, includeSetup: index === 0, quantityWarning: null }));
    const queryRaw = vi.fn(async (query: Prisma.Sql) => {
      if (query.sql.includes('effectiveItems')) return [1, 3].map((quantity, index) => ({
        originalResourceCd: 'G-02', effectiveResourceCd: 'G-02', fhincd: ' part ', quantity, includeSetup: index === 0,
        itemCount: 1n, unknownItemCount: 1n, requiredMinutesSum: null
      }));
      if (query.sql.includes('FROM "CsvDashboardRow"')) return sources;
      return [];
    });
    const summary = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'grinding', isResourceInCategory: () => true, resourceMinutes: settings,
      ...(materialized ? { leaderboardMaterializedBaseWhere: Prisma.sql`TRUE` } : { winnerRowIds: ['row'] }) });
    expect(summary.unknownRequiredMinutesCount).toBe(0);
    expect(summary.load[0]).toMatchObject({ requiredMinutes: 70, unfinishedItemCount: 2 });
  });
  it.each([false, true])('totals one setup and never transfers completed setup (materialized=%s)', async (materialized) => {
    const resourceMinutes = { ownSourceResourceCds: ['G-02'], values: [
      { resourceCd: 'G-02', fhincd: 'part', perUnitMinutes: 30, setupMinutes: 60 }
    ] };
    for (const firstCompleted of [false, true]) {
      const queryRaw = vi.fn(async (query: Prisma.Sql) => {
        if (query.sql.includes('FROM "CsvDashboardRow"')) {
          expect(query.sql).toContain('SELECT MIN(first_pc."position")');
          expect(query.sql).toContain('WHERE first_pc."pieceSetId" = ps."id"');
          if (materialized) {
            expect(query.sql).toContain('"requiredMinutes", "includeSetup"');
            return [
              ...(!firstCompleted ? [{ originalResourceCd: 'G-02', effectiveResourceCd: 'G-02', fhincd: 'part',
                quantity: 1, includeSetup: true, itemCount: 1n, unknownItemCount: 0n, requiredMinutesSum: 10 }] : []),
              { originalResourceCd: 'G-02', effectiveResourceCd: 'G-02', fhincd: 'part', quantity: 1, includeSetup: false,
                itemCount: 9n, unknownItemCount: 0n, requiredMinutesSum: 90 }
            ];
          }
          return Array.from({ length: 10 }, (_, index) => ({ id: 'row', fseiban: 'S1', fhinCd: 'part', productNo: '1',
            resourceCd: 'G-02', processOrder: '1', requiredMinutesRaw: '100', requiredMinutes: 100, plannedQuantity: 10,
            isCompleted: false, pieceId: `unit-${index}`, pieceQuantity: 1, includeSetup: index === 0,
            quantityWarning: null })).filter((_, index) => !firstCompleted || index !== 0);
        }
        return [];
      });
      const summary = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
        siteKey: 'site-a', category: 'grinding', isResourceInCategory: () => true, resourceMinutes,
        ...(materialized ? { leaderboardMaterializedBaseWhere: Prisma.sql`TRUE` } : { winnerRowIds: ['row'] }) });
      expect(summary.load[0]).toMatchObject({ requiredMinutes: firstCompleted ? 270 : 360,
        unfinishedItemCount: firstCompleted ? 9 : 10 });
    }
  });

  it.each([false, true])('uses each op bar source and excludes completed ranges (materialized=%s)', async (materialized) => {
    const resourceMinutes = { ownSourceResourceCds: [], values: [
      { resourceCd: 'G-01', fhincd: 'part', perUnitMinutes: 30, setupMinutes: 7,
        ops: [{ opNo: 1, minutes: 10, setupMinutes: 3 }, { opNo: 2, minutes: 20, setupMinutes: 4 }] },
      { resourceCd: 'G-02', fhincd: 'part', perUnitMinutes: 70, setupMinutes: 11,
        ops: [{ opNo: 1, minutes: 30, setupMinutes: 5 }, { opNo: 2, minutes: 40, setupMinutes: 6 }] },
      { resourceCd: 'G-03', fhincd: 'part', perUnitMinutes: 999, setupMinutes: 999,
        ops: [{ opNo: 1, minutes: 999, setupMinutes: 999 }, { opNo: 2, minutes: 999, setupMinutes: 999 }] }
    ] };
    for (const tailCompleted of [false, true]) {
      const sources = [0, 1].flatMap((pieceIndex) => [
        { opBarFromOpNo: null, opBarToOpNo: 1, opBarSourceResourceCd: 'G-01' },
        { opBarFromOpNo: 2, opBarToOpNo: null, opBarSourceResourceCd: 'G-02' }
      ].map((range) => ({ id: 'row', fseiban: 'S1', fhinCd: 'part', productNo: '1',
        resourceCd: 'G-01', processOrder: '1', requiredMinutesRaw: '100', requiredMinutes: 100,
        plannedQuantity: 2, isCompleted: false, pieceId: `unit-${pieceIndex}`, pieceQuantity: 1,
        includeSetup: pieceIndex === 0, completedOpNos: tailCompleted ? [2] : [], ...range })));
      const queryRaw = vi.fn(async (query: Prisma.Sql) => {
        if (query.sql.includes('effectiveItems')) {
          expect(query.sql).toContain("ELSE 'pieceops:'");
          return sources.map((source) => ({ ...source, originalResourceCd: 'G-01',
            effectiveResourceCd: source.opBarFromOpNo == null ? 'G-01' : 'G-03', fhincd: 'part', quantity: 1,
            itemCount: 1n, unknownItemCount: 0n, requiredMinutesSum: 50 }));
        }
        if (query.sql.includes('FROM "CsvDashboardRow"')) {
          expect(query.sql).toContain('ProductionScheduleSessakuPieceOpSplit');
          return sources;
        }
        if (query.sql.includes('SELECT "itemKey", "overrideResourceCd"')) return [0, 1].map((index) => ({
          itemKey: `pieceops:unit-${index}:2`, overrideResourceCd: 'G-03'
        }));
        return [];
      });
      const summary = await readGrindingPlanningBoardLoadSummary({ missingStandardHoursRows: [], client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
        siteKey: 'site-a', category: 'grinding', isResourceInCategory: () => true, resourceMinutes,
        ...(materialized ? { leaderboardMaterializedBaseWhere: Prisma.sql`TRUE` } : { winnerRowIds: ['row'] }) });
      expect(summary.unknownRequiredMinutesCount).toBe(0);
      expect(summary.load).toEqual([
        expect.objectContaining({ resourceCd: 'G-01', originalItemCount: tailCompleted ? 2 : 4,
          requiredMinutes: 23, unfinishedItemCount: 2 }),
        ...(!tailCompleted ? [expect.objectContaining({ resourceCd: 'G-03', requiredMinutes: 86,
          unfinishedItemCount: 2 })] : [])
      ]);
    }
  });

});


describe('row presence load scope', () => {
  it.each([true, false])('uses the shared presence predicate (materialized=%s)', async (materialized) => {
    const cutoff = new Date('2026-11-13T15:00:00Z');
    const queryRaw = vi.fn().mockResolvedValue([]);
    await readGrindingPlanningBoardLoadSummary({
      missingStandardHoursRows: [], client: { $executeRaw: vi.fn(), $queryRaw: queryRaw } as never,
      siteKey: 'site-a', category: 'all', isResourceInCategory: () => true, rowPresenceCutoff: cutoff,
      ...(materialized ? { leaderboardMaterializedBaseWhere: Prisma.sql`TRUE` } : { winnerRowIds: ['row'] })
    });
    const query = queryRaw.mock.calls.map(([query]) => query as Prisma.Sql).find((query) => query.sql.includes('FROM "CsvDashboardRow"'))!;
    expect(query.sql).toContain('SELECT 1 FROM "ProductionScheduleRowSeen" s');
    expect(query.sql).toContain('s."dataHash" = "CsvDashboardRow"."dataHash" AND s."lastSeenAt" >= ?');
    expect(query.values).toContainEqual(cutoff);
  });
});
