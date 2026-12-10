import { toJstDate } from '../../lib/jst-date.js';

export function isInSignagePeriod(
  schedule: { startsOn?: Date | null; endsOn?: Date | null },
  now: Date,
): boolean {
  const date = toJstDate(now);
  return (!schedule.startsOn || schedule.startsOn <= date) && (!schedule.endsOn || date <= schedule.endsOn);
}

export function getWeightedRotation(
  schedules: ReadonlyArray<{ displaySeconds?: number | null }>,
  defaultSeconds: number,
  now: Date,
) {
  const second = Math.floor(now.getTime() / 1000);
  if (schedules.every(({ displaySeconds }) => displaySeconds == null)) {
    const position = second % (schedules.length * defaultSeconds);
    return { currentIndex: Math.floor(position / defaultSeconds), secondsUntilSwitch: defaultSeconds - (position % defaultSeconds) };
  }
  const durations = schedules.map(({ displaySeconds }) => displaySeconds ?? defaultSeconds);
  const cycle = durations.reduce((sum, duration) => sum + duration, 0);
  let offset = ((second % cycle) + cycle) % cycle;
  const currentIndex = durations.findIndex((duration) => {
    if (offset < duration) return true;
    offset -= duration;
    return false;
  });
  return { currentIndex, secondsUntilSwitch: durations[currentIndex] - offset };
}
