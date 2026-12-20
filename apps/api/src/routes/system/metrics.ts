import type { FastifyInstance } from 'fastify';
import { env } from '../../config/env.js';
import { isMonitoredClient, loadHeartbeatAlertConfig } from '../../services/clients/client-heartbeat-alert-policy.js';
import { snapshotEventLoopObservability } from '../../services/system/event-loop-observability.js';
import { snapshotHttpMetrics } from '../../services/system/http-metrics-counter.js';
import {
  ACTIVE_CLIENT_WINDOW_MS,
  resolveMetricsDbAggregates,
  type MetricsClientStatusSnapshot
} from '../../services/system/metrics-db-aggregates-cache.js';

/** Prometheus ラベル値のエスケープ（バックスラッシュ・二重引用符・改行） */
export function escapePrometheusLabelValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
}

const STALE_HEARTBEAT_MS = 5 * 60 * 1000;

/**
 * 端末識別情報(client_id / hostname)を含めない集約値のみを出す(未認証エンドポイントのため)。
 * 集計するのは定期連絡の監視と同じ対象(CLIENT_HEARTBEAT_CLIENT_ID_PATTERN)だけで、開発用 Mac などは数えない。
 */
export function renderClientStatusMetrics(
  statuses: MetricsClientStatusSnapshot[],
  nowMs: number,
  isMonitored: (clientId: string) => boolean = (clientId) => isMonitoredClient(clientId, loadHeartbeatAlertConfig())
): string[] {
  const lines: string[] = [];
  const gauge = (name: string, help: string, value: number) => {
    lines.push(`# HELP ${name} ${help}`);
    lines.push(`# TYPE ${name} gauge`);
    lines.push(`${name} ${value}`);
  };
  const active = statuses.filter(
    (s) => isMonitored(s.clientId) && nowMs - s.lastSeen.getTime() <= ACTIVE_CLIENT_WINDOW_MS
  );
  const stale = active.filter((s) => nowMs - s.lastSeen.getTime() > STALE_HEARTBEAT_MS);
  const max = (values: number[]) => (values.length === 0 ? 0 : Math.max(...values));
  gauge('client_status_active_devices_total', 'Devices that reported within the last 24 hours', active.length);
  gauge('client_status_stale_devices_total',
    'Devices seen within 24 hours whose last report is older than 5 minutes', stale.length);
  gauge('client_status_max_cpu_usage_percent', 'Max client CPU usage percent among active devices',
    max(active.map((s) => s.cpuUsage)));
  gauge('client_status_max_memory_usage_percent', 'Max client memory usage percent among active devices',
    max(active.map((s) => s.memoryUsage)));
  gauge('client_status_max_disk_usage_percent', 'Max client disk usage percent among active devices',
    max(active.map((s) => s.diskUsage)));
  const temps = active.flatMap((s) => (s.temperature === null ? [] : [s.temperature]));
  if (temps.length > 0) {
    gauge('client_status_max_temperature_celsius', 'Max client temperature in Celsius among active devices',
      Math.max(...temps));
  }
  return lines;
}

/**
 * システムメトリクスエンドポイント
 * GET /api/system/metrics
 * Prometheus形式のメトリクスを返す
 */
export function registerMetricsRoute(app: FastifyInstance): void {
  app.get('/system/metrics', async (request, reply) => {
    const metrics: string[] = [];

    try {
      // DB 集計は比較的重いため、既定で短い TTL のメモリキャッシュを使用（Pi の高頻度観測向け）
      const aggregates = await resolveMetricsDbAggregates(env.SYSTEM_METRICS_DB_AGGREGATES_TTL_MS);
      metrics.push(`# HELP db_connections_total Current database connections`);
      metrics.push(`# TYPE db_connections_total gauge`);
      metrics.push(`db_connections_total ${aggregates.dbConnections}`);

      metrics.push(`# HELP loans_active_total Current active loans`);
      metrics.push(`# TYPE loans_active_total gauge`);
      metrics.push(`loans_active_total ${aggregates.activeLoans}`);

      metrics.push(`# HELP employees_active_total Active employees`);
      metrics.push(`# TYPE employees_active_total gauge`);
      metrics.push(`employees_active_total ${aggregates.employeeCount}`);

      metrics.push(`# HELP items_active_total Active items`);
      metrics.push(`# TYPE items_active_total gauge`);
      metrics.push(`items_active_total ${aggregates.itemCount}`);

      const httpMetrics = snapshotHttpMetrics();
      metrics.push(`# HELP http_requests_total HTTP responses by status class since process start`);
      metrics.push(`# TYPE http_requests_total counter`);
      for (const statusClass of ['2xx', '3xx', '4xx', '5xx'] as const) {
        metrics.push(`http_requests_total{status_class="${statusClass}"} ${httpMetrics.total[statusClass]}`);
      }
      metrics.push(`# HELP http_requests_slow_total Slow HTTP responses since process start`);
      metrics.push(`# TYPE http_requests_slow_total counter`);
      metrics.push(`http_requests_slow_total ${httpMetrics.slow}`);

      metrics.push(...renderClientStatusMetrics(aggregates.clientStatuses, Date.now()));

      // メモリ使用量
      const memUsage = process.memoryUsage();
      metrics.push(`# HELP process_memory_bytes Process memory usage in bytes`);
      metrics.push(`# TYPE process_memory_bytes gauge`);
      metrics.push(`process_memory_bytes{type="rss"} ${memUsage.rss}`);
      metrics.push(`process_memory_bytes{type="heapTotal"} ${memUsage.heapTotal}`);
      metrics.push(`process_memory_bytes{type="heapUsed"} ${memUsage.heapUsed}`);
      metrics.push(`process_memory_bytes{type="external"} ${memUsage.external}`);

      // イベントループ観測（TTFB遅延の切り分け用）
      const eventLoop = snapshotEventLoopObservability();
      metrics.push(`# HELP nodejs_event_loop_delay_milliseconds Event loop delay histogram summary in milliseconds`);
      metrics.push(`# TYPE nodejs_event_loop_delay_milliseconds gauge`);
      metrics.push(`nodejs_event_loop_delay_milliseconds{quantile="p50"} ${eventLoop.eventLoopDelayMs.p50}`);
      metrics.push(`nodejs_event_loop_delay_milliseconds{quantile="p90"} ${eventLoop.eventLoopDelayMs.p90}`);
      metrics.push(`nodejs_event_loop_delay_milliseconds{quantile="p99"} ${eventLoop.eventLoopDelayMs.p99}`);
      metrics.push(`nodejs_event_loop_delay_milliseconds{quantile="mean"} ${eventLoop.eventLoopDelayMs.mean}`);
      metrics.push(`nodejs_event_loop_delay_milliseconds{quantile="max"} ${eventLoop.eventLoopDelayMs.max}`);
      metrics.push(`# HELP nodejs_event_loop_utilization_ratio Event loop utilization ratio (0-1)`);
      metrics.push(`# TYPE nodejs_event_loop_utilization_ratio gauge`);
      metrics.push(`nodejs_event_loop_utilization_ratio ${eventLoop.elu.utilization}`);
      metrics.push(`# HELP nodejs_event_loop_active_milliseconds Active event loop time in milliseconds`);
      metrics.push(`# TYPE nodejs_event_loop_active_milliseconds gauge`);
      metrics.push(`nodejs_event_loop_active_milliseconds ${eventLoop.elu.activeMs}`);
      metrics.push(`# HELP nodejs_event_loop_idle_milliseconds Idle event loop time in milliseconds`);
      metrics.push(`# TYPE nodejs_event_loop_idle_milliseconds gauge`);
      metrics.push(`nodejs_event_loop_idle_milliseconds ${eventLoop.elu.idleMs}`);

      // サイネージ worker 観測（自動復帰ロジックは持たず、運用判断材料のみ）
      const signageTelemetry = app.signageRenderScheduler.getTelemetrySnapshot();
      metrics.push(`# HELP signage_render_scheduler_running Signage render scheduler running state`);
      metrics.push(`# TYPE signage_render_scheduler_running gauge`);
      metrics.push(`signage_render_scheduler_running ${signageTelemetry.isRunning ? 1 : 0}`);
      metrics.push(`# HELP signage_render_in_progress Signage render in-progress state`);
      metrics.push(`# TYPE signage_render_in_progress gauge`);
      metrics.push(`signage_render_in_progress ${signageTelemetry.isRendering ? 1 : 0}`);
      metrics.push(`# HELP signage_render_skip_total Number of skipped render attempts due to overlap`);
      metrics.push(`# TYPE signage_render_skip_total counter`);
      metrics.push(`signage_render_skip_total ${signageTelemetry.skipCount}`);
      metrics.push(`# HELP signage_render_worker_pid Worker PID (0 when not running as worker process)`);
      metrics.push(`# TYPE signage_render_worker_pid gauge`);
      metrics.push(`signage_render_worker_pid ${signageTelemetry.workerPid ?? 0}`);
      metrics.push(`# HELP signage_render_runner_info Signage render runner mode`);
      metrics.push(`# TYPE signage_render_runner_info gauge`);
      metrics.push(`signage_render_runner_info{runner="${signageTelemetry.runner}"} 1`);
      if (signageTelemetry.lastRenderDurationMs !== null) {
        metrics.push(`# HELP signage_render_last_duration_milliseconds Last render duration`);
        metrics.push(`# TYPE signage_render_last_duration_milliseconds gauge`);
        metrics.push(`signage_render_last_duration_milliseconds ${signageTelemetry.lastRenderDurationMs}`);
      }

      // プロセス起動時間
      metrics.push(`# HELP process_uptime_seconds Process uptime in seconds`);
      metrics.push(`# TYPE process_uptime_seconds gauge`);
      metrics.push(`process_uptime_seconds ${process.uptime()}`);

      // Node.jsバージョン
      metrics.push(`# HELP nodejs_version_info Node.js version`);
      metrics.push(`# TYPE nodejs_version_info gauge`);
      metrics.push(`nodejs_version_info{version="${process.version}"} 1`);

      return reply.type('text/plain').send(metrics.join('\n') + '\n');
    } catch (error) {
      request.log.error({ err: error }, 'Failed to collect metrics');
      return reply.status(500).send({ error: 'Failed to collect metrics' });
    }
  });
}

