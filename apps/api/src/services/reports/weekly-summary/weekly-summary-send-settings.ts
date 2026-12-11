import { createRequire } from 'node:module';
import { z } from 'zod';

import { env } from '../../../config/env.js';
import { ApiError } from '../../../lib/errors.js';
import { DAY_MS } from '../../../lib/jst-date.js';
import { prisma } from '../../../lib/prisma.js';
import { parseWeeklySummaryRecipients } from './weekly-summary-mail.js';
import type { WeeklySummaryKind } from './weekly-summary.config.js';

const TIME_PATTERN = /^(?:[5-9]|1[0-2]):(?:00|30)$/;
const NO_TO = '自動送信には宛先が1件以上要ります';
const NO_DOMAIN = '送信先のドメインが設定されていません';

export const weeklySummaryLocalPartSchema = z.string().trim().toLowerCase().refine(
  (value) => value.length <= 64 && /^[a-z0-9][a-z0-9._+-]*$/.test(value) && !value.endsWith('.') && !value.includes('..'),
  '@より前の部分を半角で入れてください',
);
const recipientsSchema = z.array(z.object({ localPart: weeklySummaryLocalPartSchema, kind: z.enum(['to', 'cc']) }));
export const weeklySummarySendSettingsSchema = z.object({
  enabled: z.boolean(),
  weekday: z.number().int().min(0).max(6),
  time: z.string().regex(TIME_PATTERN),
  recipients: recipientsSchema,
}).superRefine(({ enabled, recipients }, ctx) => {
  if (new Set(recipients.map(({ localPart }) => localPart)).size !== recipients.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['recipients'], message: 'もう入っています' });
  }
  if (enabled && !recipients.some(({ kind }) => kind === 'to')) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['recipients'], message: NO_TO });
  }
});

type WeeklySummarySendSettings = z.infer<typeof weeklySummarySendSettingsSchema>;

export function weeklySummaryCron({ weekday, time }: Pick<WeeklySummarySendSettings, 'weekday' | 'time'>): string {
  const [hour, minute] = time.split(':').map(Number);
  return `${minute} ${hour} * * ${weekday}`;
}

// node-cron v3 と同じ照合を使い、従来の env cron もそのまま動かす。
const TimeMatcher = createRequire(import.meta.url)('node-cron/src/time-matcher.js') as new (
  expression: string, timezone: string,
) => { match(date: Date): boolean; expressions: string[] };

export function latestWeeklySummarySchedule(cron: string, now: Date): Date | undefined {
  const matcher = new TimeMatcher(cron, 'Asia/Tokyo');
  const seconds = matcher.expressions[0]!.split(',').map(Number).sort((a, b) => b - a);
  const cutoff = +now - DAY_MS;
  for (let minute = Math.floor(+now / 60_000) * 60_000; minute + 59_000 >= cutoff; minute -= 60_000) {
    const second = seconds.find((second) => minute + second * 1_000 <= +now);
    if (second === undefined) continue;
    const date = new Date(minute + second * 1_000);
    if (+date >= cutoff && matcher.match(date)) return date;
  }
}

function legacySchedule(cron: string) {
  const [second, minute, hour, monthDay, month, weekday] = new TimeMatcher(cron, 'Asia/Tokyo').expressions;
  const time = `${hour}:${minute?.padStart(2, '0')}`;
  if (second === '0' && TIME_PATTERN.test(time) && /^[0-6]$/.test(weekday ?? '')
    && monthDay?.split(',').length === 31 && month?.split(',').length === 12) {
    return { weekday: Number(weekday), time };
  }
  return { weekday: 1, time: '7:00' };
}

export async function loadWeeklySummarySendSettings(kind: WeeklySummaryKind = 'default') {
  const domain = env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN ?? null;
  const row = await prisma.weeklySummarySendSettings.findUnique({ where: { key: kind } });
  if (!row) {
    if (kind === 'procedure-manuals') {
      const settings: WeeklySummarySendSettings = { enabled: false, weekday: 1, time: '7:00', recipients: [] };
      return { settings, domain, cron: weeklySummaryCron(settings), to: [], cc: [], scheduleEffectiveFrom: null };
    }
    const cron = env.WEEKLY_SUMMARY_CRON;
    const to = parseWeeklySummaryRecipients(env.WEEKLY_SUMMARY_RECIPIENTS, domain ?? undefined);
    const localParts = new Set(to.map((address) => address.split('@')[0]!.toLowerCase()));
    const settings: WeeklySummarySendSettings = {
      enabled: env.WEEKLY_SUMMARY_ENABLED === 'true',
      ...legacySchedule(cron),
      recipients: [...localParts].map((localPart) => ({ localPart, kind: 'to' })),
    };
    return { settings, domain, cron, to, cc: [], scheduleEffectiveFrom: null };
  }
  const { enabled, weekday, time, recipients, scheduleEffectiveFrom } = row;
  const settings = { enabled, weekday, time, recipients: recipientsSchema.parse(recipients) };
  const addresses = (kind: 'to' | 'cc') => domain
    ? settings.recipients.filter((recipient) => recipient.kind === kind).map(({ localPart }) => `${localPart}@${domain}`)
    : [];
  return { settings, domain, cron: weeklySummaryCron(settings), to: addresses('to'), cc: addresses('cc'), scheduleEffectiveFrom };
}

export async function saveWeeklySummarySendSettings(settings: WeeklySummarySendSettings, kind: WeeklySummaryKind = 'default') {
  const domain = env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN ?? null;
  if (settings.enabled && !domain) throw new ApiError(400, NO_DOMAIN);
  const { enabled, weekday, time, recipients } = settings;
  const where = { key: kind };
  await prisma.$transaction(async ({ weeklySummarySendSettings }) => {
    // 宛先の upsert で行をロックしてから、有効時刻を変えるか判定する。
    const previous = await weeklySummarySendSettings.upsert({
      where,
      create: { ...where, ...settings, scheduleEffectiveFrom: new Date() },
      update: { recipients },
    });
    const scheduleChanged = previous.weekday !== weekday || previous.time !== time;
    if (scheduleChanged || previous.enabled !== enabled) {
      await weeklySummarySendSettings.update({
        where,
        data: {
          enabled, weekday, time,
          scheduleEffectiveFrom: scheduleChanged || enabled ? new Date() : previous.scheduleEffectiveFrom,
        },
      });
    }
  });
  return { settings, domain };
}

export function weeklySummaryTrialAddress(localPart: string): string {
  const domain = env.ASSEMBLY_PROCEDURE_MAIL_DOMAIN;
  if (!domain) throw new ApiError(400, NO_DOMAIN);
  return `${localPart}@${domain}`;
}
