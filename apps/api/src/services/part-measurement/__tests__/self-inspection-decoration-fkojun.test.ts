import { beforeEach, describe, expect, it, vi } from 'vitest';

const findMany = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/prisma.js', () => ({ prisma: { partMeasurementTemplate: { findMany } } }));

import {
  buildLeaderboardDecorations,
  ensureSelfInspectionTemplatesForRows,
  type SelfInspectionDecorationCache
} from '../self-inspection/decoration.js';
import type { SelfInspectionTemplate } from '../self-inspection/shared.js';

function template(id: string, fkojun: string, siblingGroupId: string | null): SelfInspectionTemplate {
  return {
    id,
    fhincd: 'PART-1',
    processGroup: 'CUTTING',
    resourceCd: 'R1',
    fkojun,
    templateScope: 'THREE_KEY',
    isActive: true,
    siblingGroupId,
    selfInspectionMode: 'FULL',
    selfInspectionFixedCount: null,
    selfInspectionSampleSize: null,
    visualTemplate: { drawingImageRelativePath: '/drawing.png' },
    items: [{ markerXRatio: '0.5', markerYRatio: '0.5', lowerLimit: '9', upperLimit: '11', valueKind: 'NUMERIC' }]
  } as unknown as SelfInspectionTemplate;
}

function decorationCache(templates: SelfInspectionTemplate[]): SelfInspectionDecorationCache {
  return {
    policy: { grindingResourceCds: [], cuttingExcludedResourceCds: [] } as never,
    searchedTemplateKeys: new Set(),
    templateByKey: new Map(templates.map((value) => [
      `PART-1::CUTTING::${value.fkojun}::R1`, value
    ])),
    resourceCdsBySiblingGroupId: new Map([['group-10', ['R1', 'R2']]]),
    invalidatedScheduleRowIds: new Set(),
    sessionsByScheduleRowId: new Map([['row-1', null]])
  };
}

const row = {
  id: 'row-1',
  plannedQuantity: 5,
  rowData: {
    FKOJUN: 10,
    FSIGENCD: 'R1',
    FHINCD: 'PART-1',
    ProductNo: 'PO-1',
    FHINMEI: '品名',
    FSEIBAN: 'FS-1'
  }
};

describe('self-inspection schedule decoration FKOJUN selection', () => {
  it('offers matching Mishima drawings in candidate order without replacing the Sendai resource', async () => {
    const sendaiRow = { ...row, rowData: { ...row.rowData, FSIGENCD: 'A1' } };
    const cache = decorationCache([]);
    cache.sendaiResourceCds = new Set(['A1']);
    cache.mishimaCandidates = new Map();
    findMany.mockResolvedValueOnce([
      { ...template('first', '10', null), name: '図面1', version: 1, updatedAt: new Date() },
      { ...template('second', '10', null), name: '図面2', resourceCd: 'R2', version: 2, updatedAt: new Date() },
      { ...template('legacy', '', null), version: 3, updatedAt: new Date() }
    ]);
    await ensureSelfInspectionTemplatesForRows(cache, [sendaiRow]);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { AND: expect.arrayContaining([expect.objectContaining({
        OR: [expect.objectContaining({ fhincd: 'PART-1', processGroup: 'CUTTING' })],
        resourceCd: { notIn: ['A1'], mode: 'insensitive' }
      })]) }
    }));
    const [result] = await buildLeaderboardDecorations([sendaiRow], {}, cache);
    expect(result.selfInspectionTemplateCandidates?.map((candidate) => candidate.id)).toEqual(['second', 'first']);
    expect(result.selfInspectionResourceCds).toEqual(['A1']);
    expect(result.selfInspectionEntryPath).toContain('resourceCd=A1');
  });

  it('prefers the matching FKOJUN template and exposes its active sibling resources', async () => {
    const result = await buildLeaderboardDecorations(
      [row],
      {},
      decorationCache([template('order-10', '10', 'group-10'), template('legacy', '', null)])
    );

    expect(result[0]?.selfInspectionTemplateId).toBe('order-10');
    expect(result[0]?.selfInspectionResourceCds).toEqual(['R1', 'R2']);
  });

  it('keeps the parent inspection path and all five required entries', async () => {
    const result = await buildLeaderboardDecorations(
      [row],
      {},
      decorationCache([template('order-10', '10', 'group-10')])
    );

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: row.id,
      hasSelfInspectionDrawing: true,
      resolvedPlannedQuantity: 5,
      resolvedRequiredEntryCount: 5
    });
    expect(result[0]?.selfInspectionEntryPath).toContain('scheduleRowId=row-1');
  });

  it('falls back to the blank-FKOJUN template for legacy schedule rows', async () => {
    const result = await buildLeaderboardDecorations(
      [{ ...row, rowData: { ...row.rowData, FKOJUN: 20 } }],
      {},
      decorationCache([template('legacy', '', null)])
    );

    expect(result[0]?.selfInspectionTemplateId).toBe('legacy');
    expect(result[0]?.selfInspectionResourceCds).toEqual(['R1']);
  });
});

describe('schedule row column coercion', () => {
  it('trims padded strings and stringifies numbers for key fields', async () => {
    const result = await buildLeaderboardDecorations(
      [{ ...row, rowData: { ...row.rowData, FKOJUN: ' 10 ', FSIGENCD: ' R1 ', ProductNo: 77 } }],
      {},
      decorationCache([template('order-10', '10', 'group-10')])
    );

    expect(result[0]?.selfInspectionTemplateId).toBe('order-10');
    expect(result[0]?.selfInspectionEntryPath).toContain('productNo=77');
  });

  it('treats JSON null FKOJUN as blank and drops rows whose required column is null or missing', async () => {
    const nullFkojun = await buildLeaderboardDecorations(
      [{ ...row, rowData: { ...row.rowData, FKOJUN: null } }],
      {},
      decorationCache([template('order-10', '10', 'group-10'), template('legacy', '', null)])
    );
    expect(nullFkojun[0]?.selfInspectionTemplateId).toBe('legacy');

    const { FSEIBAN: _omit, ...withoutSeiban } = row.rowData;
    const missing = await buildLeaderboardDecorations(
      [{ ...row, rowData: withoutSeiban }, { ...row, rowData: { ...row.rowData, FHINMEI: null } }],
      {},
      decorationCache([template('legacy', '', null)])
    );
    expect(missing.map((item) => item.hasSelfInspectionDrawing)).toEqual([false, false]);
  });

  it('skips template lookup for rows without a resource code or part code', async () => {
    findMany.mockReset();
    const { FSIGENCD: _omit, ...withoutResource } = row.rowData;
    await ensureSelfInspectionTemplatesForRows(decorationCache([]), [
      { rowData: withoutResource },
      { rowData: { ...row.rowData, FHINCD: null } }
    ]);
    expect(findMany).not.toHaveBeenCalled();
  });
});

describe('ensureSelfInspectionTemplatesForRows across batches', () => {
  beforeEach(() => {
    findMany.mockReset();
  });

  it('searches the dedicated FKOJUN template even when the blank one was cached by an earlier batch', async () => {
    const legacy = template('legacy', '', null);
    const dedicated = template('order-10', '10', null);
    findMany.mockResolvedValueOnce([legacy]).mockResolvedValueOnce([legacy, dedicated]).mockResolvedValue([]);
    const cache = decorationCache([]);
    const blankRow = { ...row, rowData: { ...row.rowData, FKOJUN: '' } };

    await ensureSelfInspectionTemplatesForRows(cache, [blankRow]);
    await ensureSelfInspectionTemplatesForRows(cache, [row]);
    const result = await buildLeaderboardDecorations([row], {}, cache);

    expect(findMany).toHaveBeenCalledTimes(2);
    expect(result[0]?.selfInspectionTemplateId).toBe('order-10');

    await ensureSelfInspectionTemplatesForRows(cache, [row]);
    await ensureSelfInspectionTemplatesForRows(cache, [{ ...row, id: 'row-2' }]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  it('remembers a searched FKOJUN key with no dedicated template and falls back to the blank one', async () => {
    const legacy = template('legacy', '', null);
    findMany.mockResolvedValueOnce([legacy]).mockResolvedValue([]);
    const cache = decorationCache([]);
    const row20 = { ...row, rowData: { ...row.rowData, FKOJUN: 20 } };

    await ensureSelfInspectionTemplatesForRows(cache, [row20]);
    await ensureSelfInspectionTemplatesForRows(cache, [row20]);
    const result = await buildLeaderboardDecorations([row20], {}, cache);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(result[0]?.selfInspectionTemplateId).toBe('legacy');
  });
});
