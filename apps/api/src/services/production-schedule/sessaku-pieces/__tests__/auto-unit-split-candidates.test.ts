import { describe, expect, it } from 'vitest';
import { autoUnitSplitCandidateSql, isFirstAutoUnitSplitProcess } from '../auto-unit-split-candidates.js';
import { isLaterProcessOrder } from '../../process-order.js';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';
import { PRODUCTION_SCHEDULE_DASHBOARD_ID } from '../../constants.js';
import { STRING_TRIM_CHARACTERS } from '../../grinding-planning-board/shared.js';

describe('automatic candidate SQL contract', () => {
  it.each([false, true])('filters schedule presence after splittable_rows only with a cutoff (fingerprints=%s)', includeInputVersion => {
    const query = (cutoff: Date | null) => autoUnitSplitCandidateSql('site', ['S'],
      { grindingResourceCds: [], cuttingExcludedResourceCds: [] }, [], [], { cutoff, includeInputVersion });
    const cutoff = new Date();
    const { sql, values } = query(cutoff);
    const eligible = sql.slice(sql.indexOf('eligible AS MATERIALIZED'));
    expect(sql.slice(0, sql.indexOf('eligible AS MATERIALIZED'))).not.toContain('ProductionScheduleRowSeen');
    expect(eligible).toContain('s."dataHash" = r."dataHash"');
    expect(values).toContain(cutoff);
    expect(query(null).sql).not.toContain('ProductionScheduleRowSeen');
  });
  it.each([false, true])('excludes held sets in both SQL gates (fingerprints=%s)', includeInputVersion => {
    const { sql } = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: [], cuttingExcludedResourceCds: [] },
      [], [], { includeInputVersion });
    const boundary = sql.indexOf('eligible AS MATERIALIZED');
    expect(sql.slice(0, boundary)).toContain('s."autoUnitSplitHeldAt" IS NULL');
    expect(sql.slice(boundary)).toContain('s."autoUnitSplitHeldAt" IS NULL');
  });
  it.each([
    ['20', '010', true], ['010', '10', false], ['１０', '10', false], [' ２０\t', '１０', true],
    ['A', 'a', isLaterProcessOrder('A', 'a')], ['a', 'A', isLaterProcessOrder('a', 'A')], ['0x20', '10', true], ['2e1', '10', true], ['A', 'B', false], ['B', 'A', true], ['AA', 'A', true], ['', '10', false]
  ])('compares normalized process orders %s / %s', (candidate, base, later) => {
    const item = { fseiban: 'S', fhincd: 'PART', originalResourceCd: '021', processOrder: candidate } as GrindingPlanningBoardItem;
    expect(isFirstAutoUnitSplitProcess(item, [{ ...item, processOrder: base as string }])).toBe(!later);
  });
  it('gates the probe by flags/defaults, quantity, progress, editable pieces, winners and raw part keys and conservative process order', () => {
    const sql = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: ['305'], cuttingExcludedResourceCds: ['MSZ'] });
    expect(sql.sql).toContain('COALESCE(c."unitSplitEnabled",');
    expect(sql.sql).toContain("IN ('021', '022')");
    expect(sql.sql).toContain('q."plannedQuantity" BETWEEN 2 AND 50');
    for (const table of ['ProductionScheduleProgress', 'ProductionScheduleExternalCompletion', 'ProductionScheduleSessakuPieceSet',
      'ProductionScheduleGrindingPlanningBoardOverride']) expect(sql.sql).toContain(table);
    expect(sql.sql).not.toContain('ProductionScheduleSessakuPieceHistory');
    expect(sql.sql).toContain('ProductionScheduleSessakuPieceOpCompletion');
    expect(sql.sql).toContain('NORMALIZE(e."rowData"');
    expect(sql.sql).toContain('ELSE false END');
    expect(sql.sql).toContain('WITH splittable_rows AS MATERIALIZED');
    const cheapGate = sql.sql.slice(0, sql.sql.indexOf('eligible AS MATERIALIZED'));
    expect(cheapGate).toContain('q."plannedQuantity" BETWEEN 2 AND 50');
    expect(cheapGate).toContain('p."quantity" BETWEEN 2 AND 50');
    expect(cheapGate).toContain('NOT p."isCompleted"');
    expect(sql.sql).toContain('ds."quantityWarning" IS NOT NULL');
    expect(sql.sql).toContain('dp."sourcePieceId" = p."id"');
    expect(sql.sql).toContain('ORDER BY array_position(?::text[], "fseiban"), "fseiban" COLLATE "C", "parentId" COLLATE "C", "id"');
    expect(sql.sql).toContain(`e."rowData"->>'FHINCD' = r."rowData"->>'FHINCD'`);
    expect(sql.values).toContain(STRING_TRIM_CHARACTERS);
    expect('\t\u3000PART\ufeff'.trim()).toBe('PART');
    for (const char of ['\t', '\u3000', '\ufeff']) expect(STRING_TRIM_CHARACTERS).toContain(char);
  });
  it('keeps candidate discovery scoped to the board order without input-generation scans', () => {
    const sql = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] });
    expect(sql.sql).toContain(`r."rowData"->>'FSEIBAN' = ANY(`);
    for (const removed of ['input_keys', 'input_generations', 'inputKey', 'ctid', 'xmin']) {
      expect(sql.sql).not.toContain(removed);
    }
  });
  it('compares cached structural rejections with current seiban rows and PieceSet versions before LIMIT', () => {
    const rejected = [{ parentId: 'row:blocked', inputVersion: 'old-version' }];
    const sql = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: [], cuttingExcludedResourceCds: [] }, [], rejected);
    expect(sql.sql).toContain('JSONB_TO_RECORDSET(');
    expect(sql.values).toContain(JSON.stringify(rejected));
    expect(sql.sql).toContain('rejected."inputVersion" = ((SELECT versions."inputVersion"');
    expect(sql.sql).toContain('v."rowData"');
    expect(sql.sql).toContain('TO_JSONB(v)');
    expect(sql.sql).toContain(`v."rowData"->>'FSEIBAN' = BTRIM(COALESCE(k."fseiban", ''), ?)`);
    expect(sql.sql).toContain(`v."fseiban" = r."rowData"->>'FSEIBAN'`);
    expect(sql.sql).not.toContain('ProductionScheduleSessakuPieceHistory');
  });
  it('materializes CSV fingerprints once per seiban with an index probe, row ordering and missing-row NULLs', () => {
    const sql = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: [], cuttingExcludedResourceCds: [] });
    expect(sql.sql).toContain('csv_versions AS MATERIALIZED (SELECT k."fseiban", csv."rows" FROM version_keys k CROSS JOIN LATERAL (');
    expect(sql.sql).toContain(') ORDER BY v."id") AS "rows"');
    expect(sql.sql).toContain('FROM "CsvDashboardRow" v WHERE v."csvDashboardId" = ?');
    expect(sql.sql).not.toContain('GROUP BY k."fseiban"');
    expect(sql.sql).toContain(`LEFT JOIN csv_versions csv ON csv."fseiban" = r."rowData"->>'FSEIBAN'`);
    expect(sql.sql).toContain('csv."rows",');
    for (const alias of ['v', 'o', 'po', 'pc', 'c', 's', 'q', 'e', 'ds', 'd', 'versions']) {
      expect(sql.sql).toContain(`${alias}."csvDashboardId" = ?`);
    }
    expect(sql.values).toContain(PRODUCTION_SCHEDULE_DASHBOARD_ID);
    expect(sql.sql).not.toContain('= v."csvDashboardId"');
  });
  it.each([false, true])('omits lock fingerprints only without cached rejections (rejected=%s)', (hasRejected) => {
    const rejected = hasRejected ? [{ parentId: 'row:blocked', inputVersion: 'old' }] : [];
    const sql = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: [], cuttingExcludedResourceCds: [] },
      [], rejected, { includeInputVersion: false });
    for (const fragment of ['version_keys', 'csv_versions', 'input_versions', '"inputVersion"', 'MD5(', 'JSONB_AGG(']) {
      expect(sql.sql.includes(fragment)).toBe(hasRejected);
    }
    expect(sql.sql.includes('JSONB_TO_RECORDSET(')).toBe(hasRejected);
    expect(sql.sql).toContain('eligible AS MATERIALIZED');
  });
  it('continues lock discovery in exactly the same order as the candidate query', () => {
    const after = { fseiban: 'S', parentId: 'row:previous', id: 'previous' };
    const query = autoUnitSplitCandidateSql('site', ['S', 'T'], { grindingResourceCds: [], cuttingExcludedResourceCds: [] },
      [], [], { includeInputVersion: false, after });
    expect(query.sql).toContain('(array_position(?::text[], "fseiban"), "fseiban" COLLATE "C", "parentId" COLLATE "C", "id") >');
    expect(query.values.slice(-7)).toEqual([['S', 'T'], ['S', 'T'], 'S', 'S', 'row:previous', 'previous', ['S', 'T']]);
  });
  it.each([{ parentIds: [] }, { parentIds: ['row:selected'] }])('restricts both discovery gates to the fixed parent scope $parentIds', ({ parentIds }) => {
    const query = autoUnitSplitCandidateSql('site', ['S'], { grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] },
      [], [], { parentIds });
    const gates = query.sql.split('eligible AS MATERIALIZED');
    for (const gate of gates) expect(gate).toContain(')) = ANY(?::text[])');
    expect(query.values.filter((value) => Array.isArray(value) && JSON.stringify(value) === JSON.stringify(parentIds))).toHaveLength(2);
  });
  it('optionally excludes raw parent IDs without changing the default candidate query or ordering', () => {
    const policy = { grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] };
    const original = autoUnitSplitCandidateSql('site', ['S'], policy);
    const empty = autoUnitSplitCandidateSql('site', ['S'], policy, []);
    expect(empty.sql).toBe(original.sql); expect(empty.values).toEqual(original.values);
    const excluded = ['row:first', 'row:second'];
    const paged = autoUnitSplitCandidateSql('site', ['S'], policy, excluded);
    expect(paged.sql).toContain(') <> ALL(?::text[])');
    expect(paged.values).toContainEqual(excluded);
    expect(paged.sql).toContain('ORDER BY array_position(?::text[], "fseiban"), "fseiban" COLLATE "C", "parentId" COLLATE "C", "id"');
  });
});
