import { describe, expect, it } from 'vitest';

import {
  buildPartCoverage,
  dropCompletionSince,
  type CoverageInspection,
  type CoverageScheduleRow,
  type PartCoverageInput,
} from '../part-coverage.js';

const MACHINE = 'ＡＢＣ１２３－９９９';
const at = (jst: string): Date => new Date(`${jst}+09:00`);

let rowSequence = 0;
const scheduleRow = (overrides: Partial<CoverageScheduleRow> = {}): CoverageScheduleRow => {
  rowSequence += 1;
  return {
    id: `row-${rowSequence}`,
    fseiban: 'S1',
    partCode: 'P1',
    partName: '部品',
    resourceCd: '101',
    fkojun: '10',
    supersededAt: null,
    createdAt: at('2026-05-01T09:00:00'),
    lastSeenAt: at('2026-11-30T09:00:00'),
    isCompleted: false,
    completionRecordedAt: null,
    isExternallyCompleted: false,
    isResourceSwapCompleted: false,
    events: [],
    ...overrides,
  };
};
const finishedEvent = (resourceCd: string, jst: string, status = 'C') => ({ resourceCd, status, at: at(jst) });
const drawing = (createdAt = '2026-06-01T00:00:00', resourceCd = '101') => ({
  partCode: 'P1',
  resourceCd,
  fkojun: null,
  isActive: true,
  createdAt: at(createdAt),
});
const inspection = (overrides: Partial<CoverageInspection> = {}): CoverageInspection => ({
  fseiban: 'S1',
  partCode: 'P1',
  resourceCd: '101',
  completedAt: null,
  entryCount: 0,
  ...overrides,
});

const coverage = (overrides: Partial<PartCoverageInput>) =>
  buildPartCoverage({
    scheduleRows: [],
    drawings: [],
    inspections: [],
    seibanMachines: [{ fseiban: 'S1', machineName: MACHINE }],
    machines: ['ABC123'],
    serialSince: '2026-04-22',
    extraSerials: [],
    presenceCutoff: null,
    ...overrides,
  }).machines[0]!;

// 検査済みの別の列を1つ添えて、行と列が表から落ちないようにする
const withDone = (extra: Partial<PartCoverageInput>) =>
  coverage({
    ...extra,
    scheduleRows: [...(extra.scheduleRows ?? []), scheduleRow({ partCode: 'P0', resourceCd: '900' })],
    inspections: [...(extra.inspections ?? []), inspection({ partCode: 'P0', resourceCd: '900', completedAt: at('2026-11-01T00:00:00') })],
  });
const cellOf = (machine: ReturnType<typeof coverage>, partCode: string, resourceCd: string) => {
  const index = machine.columns.findIndex((column) => column.partCode === partCode && column.resourceCd === resourceCd);
  return machine.rows[0]!.cells[index];
};

describe('buildPartCoverage cell states', () => {
  it('shows machine name in half width', () => {
    expect(coverage({}).machineName).toBe('ABC123-999');
  });

  it('marks finished inspection as done and entries only as wip', () => {
    const finished = [finishedEvent('101', '2026-11-20T10:00:00')];
    const machine = withDone({
      scheduleRows: [scheduleRow({ isCompleted: true, events: finished })],
      inspections: [inspection({ entryCount: 2 })],
      drawings: [drawing()],
    });
    expect(cellOf(machine, 'P0', '900')).toBe('done');
    expect(cellOf(machine, 'P1', '101')).toBe('wip');
  });

  it('judges todo, no-drawing and before-drawing', () => {
    const rows = [
      scheduleRow({ partCode: 'P2', resourceCd: '102' }),
      scheduleRow({ partCode: 'P3', resourceCd: '103', isCompleted: true, events: [finishedEvent('103', '2026-11-10T10:00:00')] }),
      scheduleRow({ partCode: 'P4', resourceCd: '104' }),
      scheduleRow({ partCode: 'P5', resourceCd: '105', isCompleted: true, events: [finishedEvent('105', '2026-05-10T10:00:00')] }),
    ];
    const drawings = ['P2', 'P5'].map((partCode, index) => ({ ...drawing(), partCode, resourceCd: `10${index === 0 ? 2 : 5}` }));
    const machine = withDone({ scheduleRows: rows, drawings });
    expect(cellOf(machine, 'P2', '102')).toBe('todo');
    expect(cellOf(machine, 'P3', '103')).toBe('noDrawingFinished');
    expect(cellOf(machine, 'P4', '104')).toBe('noDrawingPending');
    expect(cellOf(machine, 'P5', '105')).toBe('beforeDrawing');
  });

  it('judges missed, and missedManual when completion has no status event', () => {
    const machine = withDone({
      scheduleRows: [
        scheduleRow({ isCompleted: true, events: [finishedEvent('101', '2026-11-30T10:00:00')] }),
        scheduleRow({ partCode: 'P2', resourceCd: '102', isCompleted: true, completionRecordedAt: at('2026-11-10T10:00:00') }),
      ],
      drawings: [drawing(), { ...drawing(), partCode: 'P2', resourceCd: '102' }],
    });
    expect(cellOf(machine, 'P1', '101')).toBe('missed');
    expect(cellOf(machine, 'P2', '102')).toBe('missedManual');
  });

  it('ignores a status X only completion and shows none', () => {
    const machine = withDone({
      scheduleRows: [scheduleRow({ isExternallyCompleted: true, events: [finishedEvent('101', '2026-11-30T10:00:00', 'X')] })],
      drawings: [drawing()],
    });
    expect(machine.columns.some((column) => column.partCode === 'P1')).toBe(false);
  });
});

describe('buildPartCoverage selection and layout', () => {
  it('moves inspection to the worked resource on a resource swap', () => {
    const swapped = scheduleRow({
      resourceCd: '101',
      isCompleted: true,
      isResourceSwapCompleted: true,
      events: [finishedEvent('202', '2026-11-25T10:00:00')],
    });
    const machine = coverage({
      scheduleRows: [swapped],
      inspections: [inspection({ resourceCd: '101', completedAt: at('2026-11-26T10:00:00') })],
    });
    expect(machine.columns.map((column) => column.resourceCd)).toEqual(['202']);
    expect(machine.rows[0]!.cells).toEqual(['done']);
  });

  it('keeps an inspection on the replaced resource when it belongs to another part', () => {
    const machine = coverage({
      scheduleRows: [
        scheduleRow({ isResourceSwapCompleted: true, isExternallyCompleted: true, events: [finishedEvent('202', '2026-10-01T09:00:00')] }),
        scheduleRow({ partCode: 'P2', resourceCd: '300' }),
      ],
      inspections: [inspection({ partCode: 'P2', completedAt: at('2026-10-02T09:00:00') })],
    });
    expect(cellOf(machine, 'P2', '101')).toBe('done');
  });

  it('keeps only serials first imported on or after serialSince, counting superseded rows', () => {
    const done = { isCompleted: true, events: [finishedEvent('101', '2026-11-20T10:00:00')] };
    const machine = coverage({
      seibanMachines: ['S1', 'S2', 'S3'].map((fseiban) => ({ fseiban, machineName: MACHINE })),
      scheduleRows: [
        scheduleRow({ fseiban: 'S1', ...done }),
        scheduleRow({ fseiban: 'S2', ...done, createdAt: at('2026-04-21T23:59:59') }),
        scheduleRow({ fseiban: 'S3', ...done, createdAt: at('2026-04-22T00:00:00') }),
        scheduleRow({ fseiban: 'S3', ...done, createdAt: at('2026-03-01T00:00:00'), supersededAt: at('2026-03-02T00:00:00') }),
      ],
      inspections: ['S1', 'S2', 'S3'].map((fseiban) => inspection({ fseiban, completedAt: at('2026-11-21T00:00:00') })),
    });
    expect(machine.rows.map((row) => row.fseiban)).toEqual(['S1']);
  });

  it('keeps an extra serial imported before serialSince', () => {
    const machine = coverage({
      extraSerials: ['S1'],
      scheduleRows: [scheduleRow({ createdAt: at('2026-03-04T00:00:00') })],
      inspections: [inspection({ completedAt: at('2026-11-21T00:00:00') })],
    });
    expect(machine.rows.map((row) => row.fseiban)).toEqual(['S1']);
  });

  it('treats a completion at or after the send day as not finished yet', () => {
    const until = at('2026-12-07T00:00:00');
    const late = scheduleRow({ isExternallyCompleted: true, events: [finishedEvent('101', '2026-12-07T00:00:00')] });
    const manual = scheduleRow({ isCompleted: true, completionRecordedAt: at('2026-12-07T05:00:00') });
    const onTime = scheduleRow({ isExternallyCompleted: true, events: [finishedEvent('101', '2026-12-06T23:59:59')] });
    expect(dropCompletionSince(late, until)).toMatchObject({ isExternallyCompleted: false, events: [] });
    expect(dropCompletionSince(manual, until).isCompleted).toBe(false);
    expect(dropCompletionSince(onTime, until)).toEqual(onTime);
  });

  it('drops absent unfinished rows, MH parts and non-machine resources', () => {
    const machine = coverage({
      presenceCutoff: at('2026-12-01T00:00:00'),
      scheduleRows: [
        scheduleRow({ lastSeenAt: at('2026-12-01T09:00:00') }),
        scheduleRow({ partCode: 'P2', lastSeenAt: at('2026-11-01T00:00:00') }),
        scheduleRow({ partCode: 'MH1', lastSeenAt: at('2026-12-01T09:00:00') }),
        scheduleRow({ partCode: 'P3', resourceCd: 'MSZ', lastSeenAt: at('2026-12-01T09:00:00') }),
      ],
      inspections: [inspection({ entryCount: 1 })],
    });
    expect(machine.columns.map((column) => column.partCode)).toEqual(['P1']);
    expect(cellOf(machine, 'P1', '101')).toBe('wip');
  });

  it('orders columns by most common process, smaller on ties, then resource code, and adds inspection-only last', () => {
    const rows = [
      scheduleRow({ resourceCd: '300', fkojun: '10' }),
      scheduleRow({ resourceCd: '200', fkojun: '20' }),
      scheduleRow({ resourceCd: '200', fkojun: '30', fseiban: 'S2' }),
      scheduleRow({ resourceCd: '100', fkojun: '10', fseiban: 'S2' }),
    ];
    const machine = coverage({
      seibanMachines: ['S1', 'S2'].map((fseiban) => ({ fseiban, machineName: MACHINE })),
      scheduleRows: rows,
      inspections: [
        inspection({ resourceCd: '300', entryCount: 1 }),
        inspection({ fseiban: 'S2', resourceCd: '100', entryCount: 1 }),
        inspection({ resourceCd: '050', entryCount: 1 }),
      ],
    });
    expect(machine.columns.map((column) => column.resourceCd)).toEqual(['100', '300', '200', '050']);
  });

  it('同じ品番の部品名の表記が違っても、列を二重に出さず、最も多い名前で出す', () => {
    const machine = withDone({
      scheduleRows: ['X軸ベース', 'x軸ベース', 'ｘ軸ベース'].map((partName) => scheduleRow({ partName })),
      drawings: [drawing()],
    });
    const columns = machine.columns.filter((column) => column.partCode === 'P1');
    expect(columns.map((column) => column.partName)).toEqual(['x軸ベース']);
  });
});
