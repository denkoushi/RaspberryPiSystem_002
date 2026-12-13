export type HttpStatusClass = '2xx' | '3xx' | '4xx' | '5xx';

export type HttpMetricsSnapshot = {
  total: Record<HttpStatusClass, number>;
  slow: number;
};

const newTotals = (): Record<HttpStatusClass, number> => ({ '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 });

/** プロセス起動からの累積値(再起動で 0 に戻る。Prometheus の counter として rate() で扱う) */
let totals = newTotals();
let slowCount = 0;

function resolveStatusClass(statusCode: number): HttpStatusClass | null {
  if (statusCode >= 200 && statusCode < 300) return '2xx';
  if (statusCode >= 300 && statusCode < 400) return '3xx';
  if (statusCode >= 400 && statusCode < 500) return '4xx';
  if (statusCode >= 500 && statusCode < 600) return '5xx';
  return null;
}

export function recordHttpResponse(statusCode: number, durationMs: number, slowThresholdMs: number): void {
  const statusClass = resolveStatusClass(statusCode);
  if (statusClass) totals[statusClass] += 1;
  if (durationMs >= slowThresholdMs) slowCount += 1;
}

export function snapshotHttpMetrics(): HttpMetricsSnapshot {
  return { total: { ...totals }, slow: slowCount };
}

export function resetHttpMetricsForTest(): void {
  totals = newTotals();
  slowCount = 0;
}
