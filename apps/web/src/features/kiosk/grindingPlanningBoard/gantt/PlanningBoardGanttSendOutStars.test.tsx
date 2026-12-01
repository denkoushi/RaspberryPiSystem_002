import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';

import { dateToDay } from './planningBoardGanttLayout';
import { PlanningBoardGanttSendOutStars } from './PlanningBoardGanttSendOutStars';

import type { GanttBar } from './planningBoardGanttLayout';

const bar = (fseiban: string, lslhSurface = true, afterLslhSurface = false) => ({ item: { fseiban, lslhSurface, afterLslhSurface } }) as unknown as GanttBar;

describe('PlanningBoardGanttSendOutStars', () => {
  it('places one star per send-out day of the seibans on the row', () => {
    const rows = new Map([
      ['A0000001', { fseiban: 'A0000001', outsourceMarks: [], memo: null, surfaceSendOutDates: [{ date: '2026-11-10', note: null }, { date: '2026-11-12', note: '（ＣＴ以外）' }] }],
      ['B0000002', { fseiban: 'B0000002', outsourceMarks: [], memo: null, surfaceSendOutDates: [{ date: '2026-11-10', note: null }] }]
    ]);
    rows.set('PAINT', { fseiban: 'PAINT', outsourceMarks: [], memo: null, surfaceSendOutDates: [{ date: '2026-11-15', note: null }] });
    rows.set('REGRIND', { fseiban: 'REGRIND', outsourceMarks: [], memo: null, surfaceSendOutDates: [{ date: '2026-11-16', note: null }] });
    const start = dateToDay('2026-11-04');
    render(<DScheduleMinutesContext.Provider value={{ dueSource: 'scaw', rows }}>
      <PlanningBoardGanttSendOutStars bars={[bar('A0000001'), bar('A0000001'), bar('B0000002'), bar('C0000003'), bar('PAINT', false), bar('REGRIND', true, true)]} start={start} dayWidth={20} />
    </DScheduleMinutesContext.Provider>);
    const stars = screen.getAllByTestId('planning-gantt-send-out-star');
    expect(stars.map((star) => star.style.left)).toEqual(['120px', '160px']);
  });
  it('keeps each star inside a calendar row that starts in the middle of a day', () => {
    const day = dateToDay('2026-11-10');
    const rows = new Map([['A0000001', { fseiban: 'A0000001', outsourceMarks: [], memo: null, surfaceSendOutDates: ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12'].map((date) => ({ date, note: null })) }]]);
    const start = day + 0.75;
    const window = { key: '0', day, start, end: start + 2, periods: [{ start, end: start + 2 }], working: false };
    render(<DScheduleMinutesContext.Provider value={{ dueSource: 'scaw', rows }}>
      <PlanningBoardGanttSendOutStars bars={[bar('A0000001')]} start={start} dayWidth={100} foldedWindow={window} />
    </DScheduleMinutesContext.Provider>);
    expect(screen.getAllByTestId('planning-gantt-send-out-star').map((star) => [star.style.left, star.style.width]))
      .toEqual([['0px', '25px'], ['25px', '100px'], ['125px', '75px']]);
  });
});
