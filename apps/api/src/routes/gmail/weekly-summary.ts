import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { authorizeRoles } from '../../lib/auth.js';
import { ApiError } from '../../lib/errors.js';
import { jstMondayOf, toJstDate } from '../../lib/jst-date.js';
import {
  listWeeklySummaryDeliveries, logWeeklySummaryError, requestWeeklySummaryRetry,
} from '../../services/reports/weekly-summary/weekly-summary-delivery.js';
import { sendWeeklySummaryTrial, weeklySummaryDate } from '../../services/reports/weekly-summary/weekly-summary-mail.js';
import {
  loadWeeklySummarySendSettings, saveWeeklySummarySendSettings, weeklySummaryLocalPartSchema,
  weeklySummarySendSettingsSchema, weeklySummaryTrialAddress,
} from '../../services/reports/weekly-summary/weekly-summary-send-settings.js';
import { WEEKLY_SUMMARY_KINDS } from '../../services/reports/weekly-summary/weekly-summary.config.js';
import { weeklySummaryScheduler } from '../../services/reports/weekly-summary/weekly-summary.scheduler.js';

const trialSchema = z.object({ localPart: weeklySummaryLocalPartSchema });
const retryParamsSchema = z.object({ periodEnd: z.iso.date() });

export function registerWeeklySummaryRoutes(app: FastifyInstance): void {
  const admin = { preHandler: [authorizeRoles('ADMIN')] };
  for (const kind of WEEKLY_SUMMARY_KINDS) {
    const route = '/admin/weekly-summary' + (kind === 'default' ? '' : `/${kind}`);
    app.get(`${route}/settings`, admin, async () => {
      const { settings, domain } = await loadWeeklySummarySendSettings(kind);
      return { settings, domain };
    });

    app.put(`${route}/settings`, admin, async (request) => {
      const parsed = weeklySummarySendSettingsSchema.safeParse(request.body);
      if (!parsed.success) throw new ApiError(400, parsed.error.issues[0]?.message ?? '送信設定が不正です');
      const saved = await saveWeeklySummarySendSettings(parsed.data, kind);
      await weeklySummaryScheduler.refresh(kind).catch((error: unknown) => {
        logWeeklySummaryError('[WeeklySummary] 保存後に送信の予約を更新できませんでした', error);
      });
      return saved;
    });

    app.post(`${route}/test-send`, admin, async (request) => {
      const { localPart } = trialSchema.parse(request.body);
      const recipient = weeklySummaryTrialAddress(localPart);
      const now = new Date();
      const sendDate = kind === 'default' ? jstMondayOf(now) : toJstDate(now);
      await sendWeeklySummaryTrial(weeklySummaryDate(sendDate), recipient, kind);
      return { recipient, sentAt: new Date().toISOString() };
    });

    app.get(`${route}/deliveries`, admin, () => listWeeklySummaryDeliveries(kind));

    app.post(`${route}/deliveries/:periodEnd/retry`, admin, async (request, reply) => {
      const { periodEnd } = retryParamsSchema.parse(request.params);
      await requestWeeklySummaryRetry(new Date(`${periodEnd}T00:00:00Z`), kind);
      return reply.status(202).send();
    });
  }
}
