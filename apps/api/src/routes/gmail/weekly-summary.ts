import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { DAY_MS, toJstDate } from '../../lib/jst-date.js';
import {
  listWeeklySummaryDeliveries, logWeeklySummaryError, requestWeeklySummaryRetry,
} from '../../services/reports/weekly-summary/weekly-summary-delivery.js';
import { sendWeeklySummaryTrial } from '../../services/reports/weekly-summary/weekly-summary-mail.js';
import {
  loadWeeklySummarySendSettings, saveWeeklySummarySendSettings, weeklySummaryLocalPartSchema,
  weeklySummarySendSettingsSchema, weeklySummaryTrialAddress,
} from '../../services/reports/weekly-summary/weekly-summary-send-settings.js';
import { weeklySummaryScheduler } from '../../services/reports/weekly-summary/weekly-summary.scheduler.js';

const route = '/admin/weekly-summary';
const trialSchema = z.object({ localPart: weeklySummaryLocalPartSchema });
const retryParamsSchema = z.object({ periodEnd: z.iso.date() });

export function registerWeeklySummaryRoutes(app: FastifyInstance): void {
  const admin = { preHandler: [authorizeRoles('ADMIN')] };
  app.get(`${route}/settings`, admin, async () => {
    const { settings, domain } = await loadWeeklySummarySendSettings();
    return { settings, domain };
  });

  app.put(`${route}/settings`, admin, async (request) => {
    const parsed = weeklySummarySendSettingsSchema.safeParse(request.body);
    if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? '送信設定が不正です');
    const saved = await saveWeeklySummarySendSettings(parsed.data);
    await weeklySummaryScheduler.refresh().catch((error: unknown) => {
      logWeeklySummaryError('[WeeklySummary] 保存後に送信の予約を更新できませんでした', error);
    });
    return saved;
  });

  app.post(`${route}/test-send`, admin, async (request) => {
    const { localPart } = trialSchema.parse(request.body);
    const recipient = weeklySummaryTrialAddress(localPart);
    const today = toJstDate(new Date());
    const monday = new Date(+today - ((today.getUTCDay() + 6) % 7) * DAY_MS);
    await sendWeeklySummaryTrial(monday.toISOString().slice(0, 10), recipient);
    return { recipient, sentAt: new Date().toISOString() };
  });

  app.get(`${route}/deliveries`, admin, () => listWeeklySummaryDeliveries());

  app.post(`${route}/deliveries/:periodEnd/retry`, admin, async (request, reply) => {
    const { periodEnd } = retryParamsSchema.parse(request.params);
    await requestWeeklySummaryRetry(new Date(`${periodEnd}T00:00:00Z`));
    return reply.status(202).send();
  });
}
