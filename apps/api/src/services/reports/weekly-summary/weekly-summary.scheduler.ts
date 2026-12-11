import { CronBatchJob } from '../../../lib/cron-batch-job.js';
import {
  logWeeklySummaryError, recoverWeeklySummaryDeliveries, runWeeklySummary,
} from './weekly-summary-delivery.js';
import { loadWeeklySummarySendSettings } from './weekly-summary-send-settings.js';
import { WEEKLY_SUMMARY_KINDS, type WeeklySummaryKind } from './weekly-summary.config.js';

// 要領書は1冊ずつ PDF を作る(1冊75秒まで)。冊数が多い週も打ち切られないよう長く待つ。
const PROCEDURE_MANUALS_TIMEOUT_MS = 45 * 60_000;

function createWeeklySummaryScheduler(kind: WeeklySummaryKind) {
  let started = false;
  let scheduledCron: string | undefined;
  let refreshQueue = Promise.resolve();

  const weekly = new CronBatchJob({
    enabled: () => scheduledCron !== undefined,
    cron: () => scheduledCron!,
    run: async (signal) => {
      const now = new Date();
      const cron = scheduledCron;
      const config = await loadWeeklySummarySendSettings(kind);
      if (cron === config.cron) await runWeeklySummary(signal, now, config, kind);
    },
    onDone: () => {},
    timeoutMs: kind === 'default' ? 10 * 60_000 : PROCEDURE_MANUALS_TIMEOUT_MS,
    onError: (error) => logWeeklySummaryError('[WeeklySummary] 定期送信を完了できませんでした', error),
  });
  const recovery = new CronBatchJob({
    enabled: () => started,
    cron: () => '* * * * *',
    run: async (signal) => {
      // 保存を受けた API がスケジューラのリーダーでない場合も DB の設定を取り込む。
      const config = await refresh();
      if (config) await recoverWeeklySummaryDeliveries(signal, new Date(), config, kind);
    },
    onDone: () => {},
    timeoutMs: kind === 'default' ? 12 * 60_000 : PROCEDURE_MANUALS_TIMEOUT_MS,
    onError: (error) => logWeeklySummaryError('[WeeklySummary] 送信記録の回復処理を完了できませんでした', error),
  });

  function refresh() {
    const result = refreshQueue.then(async () => {
      if (!started) return;
      const config = await loadWeeklySummarySendSettings(kind);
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

  return {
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
}

const schedulers = new Map(WEEKLY_SUMMARY_KINDS.map((kind) => [kind, createWeeklySummaryScheduler(kind)]));

export const weeklySummaryScheduler = {
  async start() {
    await Promise.all([...schedulers.values()].map((scheduler) => scheduler.start()));
  },
  refresh(kind: WeeklySummaryKind) {
    return schedulers.get(kind)!.refresh();
  },
  async stop() {
    await Promise.all([...schedulers.values()].map((scheduler) => scheduler.stop()));
  },
};
