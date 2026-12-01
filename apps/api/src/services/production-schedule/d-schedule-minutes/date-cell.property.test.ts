import ExcelJS from 'exceljs';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { inferDate, readDate } from './date-cell.js';

const DAY = 86400000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
// 2024-01-01 to 2031-12-31 contains two leap days.
const meetingTime = fc.integer({ min: 0, max: 8 * 365 + 1 }).map((days) => Date.UTC(2024, 0, 1) + days * DAY);

function read(value: ExcelJS.CellValue, meeting: number, date1904 = false, strict = true) {
  const cell = new ExcelJS.Workbook().addWorksheet('架空').getCell('A1');
  cell.value = value;
  let ambiguous = 0;
  return { ...readDate(cell, iso(meeting), date1904, () => { ambiguous++; }, strict), ambiguous };
}

// The year window is four months back to eight months ahead with a 15-day margin.
// 100 and 220 days stay inside it for every month length.
const inWindow = fc.record({ meeting: meetingTime, offset: fc.integer({ min: -100, max: 220 }) })
  .map(({ meeting, offset }) => ({ meeting, target: meeting + offset * DAY }));

describe('date cell properties', () => {
  it('reads every spelling of a month/day back to the date it was written from', () => {
    fc.assert(fc.property(inWindow, fc.boolean(), fc.boolean(), fc.boolean(), fc.constantFrom('', '確定', '確定\n'),
      fc.array(fc.constantFrom(...'XYZ'), { maxLength: 3 }), fc.boolean(),
      ({ meeting, target }, padded, fullWidth, withYear, prefix, marks, strict) => {
        const date = new Date(target);
        const [month, day] = [date.getUTCMonth() + 1, date.getUTCDate()].map((part) => String(part).padStart(padded ? 2 : 1, '0'));
        const text = `${prefix}${withYear ? `${date.getUTCFullYear()}/` : ''}${month}/${day}${marks.length ? `(${marks.join('')})` : ''}`;
        const value = fullWidth ? text.replace(/[!-~]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0xFEE0)) : text;
        expect(read(value, meeting, false, strict)).toEqual({ date: iso(target), marks, memo: null, invalid: false, ambiguous: 0 });
      }));
  });

  it('reads native dates, serials and cached formulas of one day as the same date in both date systems', () => {
    fc.assert(fc.property(inWindow, fc.integer({ min: 0, max: 86399 }), fc.boolean(), fc.boolean(),
      ({ meeting, target }, seconds, date1904, formula) => {
        // Serials are anchored on a known day: 2024-01-01 is 45292 (1900 system) and 43830 (1904 system).
        const serial = (date1904 ? 43830 : 45292) + (target - Date.UTC(2024, 0, 1)) / DAY + seconds / 86400;
        for (const result of [serial, new Date(target + seconds * 1000)]) {
          expect(read(formula ? { formula: 'B1', result } : result, meeting, date1904))
            .toEqual({ date: iso(target), marks: [], memo: null, invalid: false, ambiguous: 0 });
        }
      }));
  });

  it('never reads a month/day as a different or nonexistent day, nor reports a date together with a problem', () => {
    fc.assert(fc.property(meetingTime, fc.integer({ min: 0, max: 13 }), fc.integer({ min: 0, max: 32 }), (meeting, month, day) => {
      const result = read(`${month}/${day}`, meeting);
      // Exactly one outcome: a date, an ambiguous year, or an unreadable value.
      expect(Number(result.date !== null) + result.ambiguous + Number(result.invalid)).toBe(1);
      if (result.date) {
        expect(result.date.slice(5)).toBe(`${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);
        expect(iso(Date.parse(result.date))).toBe(result.date);
      }
    }));
  });

  it('infers later calendar days as later dates within one meeting', () => {
    fc.assert(fc.property(meetingTime, fc.integer({ min: -100, max: 219 }), (meeting, offset) => {
      const [first, next] = [offset, offset + 1].map((days) => {
        const date = new Date(meeting + days * DAY);
        return inferDate(date.getUTCMonth() + 1, date.getUTCDate(), iso(meeting));
      });
      expect(Date.parse(next!) - Date.parse(first!)).toBe(DAY);
    }));
  });

  it('accepts a written year exactly when the date is within three years of the meeting', () => {
    fc.assert(fc.property(meetingTime, fc.integer({ min: -1500, max: 1500 }), (meeting, offset) => {
      const target = iso(meeting + offset * DAY);
      const shifted = (years: number) => `${Number(iso(meeting).slice(0, 4)) + years}${iso(meeting).slice(4)}`;
      const within = target >= shifted(-3) && target <= shifted(3);
      // A meeting on Feb 29 has no same day three years away; the bound then falls on either side of it.
      fc.pre(!iso(meeting).endsWith('02-29'));
      expect(read(target.replaceAll('-', '/'), meeting)).toMatchObject({ date: within ? target : null, invalid: !within, ambiguous: 0 });
    }));
  });
});
