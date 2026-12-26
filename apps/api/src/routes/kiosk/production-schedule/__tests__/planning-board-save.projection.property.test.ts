import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import type { ProductionScheduleGrindingPlanningBoardOverride } from '@prisma/client';
import { projectChangedItems, projectCurrentItems } from '../../../../services/production-schedule/grinding-planning-board/project-changed-items.js';
import type { CurrentProjection } from '../../../../services/production-schedule/grinding-planning-board/shared.js';
import { encodeSessakuPieceKey, sessakuPieceKeyFromRow } from '../../../../services/production-schedule/sessaku-pieces/piece-key.js';

function fixture(mixed: boolean) {
  const rows = ['021', '021', mixed ? '305' : '021', '021', '021', '021'].map((FSIGENCD, i) => ({
    id: String(i), updatedAt: new Date(0), rowData: {
      FSEIBAN: 'S', ProductNo: String(i), FHINCD: 'P', FSIGENCD, FKOJUN: '20', FSIGENSHOYORYO: '100'
    }
  }));
  const key = sessakuPieceKeyFromRow(rows[0]!.rowData);
  const current = {
    rows, state: { seibanOrder: ['S'] }, policy: { grindingResourceCds: ['305'], cuttingExcludedResourceCds: [] },
    details: new Map(rows.map(row => [row.id, { updatedAt: row.updatedAt, rowNotes: [],
      orderSupplements: [{ plannedQuantity: 2, plannedEndDate: null }],
      productionScheduleProgress: null, productionScheduleExternalCompletion: null }])),
    progressRows: [], ranks: { rows: new Map() }, overrides: new Map(),
    pieceSets: new Map([[encodeSessakuPieceKey(key), { ...key, version: 1, plannedQuantity: 2, pieces: [
      { id: 'a', position: 1, quantity: 1, isCompleted: false, opSplits: [{ fromOpNo: 3, sourceResourceCd: '021' }] },
      { id: 'b', position: 2, quantity: 1, isCompleted: false }
    ] }]]),
    resourceMinutes: { ownSourceResourceCds: ['021'], values: [] }
  } as unknown as CurrentProjection;
  current.byItemId = projectCurrentItems(current, current.overrides);
  return current;
}

it.each([false, true])('matches full ordered projection for inherited and split overrides (mixed=%s)', mixed => {
  const current = fixture(mixed);
  expect([...projectCurrentItems({ ...current, rows: [...current.rows].reverse() }, current.overrides)])
    .toEqual([...current.byItemId]);
  const parent = current.byItemId.get('piece:a')!.parentItemId!;
  const unchanged = [...current.byItemId.values()].find(item => item.sourceRowId === '1')!;
  fc.assert(fc.property(fc.integer({ min: 1, max: 100 }), alternateRank => {
    const override = { version: 1, alternateRank, overrideResourceCd: '022',
      overrideDueDate: null } as ProductionScheduleGrindingPlanningBoardOverride;
    for (const id of [parent, 'piece:a', 'pieceops:a:3']) {
      const overrides = new Map([[id, override]]);
      const partial = projectChangedItems(current, overrides);
      expect([...partial]).toEqual([...projectCurrentItems(current, overrides)]);
      expect(partial.get(unchanged.itemId)).toBe(unchanged);
      if (id !== parent) expect(partial.get('pieceops:a:3')!.itemRevision)
        .not.toBe(current.byItemId.get('pieceops:a:3')!.itemRevision);
      else expect(partial.get('piece:b')!.effectiveResourceCd).toBe('022');
    }
  }), { numRuns: 12 });
  const all = new Map([...current.byItemId.keys()].map((id, i) =>
    [id, { version: 1, alternateRank: 10 - i, overrideResourceCd: null, overrideDueDate: null } as ProductionScheduleGrindingPlanningBoardOverride]));
  expect([...projectChangedItems(current, all)]).toEqual([...projectCurrentItems(current, all)]);
});
