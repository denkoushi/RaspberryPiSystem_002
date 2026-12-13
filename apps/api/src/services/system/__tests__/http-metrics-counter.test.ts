import { beforeEach, describe, expect, it } from 'vitest';
import { recordHttpResponse, resetHttpMetricsForTest, snapshotHttpMetrics } from '../http-metrics-counter.js';

describe('http-metrics-counter', () => {
  beforeEach(() => resetHttpMetricsForTest());

  it('counts responses by status class', () => {
    for (const code of [200, 204, 301, 404, 429, 500, 503, 503]) recordHttpResponse(code, 10, 1000);
    expect(snapshotHttpMetrics().total).toEqual({ '2xx': 2, '3xx': 1, '4xx': 2, '5xx': 3 });
  });

  it('ignores out-of-range status codes', () => {
    recordHttpResponse(101, 10, 1000);
    expect(snapshotHttpMetrics().total).toEqual({ '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 });
  });

  it('counts slow responses at or above the threshold', () => {
    recordHttpResponse(200, 999, 1000);
    recordHttpResponse(200, 1000, 1000);
    recordHttpResponse(500, 2500, 1000);
    expect(snapshotHttpMetrics().slow).toBe(2);
  });

  it('returns a copy of the totals', () => {
    const snapshot = snapshotHttpMetrics();
    snapshot.total['2xx'] = 99;
    expect(snapshotHttpMetrics().total['2xx']).toBe(0);
  });
});
