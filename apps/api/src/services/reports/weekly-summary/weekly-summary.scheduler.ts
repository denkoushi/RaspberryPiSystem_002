import { CronBatchJob } from '../../../lib/cron-batch-job.js';
import {
  logWeeklySummaryError, recoverWeeklySummaryDeliveries, runWeeklySummary,
} from './weekly-summary-delivery.js';
import { loadWeeklySummarySendSettings } from './weekly-summary-send-settings.js';

let started = false;
let scheduledCron: string | undefined;
let refreshQueue = Promise.resolve();

const weekly = new CronBatchJob({
  enabled: () => scheduledCron !== undefined,
  cron: () => scheduledCron!,
  run: async (signal) => {
    const now = new Date();
    const cron = scheduledCron;
    const config = await loadWeeklySummarySendSettings();
    if (cron === config.cron) await runWeeklySummary(signal, now, config);
  },
  onDone: () => {},
  timeoutMs: 10 * 60_000,
  onError: (error) => logWeeklySummaryError('[WeeklySummary] 定期送信を完了できませんでした', error),
});
const recovery = new CronBatchJob({
  enabled: () => started,
  cron: () => '* * * * *',
  run: async (signal) => {
    // 保存を受けた API がスケジューラのリーダーでない場合も DB の設定を取り込む。
    const config = await refresh();
    if (config) await recoverWeeklySummaryDeliveries(signal, new Date(), config);
  },
  onDone: () => {},
  timeoutMs: 12 * 60_000,
  onError: (error) => logWeeklySummaryError('[WeeklySummary] 送信記録の回復処理を完了できませんでした', error),
});

function refresh() {
  const result = refreshQueue.then(async () => {
    if (!started) return;
    const config = await loadWeeklySummarySendSettings();
    if (!started) return;
    const cron = config.settings.enabled ? config.cron : undefined;
    if (cron !== scheduledCron) {
      scheduledCron = cron;
      weekly.reschedule();
    }
    return config;
  });
  refreshQueue = result.then(() => {}, () => {});
  return result;
}

async function stop() {
  started = false;
  scheduledCron = undefined;
  await Promise.all([weekly.stop(), recovery.stop(), refreshQueue]);
}

export const weeklySummaryScheduler = {
  async start() {
    if (started) return;
    started = true;
    // 設定を読めなくても他の定期処理は止めない。回復処理が毎分読み直す。
    await refresh().catch((error: unknown) => {
      logWeeklySummaryError('[WeeklySummary] 起動時に送信設定を読めませんでした', error);
    });
    recovery.start();
  },
  refresh,
  stop,
};
