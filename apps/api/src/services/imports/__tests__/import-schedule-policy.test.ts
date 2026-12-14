import { describe, expect, it } from 'vitest';

import type { BackupConfig } from '../../backup/backup-config.js';
import {
  buildCsvImportCrons,
  csvImportNightSchema,
  detectGmailScheduleMinuteCollisions,
  expandGmailScheduleTriggerKeys,
  extractIntervalMinutes,
} from '../import-schedule-policy.js';

function createConfig(csvImports: NonNullable<BackupConfig['csvImports']>): BackupConfig {
  return {
    storage: { provider: 'gmail', options: {} },
    targets: [],
    csvImports,
  };
}

describe('import-schedule-policy', () => {
  describe('expandGmailScheduleTriggerKeys', () => {
    it('expands comma and wildcard minute lists', () => {
      const triggers = expandGmailScheduleTriggerKeys('15,30,45 * * * *');
      expect(triggers?.has('15:0:0')).toBe(true);
      expect(triggers?.has('30:0:0')).toBe(true);
      expect(triggers?.has('45:0:0')).toBe(true);
      expect(triggers?.has('16:0:0')).toBe(false);
    });

    it('returns null when dayOfMonth or month is not *', () => {
      expect(expandGmailScheduleTriggerKeys('15 6 1 * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('15 6 * 1 0')).toBeNull();
    });
  });

  describe('detectGmailScheduleMinuteCollisions', () => {
    it('detects a Saturday night trigger on Sunday and ignores the replaced daytime trigger', () => {
      const row = {
        provider: 'gmail' as const,
        enabled: true,
        replaceExisting: false,
        targets: [{ type: 'csvDashboards' as const, source: 'dashboard' }],
      };
      const night = { startHour: 20, endHour: 8, intervalMinutes: 20, startMinute: 3 };
      const warnings = detectGmailScheduleMinuteCollisions(createConfig([
        { ...row, id: 'sat', schedule: '10 * * * 6', night },
        { ...row, id: 'sun', schedule: '23 7 * * 0' },
        { ...row, id: 'replaced', schedule: '10 21 * * 6' },
      ]));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('23 7 * * 0');
      expect(warnings[0]).toContain('sat, sun');
    });

    it('does not warn when FHINMEI default cron avoids MeasuringInstrument minute collisions', () => {
      const warnings = detectGmailScheduleMinuteCollisions(
        createConfig([
          {
            id: 'csv-import-measuring-instrument-loans',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'a' }],
            schedule: '15,30,45 * * * *',
            enabled: true,
            replaceExisting: false,
          },
          {
            id: 'csv-import-seiban-machine-name-supplement',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'b' }],
            schedule: '18 6 * * 0',
            enabled: true,
            replaceExisting: false,
          },
        ])
      );

      expect(warnings).toEqual([]);
    });

    it('detects overlap between hourly multi-minute and weekly schedule', () => {
      const warnings = detectGmailScheduleMinuteCollisions(
        createConfig([
          {
            id: 'csv-import-measuring-instrument-loans',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'a' }],
            schedule: '15,30,45 * * * *',
            enabled: true,
            replaceExisting: false,
          },
          {
            id: 'csv-import-seiban-machine-name-supplement',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'b' }],
            schedule: '15 6 * * 0',
            enabled: true,
            replaceExisting: false,
          },
        ])
      );

      expect(warnings.some((warning) => warning.includes('csv-import-measuring-instrument-loans'))).toBe(true);
      expect(warnings.some((warning) => warning.includes('csv-import-seiban-machine-name-supplement'))).toBe(true);
    });

    it('does not warn when only minute matches but hour differs', () => {
      const warnings = detectGmailScheduleMinuteCollisions(
        createConfig([
          {
            id: 'schedule-a',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'a' }],
            schedule: '15 6 * * 0',
            enabled: true,
            replaceExisting: false,
          },
          {
            id: 'schedule-b',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'b' }],
            schedule: '15 7 * * 0',
            enabled: true,
            replaceExisting: false,
          },
        ])
      );

      expect(warnings).toEqual([]);
    });

    it('ignores disabled and non-gmail schedules', () => {
      const warnings = detectGmailScheduleMinuteCollisions(
        createConfig([
          {
            id: 'disabled-gmail',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'a' }],
            schedule: '15 6 * * 0',
            enabled: false,
            replaceExisting: false,
          },
          {
            id: 'dropbox-schedule',
            provider: 'dropbox',
            targets: [{ type: 'csvDashboards', source: 'a' }],
            schedule: '15 6 * * 0',
            enabled: true,
            replaceExisting: false,
          },
        ])
      );

      expect(warnings).toEqual([]);
    });

    it('warns when cron shape cannot be checked', () => {
      const warnings = detectGmailScheduleMinuteCollisions(
        createConfig([
          {
            id: 'unsupported-shape',
            provider: 'gmail',
            targets: [{ type: 'csvDashboards', source: 'a' }],
            schedule: '15 6 1 * 0',
            enabled: true,
            replaceExisting: false,
          },
        ])
      );

      expect(warnings).toEqual([
        'Gmail csvDashboards schedule "unsupported-shape" uses a cron shape that cannot be checked for collisions (dayOfMonth/month must be * for detection)',
      ]);
    });
  });
  describe('csvImportNightSchema', () => {
    const night = { startHour: 20, endHour: 8, intervalMinutes: 20 as number | null, startMinute: 3 };

    it('requires different start and end hours', () => {
      expect(csvImportNightSchema.safeParse(night).success).toBe(true);
      const same = csvImportNightSchema.safeParse({ ...night, endHour: 20 });
      expect(same.success).toBe(false);
      expect(same.error?.issues[0]?.path).toEqual(['endHour']);
    });

    it('requires the start minute to be smaller than the interval', () => {
      expect(csvImportNightSchema.safeParse({ ...night, startMinute: 19 }).success).toBe(true);
      const equal = csvImportNightSchema.safeParse({ ...night, startMinute: 20 });
      expect(equal.success).toBe(false);
      expect(equal.error?.issues[0]?.path).toEqual(['startMinute']);
      expect(csvImportNightSchema.safeParse({ ...night, intervalMinutes: null, startMinute: 59 }).success).toBe(true);
    });
  });

  describe('expandGmailScheduleTriggerKeys field rules', () => {
    it('expands ranges and keeps a single-value range', () => {
      expect([...expandGmailScheduleTriggerKeys('10-12 6 * * 0')!].sort()).toEqual(['10:6:0', '11:6:0', '12:6:0']);
      expect([...expandGmailScheduleTriggerKeys('5-5 6 * * 0')!]).toEqual(['5:6:0']);
    });

    it('rejects reversed and out-of-range ranges', () => {
      expect(expandGmailScheduleTriggerKeys('6-5 6 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('0-59 6 * * 0')).not.toBeNull();
      expect(expandGmailScheduleTriggerKeys('58-60 6 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('0 0-23 * * 0')).not.toBeNull();
      expect(expandGmailScheduleTriggerKeys('0 23-24 * * 0')).toBeNull();
    });

    it('rejects non-integer and out-of-range single values', () => {
      expect(expandGmailScheduleTriggerKeys('59 23 * * 6')).not.toBeNull();
      expect(expandGmailScheduleTriggerKeys('60 6 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('0 24 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('0 6 * * 7')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('1.5 6 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('a 6 * * 0')).toBeNull();
    });

    it('applies the step divisor and rejects a zero or oversized step', () => {
      const keys = expandGmailScheduleTriggerKeys('*/15 6 * * 0')!;
      expect([...keys].sort()).toEqual(['0:6:0', '15:6:0', '30:6:0', '45:6:0']);
      expect(expandGmailScheduleTriggerKeys('*/0 6 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('*/99999999999999999999 6 * * 0')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('1/2 6 * * 0')).toBeNull();
    });

    it('rejects crons that do not have exactly five fields', () => {
      expect(expandGmailScheduleTriggerKeys('0 6 * *')).toBeNull();
      expect(expandGmailScheduleTriggerKeys('0 6 * * 0 0')).toBeNull();
    });
  });

  describe('extractIntervalMinutes', () => {
    it('reads the interval of an hourly cron', () => {
      expect(extractIntervalMinutes('*/15 * * * *')).toBe(15);
      expect(extractIntervalMinutes('* * * * *')).toBe(1);
    });

    it('returns null unless hour, dayOfMonth and month are each *', () => {
      expect(extractIntervalMinutes('*/15 6 * * *')).toBeNull();
      expect(extractIntervalMinutes('*/15 * 1 * *')).toBeNull();
      expect(extractIntervalMinutes('*/15 * * 1 *')).toBeNull();
      expect(extractIntervalMinutes('* 6 * * *')).toBeNull();
      expect(extractIntervalMinutes('* * 1 * *')).toBeNull();
      expect(extractIntervalMinutes('* * * 1 *')).toBeNull();
    });

    it('returns null for other shapes', () => {
      expect(extractIntervalMinutes('*/15 * * *')).toBeNull();
      expect(extractIntervalMinutes('*/15 * * * * *')).toBeNull();
      expect(extractIntervalMinutes('5 * * * *')).toBeNull();
      expect(extractIntervalMinutes('*/x * * * *')).toBeNull();
    });
  });

  describe('buildCsvImportCrons', () => {
    const base = { startHour: 1, endHour: 5, intervalMinutes: null, startMinute: 0 };

    it('returns the schedule as is without a night', () => {
      expect(buildCsvImportCrons('10 6 1 * 2')).toEqual(['10 6 1 * 2']);
    });

    it('cuts the night out of the day for a same-day night', () => {
      expect(buildCsvImportCrons('10 * * * *', base)).toEqual(['10 0 * * *', '10 5-23 * * *']);
      expect(buildCsvImportCrons('10 * * * *', { ...base, startHour: 0 })).toEqual(['10 5-23 * * *']);
    });

    it('treats an equal start and end as not wrapping', () => {
      expect(buildCsvImportCrons('10 * * * *', { ...base, startHour: 5, endHour: 5 })).toEqual([
        '10 0-4 * * *',
        '10 5-23 * * *',
      ]);
    });

    it('cuts the night out of the day for a night that wraps midnight', () => {
      expect(buildCsvImportCrons('10 * * * *', { ...base, startHour: 22, endHour: 6 })).toEqual(['10 6-21 * * *']);
    });

    it('adds the night trigger crons', () => {
      expect(buildCsvImportCrons('10 * * * *', { ...base, intervalMinutes: 30, startMinute: 10 })).toEqual([
        '10 0 * * *',
        '10 5-23 * * *',
        '10,40 1-4 * * *',
      ]);
    });

    it('moves the after-midnight part of a wrapping night to the next weekday', () => {
      const wrapping = { startHour: 22, endHour: 6, intervalMinutes: 30, startMinute: 0 };
      expect(buildCsvImportCrons('10 * * * 1', wrapping)).toEqual([
        '10 6-21 * * 1',
        '0,30 22-23 * * 1',
        '0,30 0-5 * * 2',
      ]);
      expect(buildCsvImportCrons('10 * * * 6', wrapping)).toEqual([
        '10 6-21 * * 6',
        '0,30 22-23 * * 6',
        '0,30 0-5 * * 0',
      ]);
      expect(buildCsvImportCrons('10 * * * 6,0', wrapping)?.[2]).toBe('0,30 0-5 * * 0,1');
      expect(buildCsvImportCrons('10 * * * *', wrapping)?.[2]).toBe('0,30 0-5 * * *');
    });

    it('returns null when the schedule cannot take a night', () => {
      expect(buildCsvImportCrons('10 * * * * *', base)).toBeNull();
      expect(buildCsvImportCrons('10 6 * * *', base)).toBeNull();
      expect(buildCsvImportCrons('10 * 1 * *', base)).toBeNull();
      expect(buildCsvImportCrons('10 * * 1 *', base)).toBeNull();
      expect(buildCsvImportCrons('10 * * *', base)).toBeNull();
      expect(buildCsvImportCrons('60 * * * *', base)).toBeNull();
      expect(buildCsvImportCrons('10 * * * 7', base)).toBeNull();
    });
  });

  describe('detectGmailScheduleMinuteCollisions pairs', () => {
    const row = {
      provider: 'gmail' as const,
      enabled: true,
      replaceExisting: false,
      targets: [{ type: 'csvDashboards' as const, source: 'dashboard' }],
    };

    it('compares every pair of schedules once', () => {
      const warnings = detectGmailScheduleMinuteCollisions(createConfig([
        { ...row, id: 'a', schedule: '10 6 * * 0' },
        { ...row, id: 'b', schedule: '10 6 * * 0' },
        { ...row, id: 'c', schedule: '10 6 * * 0' },
      ]));
      expect(warnings).toHaveLength(3);
      expect(warnings[0]).toMatch(/: a, b$/);
      expect(warnings[1]).toMatch(/: a, c$/);
      expect(warnings[2]).toMatch(/: b, c$/);
    });

    it('warns only for the pair that overlaps', () => {
      const warnings = detectGmailScheduleMinuteCollisions(createConfig([
        { ...row, id: 'a', schedule: '10 6 * * 0' },
        { ...row, id: 'b', schedule: '20 7 * * 0' },
        { ...row, id: 'c', schedule: '10 6 * * 0' },
      ]));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/: a, c$/);
    });
  });
});
