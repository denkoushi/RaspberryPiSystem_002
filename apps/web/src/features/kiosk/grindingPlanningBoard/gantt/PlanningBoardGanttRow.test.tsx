import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { PlanningBoardNonconformitiesContext } from '../planningBoardNonconformities';

import { dateToDay } from './planningBoardGanttLayout';
import { PlanningBoardGanttRow } from './PlanningBoardGanttRow';
import { PlanningBoardNonconformityLongPress } from './PlanningBoardNonconformityLongPress';

import type { GanttBar, GanttRow } from './planningBoardGanttLayout';

// jsdom has no PointerEvent, and without one fireEvent drops the button and the position.
class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly isPrimary: boolean;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.isPrimary = init.isPrimary ?? false;
  }
}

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

  it.each([false, true])('opens the window by holding the mark and keeps the next tap (completed: %s)', (isCompleted) => {
    vi.useFakeTimers();
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    try {
      const start = dateToDay('2026-11-04');
      const bars: GanttBar[] = [{ item: { itemId: 'grind', fseiban: 'S1', fhincd: 'PART', isCompleted } as GanttBar['item'],
        partKey: 'grind', resource: '305', due: '2026-11-12', start, end: start + 1, unknown: false, tone: isCompleted ? 'completed' : 'planned', overlaps: [], flagged: false }];
      const nc = (process: 'grinding' | 'cutting') => ({ id: process, process, discoveredOn: null, originDepartmentName: null, remarks: null,
        nonconformityContent: `${process} content`, dispositionContent: null, correctiveContent1: null, correctiveContent2: null, partName: null, machineName: null });
      const onToggleItem = vi.fn();
      const onDueDrop = vi.fn();
      const onCompletionTarget = vi.fn();
      const viewport = { current: null as HTMLDivElement | null };
      render(<PlanningBoardNonconformitiesContext.Provider value={new Map([['PART', [nc('grinding'), nc('cutting')]]])}>
        <div ref={(element) => { viewport.current = element; }}>
          <PlanningBoardGanttRow row={{ key: 'r', label: 'r', detail: 'd', bars, flagged: false, connectors: [] }} start={start} dayWidth={20} width={400} today="2026-11-09"
            selectedItemIds={new Set()} selectedParts={new Set()} resourceView
            disabled={false} dragDisabled={false} onToggleItem={onToggleItem} onDueDrop={onDueDrop} onCompletionTarget={onCompletionTarget} />
        </div>
        <PlanningBoardNonconformityLongPress viewport={viewport} />
      </PlanningBoardNonconformitiesContext.Provider>);
      const bar = screen.getByTestId('planning-gantt-bar-grind');
      fireEvent.pointerDown(bar, { pointerId: 1, button: 0, isPrimary: true, clientX: 8, clientY: 8 });
      act(() => { vi.advanceTimersByTime(500); });
      expect(screen.getByRole('region', { name: '不適合情報' })).toHaveTextContent('grinding content');
      expect(screen.getByRole('region', { name: '不適合情報' })).not.toHaveTextContent('cutting content');
      fireEvent.pointerUp(bar, { pointerId: 1, button: 0, clientX: 80, clientY: 8 });
      act(() => { vi.advanceTimersByTime(300); });
      expect(onToggleItem).not.toHaveBeenCalled();
      expect(onCompletionTarget).not.toHaveBeenCalled();
      expect(onDueDrop).not.toHaveBeenCalled();
      fireEvent.pointerDown(bar, { pointerId: 2, button: 0, isPrimary: true, clientX: 8, clientY: 8 });
      fireEvent.pointerUp(bar, { pointerId: 2, button: 0, clientX: 8, clientY: 8 });
      fireEvent.click(bar);
      expect(onCompletionTarget).toHaveBeenCalledTimes(1);
      expect(onToggleItem).toHaveBeenCalledTimes(isCompleted ? 0 : 1);
    } finally { vi.useRealTimers(); vi.unstubAllGlobals(); }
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
