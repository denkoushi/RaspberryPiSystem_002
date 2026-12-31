import { DAY_MS, JST_OFFSET_MS } from '../../../../lib/time-constants';

// The axis is a JST wall-clock day number, independent of the browser time zone.
export const jstDay = (now: Date): number => (now.getTime() + JST_OFFSET_MS) / DAY_MS;
/** Inverse of {@link jstDay}: epoch milliseconds of a JST day number. */
export const jstDayToMs = (day: number): number => Math.round(day * DAY_MS - JST_OFFSET_MS);
