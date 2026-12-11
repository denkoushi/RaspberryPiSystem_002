import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), deliver: vi.fn() }));
vi.mock('../../../lib/prisma.js', () => ({ prisma: { clientStatus: { findMany: mocks.findMany } } }));
vi.mock('../system-notice-sources.js', () => ({ terminalNoticeLabel: async (id: string) => `label-${id}` }));
vi.mock('../system-notice.service.js', () => ({ deliverSystemNotice: mocks.deliver, TERMINAL_STALE_MS: 15 * 60 * 1000 }));

import { evaluateClientClockSkewNotices, PI5_CLOCK_SKEW_KEY } from '../client-clock-skew-notice.js';

const now = new Date('2026-12-11T03:00:00Z');
const uptimeSeconds = 3600;
// skewMs 分だけ端末が進んでいる行を作る。
const row = (clientId: string, skewMs: number, ageMs = 0) => {
  const lastSeen = new Date(now.getTime() - ageMs);
  return { clientId, uptimeSeconds, lastSeen, lastBoot: new Date(lastSeen.getTime() + skewMs - uptimeSeconds * 1000) };
};
const min = 60_000;
const delivered = (key: string) => mocks.deliver.mock.calls.map(([n]) => n).filter((n) => n.key === key);

beforeEach(() => { vi.clearAllMocks(); });

describe('client clock skew notices', () => {
  it('does not open a notice within 2 minutes', async () => {
    mocks.findMany.mockResolvedValue([row('raspi4-a', 2 * min), row('raspi4-b', -2 * min), row('raspi4-c', 0)]);
    await evaluateClientClockSkewNotices(now);
    expect(mocks.deliver.mock.calls.every(([n]) => n.state === 'recovered')).toBe(true);
  });

  it('opens a notice for one terminal 3 minutes ahead', async () => {
    mocks.findMany.mockResolvedValue([row('raspi4-a', 3 * min), row('raspi4-b', 0)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered('status:raspi4-a:clock-skew')).toEqual([expect.objectContaining({ state: 'open', body: expect.stringContaining('3分進んで') })]);
    expect(delivered('status:raspi4-b:clock-skew')[0].state).toBe('recovered');
    expect(delivered(PI5_CLOCK_SKEW_KEY)[0].state).toBe('recovered');
  });

  it('closes the notice once the clock is back within 2 minutes', async () => {
    mocks.findMany.mockResolvedValue([row('raspi4-a', 30_000), row('raspi4-b', 3 * min)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered('status:raspi4-a:clock-skew')[0].state).toBe('recovered');
    expect(delivered('status:raspi4-b:clock-skew')[0].state).toBe('open');
  });

  it('asks only for fresh reports and leaves stale terminals untouched', async () => {
    mocks.findMany.mockResolvedValue([row('raspi4-a', 0)]);
    await evaluateClientClockSkewNotices(now);
    expect(mocks.findMany.mock.calls[0][0].where.lastSeen.gt).toEqual(new Date(now.getTime() - 15 * min));
    expect(delivered('status:raspi4-stale:clock-skew')).toEqual([]);
  });

  it('ignores zero2w and mac terminals', async () => {
    mocks.findMany.mockResolvedValue([row('zero2w-1', 10 * min), row('mac-kiosk-1', 10 * min), row('raspi4-a', 0)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered('status:zero2w-1:clock-skew')).toEqual([]);
    expect(delivered('status:mac-kiosk-1:clock-skew')).toEqual([]);
  });

  it('reports a single Pi5 notice when every terminal is off in the same direction', async () => {
    mocks.findMany.mockResolvedValue([row('raspberrypi5-server', 0), row('raspi4-a', 5 * min), row('raspi4-b', 5 * min + 10_000), row('raspi4-c', 5 * min + 20_000)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered(PI5_CLOCK_SKEW_KEY)).toEqual([expect.objectContaining({ state: 'open', body: expect.stringContaining('Pi5 の時計が約5分') })]);
    expect(delivered(PI5_CLOCK_SKEW_KEY)[0].body).toContain('遅れて');
    expect(mocks.deliver.mock.calls.filter(([n]) => n.state === 'open')).toHaveLength(1);
  });

  it('does not blame Pi5 when directions differ', async () => {
    mocks.findMany.mockResolvedValue([row('raspi4-a', 5 * min), row('raspi4-b', -5 * min)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered(PI5_CLOCK_SKEW_KEY)[0].state).toBe('recovered');
    expect(mocks.deliver.mock.calls.filter(([n]) => n.state === 'open')).toHaveLength(2);
  });

  it('ignores terminals outside the monitored pattern', async () => {
    mocks.findMany.mockResolvedValue([row('staging-pi4-kiosk01', 10 * min), row('raspi4-a', 0)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered('status:staging-pi4-kiosk01:clock-skew')).toEqual([]);
  });

  it('notifies each terminal when they lag by different amounts', async () => {
    mocks.findMany.mockResolvedValue([row('raspi4-a', -3 * min), row('raspi4-b', -20 * min)]);
    await evaluateClientClockSkewNotices(now);
    expect(delivered(PI5_CLOCK_SKEW_KEY)[0].state).toBe('recovered');
    expect(mocks.deliver.mock.calls.filter(([n]) => n.state === 'open')).toHaveLength(2);
  });
});
