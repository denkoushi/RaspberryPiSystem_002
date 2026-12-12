import * as fc from 'fast-check';
import { validate } from 'node-cron';
import { expect, it } from 'vitest';

import { buildCsvImportCrons, expandGmailScheduleTriggerKeys } from '../import-schedule-policy.js';

it('partitions every hour of a week into the daytime cron or the selected night cadence', () => {
  fc.assert(fc.property(
    fc.integer({ min: 0, max: 23 }),
    fc.integer({ min: 1, max: 23 }),
    fc.uniqueArray(fc.integer({ min: 0, max: 6 }), { minLength: 1, maxLength: 7 }),
    fc.constantFrom(null, 15, 20, 30, 60),
    fc.integer({ min: 0, max: 59 }),
    (startHour, length, days, intervalMinutes, offset) => {
      const endHour = (startHour + length) % 24;
      const startMinute = offset % (intervalMinutes ?? 60);
      const schedule = `5,35 * * * ${days.join(',')}`;
      const crons = buildCsvImportCrons(schedule, { startHour, endHour, intervalMinutes, startMinute })!;
      const keys = crons.flatMap((cron) => {
        expect(validate(cron)).toBe(true);
        return [...expandGmailScheduleTriggerKeys(cron)!];
      });
      const uniqueKeys = new Set(keys);
      expect(uniqueKeys.size).toBe(keys.length);

      const expected: string[] = [];
      for (let day = 0; day < 7; day += 1) {
        for (let hour = 0; hour < 24; hour += 1) {
          const distanceFromStart = (hour - startHour + 24) % 24;
          const atNight = distanceFromStart < length;
          const weekday = atNight && hour < startHour ? (day + 6) % 7 : day;
          if (!days.includes(weekday)) continue;
          if (!atNight) {
            expected.push(`5:${hour}:${day}`, `35:${hour}:${day}`);
          } else if (intervalMinutes !== null) {
            for (let minute = startMinute; minute < 60; minute += intervalMinutes) {
              expected.push(`${minute}:${hour}:${day}`);
            }
          }
        }
      }
      expect(uniqueKeys).toEqual(new Set(expected));
    }
  ));
});
