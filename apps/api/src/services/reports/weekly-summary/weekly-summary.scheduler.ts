import { env } from '../../../config/env.js';
import { CronBatchJob } from '../../../lib/cron-batch-job.js';
import { logger } from '../../../lib/logger.js';
import {
  isWeeklySummaryEnabled, recoverWeeklySummaryDeliveries, runWeeklySummary,
} from './weekly-summary-delivery.js';

const weekly = new CronBatchJob({
  enabled: isWeeklySummaryEnabled,
  cron: () => env.WEEKLY_SUMMARY_CRON,
  run: runWeeklySummary,
  onDone: () => {},
  onError: (_error, signal) => {
    if (!signal.aborted) logger.error('[WeeklySummary] 定期送信を完了できませんでした');
  },
});
const recovery = new CronBatchJob({
  enabled: isWeeklySummaryEnabled,
  cron: () => '* * * * *',
  run: recoverWeeklySummaryDeliveries,
  onDone: () => {},
  onError: (_error, signal) => {
    if (!signal.aborted) logger.error('[WeeklySummary] 送信記録の回復処理を完了できませんでした');
  },
});

export const weeklySummaryScheduler = {
  start() {
    weekly.start();
    recovery.start();
  },
  async stop() {
    await Promise.all([weekly.stop(), recovery.stop()]);
  },
};
