import { WORK_EPSILON, workingPeriods } from '../planningBoardGanttLayout';

// One ULP of a JST day between 16384 and 32768. Keep the rounding of each
// addition in placeForward, including its tolerance at the end of a period.
const TICKS = 2 ** 38;
const EPS = WORK_EPSILON * TICKS;
const MAX_STOPS = 512;
type Stop = { lo: number; hi: number; out: number };
export type Jump = { ticks: number; stops: Stop[] };

function upperBound<T>(rows: T[], value: number, key: (row: T) => number) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(rows[mid]!) <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function workClock(hours: number, pauses: boolean) {
  let day = 0;
  const periods = workingPeriods(hours, pauses).map(period => {
    const start = Math.round(period.start * TICKS);
    const end = Math.round(period.end * TICKS);
    const offset = day;
    day += end - start;
    return { start, end, offset, limit: day };
  });

  // Outside the small intervals around breaks the work coordinate is a translation.
  function apply(jump: Jump, x: number) {
    const phase = x % day;
    const stop = jump.stops[upperBound(jump.stops, phase, s => s.lo) - 1];
    return stop && phase <= stop.hi ? x - phase + stop.out : x + jump.ticks;
  }

  function shifted(stops: Stop[], shift: number) {
    const result: Stop[] = [];
    const base = shift - shift % day;
    for (const cycle of [base, base + day]) {
      for (const stop of stops) {
        const lo = Math.max(0, stop.lo + cycle - shift);
        const hi = Math.min(day - 1, stop.hi + cycle - shift);
        if (lo <= hi) result.push({ lo, hi, out: stop.out + cycle });
      }
    }
    return result;
  }

  function single(minutes: number): Jump | undefined {
    if (!Number.isFinite(minutes) || minutes < 0) return;
    if (minutes / 1440 <= WORK_EPSILON) return { ticks: 0, stops: [] };
    const exact = minutes / 1440 * TICKS;
    const ticks = Math.round(exact);
    // Subtracting whole ticks stays exact. Half ties depend on the incoming cursor parity.
    if (exact >= 2 ** 52 || Math.abs(exact - ticks) === 0.5) return;
    // Before a break the next start snaps a rounded cursor. After crossing
    // it, placeForward drops the unrounded remainder up to EPS.
    const edges = periods.map(({ offset }) => ({
      lo: offset - Math.floor(EPS), hi: offset + Math.floor(EPS - (exact - ticks)), out: offset
    }));
    return { ticks, stops: shifted(shifted(edges, 0), ticks) };
  }

  // Within a left stop the input to the right is constant.
  function compose(a: Jump, b: Jump): Jump {
    if (!a.ticks) return b;
    if (!b.ticks) return a;
    const right = shifted(b.stops, a.ticks);
    const stops: Stop[] = [];
    let i = 0;
    for (const left of a.stops) {
      while (right[i] && right[i]!.hi < left.lo) stops.push(right[i++]!);
      if (right[i] && right[i]!.lo < left.lo) stops.push({ ...right[i]!, hi: left.lo - 1 });
      stops.push({ ...left, out: apply(b, left.out) });
      while (right[i] && right[i]!.hi <= left.hi) i++;
      if (right[i] && right[i]!.lo <= left.hi) right[i]!.lo = left.hi + 1;
    }
    while (i < right.length) stops.push(right[i++]!);
    let length = 0;
    for (const stop of stops) {
      const last = stops[length - 1];
      if (last && last.hi + 1 === stop.lo && last.out === stop.out) last.hi = stop.hi;
      else stops[length++] = stop;
    }
    stops.length = length;
    return { ticks: a.ticks + b.ticks, stops };
  }

  function summary(left: Jump, join: Jump, right: Jump, stats: { stops: number }) {
    function merge(a: Jump, b: Jump) {
      if (a.ticks && b.ticks) stats.stops += a.stops.length + b.stops.length;
      return compose(a, b);
    }
    const prefix = merge(left, join);
    if (prefix.stops.length > MAX_STOPS) return;
    const result = merge(prefix, right);
    if (result.stops.length <= MAX_STOPS) return result;
  }

  function advance(start: number, jump: Jump) {
    const date = Math.floor(start);
    if (date < 16384 || date >= 32768 || jump.ticks >= 2 ** 52) return;
    const time = (start - date) * TICKS;
    const from = periods[upperBound(periods, time, p => p.end)]!;
    const next = apply(jump, from.offset + time - from.start);
    const phase = next % day;
    const to = periods[upperBound(periods, phase, p => p.limit)]!;
    const result = date + Math.floor(next / day) + (to.start + phase - to.offset) / TICKS;
    return result < 32768 ? result : undefined;
  }
  // Calendar days to days of working time only.
  const spans = workingPeriods(hours, pauses);
  const length = spans.reduce((sum, p) => sum + p.end - p.start, 0);
  function work(time: number) {
    const date = Math.floor(time), phase = time - date;
    return spans.reduce((sum, p) => sum + Math.max(0, Math.min(phase, p.end) - p.start), date * length);
  }
  return { hours, pauses, single, compose, summary, advance, work };
}
