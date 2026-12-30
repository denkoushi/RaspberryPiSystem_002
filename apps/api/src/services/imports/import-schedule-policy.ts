import { z } from 'zod';

import { CsvImporterFactory } from './csv-importer-factory.js';
import { ApiError } from '../../lib/errors.js';
import type { BackupConfig, CsvImportTarget } from '../backup/backup-config.js';

export const MIN_CSV_IMPORT_INTERVAL_MINUTES = 5;

export function isMasterCsvTarget({ type }: CsvImportTarget): boolean {
  return CsvImporterFactory.getRegisteredTypes().some(registered => registered === type);
}

// 通常マスタはファイルと解析結果を種別ごとに1件だけ保持する。
export function assertUniqueMasterTargets(targets: CsvImportTarget[] = []): void {
  const seen = new Set<CsvImportTarget['type']>();
  for (const target of targets) {
    if (!isMasterCsvTarget(target)) continue;
    if (seen.has(target.type)) throw new ApiError(400, `同じマスタを複数指定できません: ${target.type}`);
    seen.add(target.type);
  }
}

const hour = z.number().int().min(0).max(23);
export const csvImportNightSchema = z.object({
  startHour: hour,
  endHour: hour,
  intervalMinutes: z.literal([15, 20, 30, 60]).refine(
    (value) => value >= MIN_CSV_IMPORT_INTERVAL_MINUTES,
    `夜の間隔は${MIN_CSV_IMPORT_INTERVAL_MINUTES}分以上で指定してください`
  ).nullable(),
  startMinute: z.number().int().min(0).max(59),
}).refine((night) => night.startHour !== night.endHour, {
  path: ['endHour'],
  message: '夜の始まりと終わりは異なる時刻を指定してください',
}).refine((night) => night.intervalMinutes === null || night.startMinute < night.intervalMinutes, {
  path: ['startMinute'],
  message: '夜の開始の分は夜の間隔より小さくしてください',
});

type CsvImportNight = z.infer<typeof csvImportNightSchema>;

function hasCsvDashboardTarget(schedule: { targets?: CsvImportTarget[] }): boolean {
  return Array.isArray(schedule.targets) && schedule.targets.some((target) => target.type === 'csvDashboards');
}

function isGmailCsvDashboardSchedule(
  schedule: { provider?: 'dropbox' | 'gmail'; targets?: CsvImportTarget[] },
  fallbackProvider: 'local' | 'dropbox' | 'gmail'
): boolean {
  const provider = schedule.provider ?? fallbackProvider;
  return provider === 'gmail' && hasCsvDashboardTarget(schedule);
}

function expandCronPart(part: string, min: number, max: number): number[] | null {
  const range = part.match(/^(\d+)-(\d+)$/);
  if (range) {
    const start = Number(range[1]);
    const end = Number(range[2]);
    if (start < min || end > max || start > end) {
      return null;
    }
    return Array.from({ length: end - start + 1 }, (_, index) => start + index);
  }

  if (!/^\d+$/.test(part)) return null;
  const value = Number(part);
  if (!Number.isInteger(value) || value < min || value > max) {
    return null;
  }
  return [value];
}

export function expandCronField(field: string, min: number, max: number): Set<number> | null {
  const stepped = field.match(/^(.+)\/(\d+)$/);
  const base = stepped?.[1] ?? field;
  const step = stepped ? Number(stepped[2]) : 1;
  if (!Number.isSafeInteger(step) || step <= 0) return null;
  const parts = base === '*' ? [`${min}-${max}`] : base.split(',');
  const values = new Set<number>();
  for (const part of parts) {
    const expanded = expandCronPart(part.trim(), min, max);
    if (!expanded) {
      return null;
    }
    for (const value of expanded) {
      // node-cron applies the divisor to every value of the expanded field.
      if (value % step === 0) values.add(value);
    }
  }
  return values.size > 0 ? values : null;
}

/** 夜を設定できるのは盤面の「毎時」と同じ、日・月の指定がない毎時 cron。 */
export function buildCsvImportCrons(schedule: string, night?: CsvImportNight): string[] | null {
  if (!night) return [schedule];
  const [minutes, hours, dom, month, weekdays, extra] = schedule.trim().split(/\s+/);
  if (extra || hours !== '*' || dom !== '*' || month !== '*' || !weekdays || !expandCronField(minutes, 0, 59)?.size) {
    return null;
  }
  const days = expandCronField(weekdays, 0, 6);
  if (!days?.size) return null;

  const crons: string[] = [];
  const add = (minuteField: string, from: number, to: number, dayField: string) => {
    if (from >= to) return;
    const hourField = to - from === 1 ? String(from) : `${from}-${to - 1}`;
    crons.push(`${minuteField} ${hourField} * * ${dayField}`);
  };
  const { startHour, endHour, intervalMinutes, startMinute } = night;
  const wraps = startHour > endHour;
  if (wraps) {
    add(minutes, endHour, startHour, weekdays);
  } else {
    add(minutes, 0, startHour, weekdays);
    add(minutes, endHour, 24, weekdays);
  }
  if (intervalMinutes !== null) {
    const nightMinutes: number[] = [];
    for (let m = startMinute; m < 60; m += intervalMinutes) nightMinutes.push(m);
    add(nightMinutes.join(','), startHour, wraps ? 24 : endHour, weekdays);
    if (wraps) {
      const nextDays = [...days].map((day) => (day + 1) % 7).sort((a, b) => a - b);
      add(nightMinutes.join(','), 0, endHour, nextDays.length === 7 ? '*' : nextDays.join(','));
    }
  }
  return crons;
}

/** minute/hour/dayOfWeek の交差判定用。dayOfMonth/month は `*` のみ対応。 */
export function expandGmailScheduleTriggerKeys(cron: string): Set<string> | null {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) {
    return null;
  }

  const [minuteField, hourField, dayOfMonthField, monthField, dayOfWeekField] = parts;
  if (dayOfMonthField !== '*' || monthField !== '*') {
    return null;
  }

  const minutes = expandCronField(minuteField ?? '', 0, 59);
  const hours = expandCronField(hourField ?? '', 0, 23);
  const daysOfWeek = expandCronField(dayOfWeekField ?? '', 0, 6);
  if (!minutes || !hours || !daysOfWeek) {
    return null;
  }

  const triggers = new Set<string>();
  for (const minute of minutes) {
    for (const hour of hours) {
      for (const dayOfWeek of daysOfWeek) {
        triggers.add(`${minute}:${hour}:${dayOfWeek}`);
      }
    }
  }
  return triggers;
}

function formatTriggerSample(triggerKey: string): string {
  const [minute, hour, dayOfWeek] = triggerKey.split(':');
  return `${minute} ${hour} * * ${dayOfWeek}`;
}

export function detectGmailScheduleMinuteCollisions(config: BackupConfig): string[] {
  const warnings: string[] = [];
  const activeSchedules = (config.csvImports ?? []).filter(
    (schedule) => schedule.enabled && isGmailCsvDashboardSchedule(schedule, config.storage.provider)
  );

  const triggersByScheduleId = new Map<string, Set<string>>();
  const indeterminateScheduleIds: string[] = [];

  for (const schedule of activeSchedules) {
    const crons = buildCsvImportCrons(schedule.schedule, schedule.night);
    const triggers = crons?.map(expandGmailScheduleTriggerKeys);
    if (!triggers || triggers.some((keys) => keys === null)) {
      indeterminateScheduleIds.push(schedule.id);
      continue;
    }
    triggersByScheduleId.set(schedule.id, new Set(triggers.flatMap((keys) => [...keys!])));
  }

  for (const scheduleId of indeterminateScheduleIds) {
    warnings.push(
      `Gmail csvDashboards schedule "${scheduleId}" uses a cron shape that cannot be checked for collisions (dayOfMonth/month must be * for detection)`
    );
  }

  const scheduleIds = Array.from(triggersByScheduleId.keys());
  for (let i = 0; i < scheduleIds.length; i += 1) {
    for (let j = i + 1; j < scheduleIds.length; j += 1) {
      const scheduleIdA = scheduleIds[i]!;
      const scheduleIdB = scheduleIds[j]!;
      const triggersA = triggersByScheduleId.get(scheduleIdA)!;
      const triggersB = triggersByScheduleId.get(scheduleIdB)!;
      const overlap = [...triggersA].filter((trigger) => triggersB.has(trigger));
      if (overlap.length === 0) {
        continue;
      }
      const sample = overlap.slice(0, 3).map(formatTriggerSample).join(', ');
      warnings.push(
        `Gmail csvDashboards schedules may run at the same time (${sample}): ${scheduleIdA}, ${scheduleIdB}`
      );
    }
  }

  return warnings;
}

export function extractIntervalMinutes(schedule: string): number | null {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length !== 5) {
    return null;
  }
  const [minute, hour, dayOfMonth, month] = parts;
  if (hour !== '*' || dayOfMonth !== '*' || month !== '*') {
    return null;
  }
  if (minute === '*') {
    return 1;
  }
  if (minute.startsWith('*/')) {
    const interval = parseInt(minute.slice(2), 10);
    return Number.isInteger(interval) ? interval : null;
  }
  return null;
}
