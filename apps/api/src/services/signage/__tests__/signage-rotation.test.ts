import { afterEach, describe, expect, it, vi } from 'vitest';

import { prisma } from '../../../lib/prisma.js';

import { SignageService } from '../signage.service.js';

// 2026-09-30 は水曜（dayOfWeek=3）。05:32:10Z = JST 14:32:10
const NOW = new Date('2026-09-30T05:32:10.000Z');

const schedule = (partial: Record<string, unknown>) => ({
  id: 's',
  name: '予定',
  contentType: 'TOOLS',
  pdfId: null,
  layoutConfig: null,
  targetClientDeviceIds: [],
  targetClientKeys: [],
  dayOfWeek: [1, 2, 3, 4, 5],
  startTime: '00:00',
  endTime: '23:59',
  priority: 0,
  enabled: true,
  createdAt: new Date('2026-09-01'),
  ...partial,
});

function serviceWith(schedules: Array<Record<string, unknown>>) {
  const db = { signageSchedule: { findMany: vi.fn(async ({ where }) => where.targetClientKeys ? [] : schedules) } };
  return new SignageService(db as never);
}

function withContentSelection(schedules: Array<Record<string, unknown>>) {
  vi.useFakeTimers();
  vi.spyOn(prisma.signageEmergency, 'findFirst').mockResolvedValue(null);
  const service = serviceWith(schedules);
  vi.spyOn(service as unknown as {
    buildScheduleResponse(row: { id: string }): Promise<unknown>;
  }, 'buildScheduleResponse').mockImplementation(async ({ id }) => ({ scheduleId: id }));
  return service;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SignageService.getRotationForClient', () => {
  it('rotates through the schedules that match now, highest priority first, and reports the time to the next switch', async () => {
    const service = serviceWith([
      schedule({ id: 'low', priority: 0 }),
      schedule({ id: 'high', priority: 5 }),
      schedule({ id: 'morning-only', startTime: '07:30', endTime: '09:00' }),
      schedule({ id: 'other-device', targetClientDeviceIds: ['key-b'] }),
    ]);

    const rotation = await service.getRotationForClient('key-a', NOW);

    expect(rotation.scheduleIds).toEqual(['high', 'low']);
    expect(rotation.isFallback).toBe(false);
    // 30 秒ごとの切り替え：周期 60 秒のうち何秒目かで、表示中と残り秒数が決まる
    const second = Math.floor(NOW.getTime() / 1000) % 60;
    expect(rotation.currentIndex).toBe(Math.floor(second / 30));
    expect(rotation.secondsUntilSwitch).toBe(30 - (second % 30));
  });

  it('excludes out-of-period schedules from both rotation and fallback', async () => {
    const future = schedule({ id: 'future', startsOn: new Date('2026-10-01') });
    const expired = schedule({ id: 'expired', endsOn: new Date('2026-09-29') });
    const offHours = schedule({ id: 'off-hours', displaySeconds: 15, endTime: '08:00' });
    const today = schedule({ id: 'today', startsOn: new Date('2026-09-30'), endsOn: new Date('2026-09-30') });

    const rotation = await serviceWith([future, expired, offHours, today]).getRotationForClient('key-a', NOW);
    expect(rotation).toEqual({ scheduleIds: ['today'], currentIndex: 0, secondsUntilSwitch: null, isFallback: false });
    const fallback = await serviceWith([future, expired, offHours]).getRotationForClient('key-a', NOW);
    expect(fallback).toEqual({ scheduleIds: [], currentIndex: 0, secondsUntilSwitch: null, isFallback: true });
  });

  it('applies the same weighted position and countdown to the device overview', async () => {
    const rotation = await serviceWith([
      schedule({ id: 'short', displaySeconds: 15, priority: 1 }),
      schedule({ id: 'long', displaySeconds: 60 }),
    ]).getRotationForClient('key-a', new Date('2026-09-30T05:32:00.000Z'));
    // 05:32:00Z is 45 seconds into the 75-second cycle.
    expect(rotation).toEqual({ scheduleIds: ['short', 'long'], currentIndex: 1, secondsUntilSwitch: 30, isFallback: false });
  });

  it('has no countdown with a single match and falls back to the first schedule when nothing matches', async () => {
    const single = await serviceWith([schedule({ id: 'only' })]).getRotationForClient('key-a', NOW);
    expect(single).toEqual({ scheduleIds: ['only'], currentIndex: 0, secondsUntilSwitch: null, isFallback: false });

    const fallback = await serviceWith([schedule({ id: 'weekend', dayOfWeek: [0, 6] })]).getRotationForClient('key-a', NOW);
    expect(fallback).toEqual({ scheduleIds: ['weekend'], currentIndex: 0, secondsUntilSwitch: null, isFallback: true });

    const empty = await serviceWith([]).getRotationForClient('key-a', NOW);
    expect(empty.scheduleIds).toEqual([]);
  });
});

describe('signage switch priority in content and rotation', () => {
  const device = 'key-a';
  const legacy = schedule({ id: 'legacy', priority: 100 });
  const overrides = { displaySeconds: 30, targetClientDeviceIds: [device] };

  it.each([
    ['time', { startTime: '14:30', endTime: '15:00' }, '2026-09-30T05:29:59Z', '2026-09-30T06:00:00Z'],
    ['period', { startsOn: new Date('2026-09-30'), endsOn: new Date('2026-09-30') }, '2026-09-29T14:59:59Z', '2026-09-30T15:00:00Z'],
  ] as const)('restores the earlier schedule outside the %s window', async (_name, window, before, after) => {
    const service = withContentSelection([
      legacy, schedule({ ...overrides, ...window, id: 'switch' }),
    ]);
    for (const [instant, id] of [[new Date(before), 'legacy'], [NOW, 'switch'], [new Date(after), 'legacy']] as const) {
      vi.setSystemTime(instant);
      expect(await service.getContent({ clientDeviceId: device })).toEqual({ scheduleId: id });
      expect((await service.getRotationForClient(device, instant)).scheduleIds).toEqual([id]);
    }
  });

  it('rotates only the latest matching batch, even when an older batch has higher priority', async () => {
    const createdAt = new Date('2026-09-29');
    const now = new Date('2026-09-30T05:32:30Z');
    const service = withContentSelection([
      legacy,
      schedule({ ...overrides, id: 'old', priority: 90 }),
      schedule({ ...overrides, id: 'new-short', priority: 1, createdAt }),
      schedule({ ...overrides, id: 'new-long', createdAt, displaySeconds: 60 }),
      schedule({ ...overrides, id: 'later-off-hours', createdAt: NOW, endTime: '08:00' }),
    ]);
    vi.setSystemTime(now);
    expect(await service.getRotationForClient(device, now)).toEqual({
      scheduleIds: ['new-short', 'new-long'], currentIndex: 1, secondsUntilSwitch: 30, isFallback: false,
    });
    expect(await service.getContent({ clientDeviceId: device })).toEqual({ scheduleId: 'new-long' });
  });

  it('preserves the legacy priority, rotation and split fallback on an untargeted device', async () => {
    const service = withContentSelection([
      legacy,
      schedule({ id: 'split', contentType: 'SPLIT', priority: 1 }),
      schedule({ ...overrides, id: 'switch' }),
    ]);
    const otherDevice = 'key-b';
    vi.setSystemTime(NOW);
    const rotation = await service.getRotationForClient(otherDevice, NOW);
    expect(rotation).toEqual({ scheduleIds: ['legacy', 'split'], currentIndex: 0, secondsUntilSwitch: 20, isFallback: false });
    expect(await service.getContent({ clientDeviceId: otherDevice })).toEqual({ scheduleId: 'legacy' });

    const saturday = new Date('2026-10-03T05:32:10Z');
    vi.setSystemTime(saturday);
    expect(await service.getRotationForClient(otherDevice, saturday)).toEqual({
      scheduleIds: ['split'], currentIndex: 0, secondsUntilSwitch: null, isFallback: true,
    });
    expect(await service.getContent({ clientDeviceId: otherDevice })).toEqual({ scheduleId: 'split' });
  });
});
