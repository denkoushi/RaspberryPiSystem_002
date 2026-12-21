import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: vi.fn() }));

import { evaluateResourceMasterCheckNotice, latestMonthlyCheckAt } from '../resource-master-check-notice.js';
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

  it('re-posts only when the last post is older than this month\'s check time', async () => {
    const now = new Date('2026-12-21T06:00:00.000Z');
    await evaluateResourceMasterCheckNotice(now);
    expect(deliverSystemNotice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      key: 'resource-master:monthly-check',
      state: 'open',
      repeatMs: now.getTime() - Date.parse('2026-12-01T00:00:00.000Z'),
    }), now);
  });
});
