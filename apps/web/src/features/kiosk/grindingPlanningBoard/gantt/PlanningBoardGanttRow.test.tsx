import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { PlanningBoardNonconformitiesContext } from '../planningBoardNonconformities';

import { dateToDay } from './planningBoardGanttLayout';
import { PlanningBoardGanttRow } from './PlanningBoardGanttRow';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';

describe('PlanningBoardGanttRow', () => {
  it('draws a click-through nonconformity mark on bars whose process is not the opposite one', () => {
    const start = dateToDay('2026-11-04');
    const bar = (itemId: string, resource: string): GanttBar => ({
      item: { itemId, fseiban: 'S1', fhincd: 'PART', isCompleted: false } as GanttBar['item'],
      partKey: itemId, resource, due: '2026-11-12', start, end: start + 1, unknown: false, tone: 'planned', overlaps: [], flagged: false
    });
    const row: GanttRow = { key: 'r', label: 'r', detail: 'd', bars: [bar('cut', '021'), bar('grind', '305')], flagged: false, connectors: [] };
    const nc = (process: 'grinding' | 'cutting') => ({ id: process, process, discoveredOn: null, originDepartmentName: null, remarks: null,
      nonconformityContent: null, dispositionContent: null, correctiveContent1: null, correctiveContent2: null, partName: null, machineName: null });
    render(<PlanningBoardNonconformitiesContext.Provider value={new Map([['PART', [nc('grinding')]]])}>
      <PlanningBoardGanttRow row={row} start={start} dayWidth={20} width={400} today="2026-11-09"
        selectedItemIds={new Set()} selectedParts={new Set()} resourceView
        disabled={false} dragDisabled={false} onToggleItem={vi.fn()} onDueDrop={vi.fn()} />
    </PlanningBoardNonconformitiesContext.Provider>);
    expect(screen.queryByTestId('planning-gantt-nonconformity-cut')).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-gantt-nonconformity-grind')).toHaveClass('pointer-events-none');
  });

  it.each([0, 8])('keeps the original row height with %i late LSLH bars', (count) => {
    const start = dateToDay('2026-11-04');
    const seibans = Array.from({ length: count }, (_, index) => `A000000${index}`);
    const bars = seibans.map((fseiban): GanttBar => ({
      item: { itemId: fseiban, fseiban, lslhSurface: true, isCompleted: false } as GanttBar['item'],
      partKey: fseiban, resource: '305', due: '2026-11-12', start, end: start + 1,
      unknown: false, tone: 'planned', overlaps: [], flagged: false
    }));
    const row: GanttRow = { key: '305', label: '機械305', detail: '機械の詳細', bars, flagged: false, connectors: [] };
    const rows = new Map(seibans.map((fseiban) => [fseiban, {
      fseiban, outsourceMarks: [], memo: null, surfaceSendOutDates: [{ date: '2026-11-05', note: null }]
    }]));
    const { container } = render(<DScheduleMinutesContext.Provider value={{ dueSource: 'scaw', rows }}>
      <PlanningBoardGanttRow row={row} start={start} dayWidth={20} width={400} today="2026-11-09"
        selectedItemIds={new Set()} selectedParts={new Set()} resourceView
        disabled={false} dragDisabled={false} onToggleItem={vi.fn()} onDueDrop={vi.fn()} />
    </DScheduleMinutesContext.Provider>);

    const element = container.firstElementChild as HTMLDivElement;
    expect(element.style.minHeight).toBe('56px');
    expect(element.style.height).toBe('');
    expect(screen.getByText(row.label).classList.contains('truncate')).toBe(true);
    expect(screen.getByText(row.detail).classList.contains('truncate')).toBe(true);
    expect(screen.queryAllByTestId('planning-gantt-late-star')).toHaveLength(count);
    expect(element.style.containIntrinsicSize).toBe('auto 56px');
  });
});
