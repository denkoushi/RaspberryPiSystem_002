import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { aggregateInstrumentLoans, aggregateMachineInspections, aggregateRiggingInspections } from '../daily-inspection.js';

const days = ['2026-11-29', '2026-11-30', '2026-12-01'];
const at = fc.integer({ min: Date.UTC(2026, 10, 27), max: Date.UTC(2026, 11, 3) }).map((t) => new Date(t).toISOString());
const pick = <T>(xs: T[]) => fc.constantFrom(...xs);

const machineRows = fc.array(
  fc.record({
    id: fc.uuid(),
    rowData: fc.record({
      equipmentManagementNumber: pick(['A', 'B']),
      inspectionAt: at,
      inspectionItem: pick(['x', 'y']),
      inspectionResult: pick(['正常', '異常', '未使用', '']),
    }),
  }),
  { maxLength: 30 },
);
const riggingRows = fc.array(
  fc.record({
    id: fc.uuid(),
    rowData: fc.record({
      inspectedAt: at,
      managementNumber: pick(['G1', 'X1', '']),
      idNum: pick(['I1', '']),
      itemName: pick(['a', 'b']),
      locationName: pick(['FJV', 'Z']),
      result: pick(['正常', '異常']),
    }),
  }),
  { maxLength: 30 },
);
const loanRows = fc.array(
  fc.record({
    id: fc.uuid(),
    rowData: fc.record({
      managementNumber: pick(['M1', 'M2']),
      name: pick(['p_A', 'q']),
      borrowedAt: at,
      status: pick(['返却', 'Borrowed']),
    }),
  }),
  { maxLength: 30 },
);

const machines = [
  { equipmentManagementNumber: 'A', name: 'a', classification: 'CNC旋盤' },
  { equipmentManagementNumber: 'B', name: 'b', classification: null },
];
const gears = [{ managementNumber: 'G1', idNum: 'I1', name: 'g', storageLocation: 'FJV' }];
const inDays = (cells: Record<string, unknown>) => Object.keys(cells).every((d) => days.includes(d));

describe('daily inspection properties', () => {
  it('is independent of row order and keeps cells inside days', () => {
    fc.assert(
      fc.property(
        fc.tuple(machineRows, riggingRows, loanRows).chain(([m, r, l]) =>
          fc.tuple(fc.constant([m, r, l] as const), fc.shuffledSubarray(m, { minLength: m.length }), fc.shuffledSubarray(r, { minLength: r.length }), fc.shuffledSubarray(l, { minLength: l.length })),
        ),
        ([[m, r, l], m2, r2, l2]) => {
          const a = aggregateMachineInspections(machines, m, days);
          expect(aggregateMachineInspections(machines, m2, days)).toEqual(a);
          expect(a.every((x) => inDays(x.cells) && x.abnormal.every((y) => days.includes(y.day)))).toBe(true);
          const b = aggregateRiggingInspections(gears, r, days);
          expect(aggregateRiggingInspections(gears, r2, days)).toEqual(b);
          expect(b.every((x) => inDays(x.cells))).toBe(true);
          const c = aggregateInstrumentLoans(l, days);
          expect(aggregateInstrumentLoans(l2, days)).toEqual(c);
          expect(c.every((x) => inDays(x.cells))).toBe(true);
        },
      ),
      { numRuns: 100 },
    );
  });
});
