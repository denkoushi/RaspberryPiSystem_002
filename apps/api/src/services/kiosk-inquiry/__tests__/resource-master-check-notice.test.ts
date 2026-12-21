import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: vi.fn() }));

import { evaluateResourceMasterCheckNotice, latestMonthlyCheckAt, monthlyCheckRepeatMs } from '../resource-master-check-notice.js';
import { deliverSystemNotice } from '../system-notice.service.js';

beforeEach(() => { vi.clearAllMocks(); });

describe('resource master monthly check notice', () => {
  it.each([
    ['2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
    ['2026-12-31T23:59:59.999Z', '2026-12-01T00:00:00.000Z'],
    ['2026-12-21T06:00:00.000Z', '2026-12-01T00:00:00.000Z'],
    ['2026-12-31T15:30:00.000Z', '2026-12-01T00:00:00.000Z'],
    ['2027-03-01T00:00:00.000Z', '2027-03-01T00:00:00.000Z'],
  ])('latest check time before %s is %s', (now, expected) => {
    expect(latestMonthlyCheckAt(new Date(now)).toISOString()).toBe(expected);
  });

  // deliverSystemNotice は「now - 前回 < repeatMs」のとき書き足さない。
  const skips = (now: string, last: string) => Date.parse(now) - Date.parse(last) < monthlyCheckRepeatMs(new Date(now));
  it.each([
    ['2026-12-21T06:00:00.000Z', '2026-12-01T00:00:00.000Z', true],
    ['2026-12-01T00:05:00.000Z', '2026-12-01T00:00:00.000Z', true],
    ['2026-12-21T06:00:00.000Z', '2026-12-10T03:00:00.000Z', true],
    ['2026-12-21T06:00:00.000Z', '2026-11-30T23:59:59.999Z', false],
    ['2027-01-01T00:00:00.000Z', '2026-12-21T06:00:00.000Z', false],
    ['2027-01-01T00:05:00.000Z', '2027-01-01T00:00:00.000Z', true],
  ])('at %s with the last post at %s, skip=%s', (now, last, expected) => {
    expect(skips(now, last)).toBe(expected);
  });

  it('posts to one fixed thread', async () => {
    const now = new Date('2026-12-21T06:00:00.000Z');
    await evaluateResourceMasterCheckNotice(now);
    expect(deliverSystemNotice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      key: 'resource-master:monthly-check',
      state: 'open',
      repeatMs: monthlyCheckRepeatMs(now),
    }), now);
  });
});
