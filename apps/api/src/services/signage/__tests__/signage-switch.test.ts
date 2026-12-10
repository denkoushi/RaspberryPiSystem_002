import { Prisma } from '@prisma/client';
import * as fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const transaction = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/prisma.js', () => ({ prisma: { $transaction: transaction } }));

import { planSignageReplacement, replaceSignageSchedules, signageSwitchSchema } from '../signage-switch.service.js';

const a = '10000000-0000-4000-8000-000000000001';
const b = '10000000-0000-4000-8000-000000000002';
const c = '10000000-0000-4000-8000-000000000003';
const d = '10000000-0000-4000-8000-000000000004';
const devices = [
  { id: a, apiKey: 'a', isSignage: true }, { id: b, apiKey: 'b', isSignage: true },
  { id: c, apiKey: 'c', isSignage: false }, { id: d, apiKey: 'd', isSignage: true },
];
const payload = {
  contents: [{ type: 'builtin', kind: 'loans' }, { type: 'builtin', kind: 'mobile_placement_parts_shelf_grid' }],
  clientDeviceIds: [a, b],
  when: { always: false, dayOfWeek: [1, 3, 3], startTime: '08:00', endTime: '17:00' },
  startsOn: '2026-12-10',
  endsOn: '2026-12-10',
  displaySeconds: 30,
};
const previousBatch = new Date('2026-12-10T00:00:00Z');

const db = {
  clientDevice: { findMany: vi.fn().mockResolvedValue(devices) },
  signageSchedule: {
    findMany: vi.fn(), findFirst: vi.fn().mockResolvedValue({ createdAt: previousBatch }),
    update: vi.fn(), updateMany: vi.fn(), deleteMany: vi.fn(), createMany: vi.fn(),
  },
  signageWebCapture: { findMany: vi.fn().mockResolvedValue([]) },
  signagePdf: { findMany: vi.fn().mockResolvedValue([]) },
  csvDashboard: { findMany: vi.fn().mockResolvedValue([]) },
  visualizationDashboard: { findMany: vi.fn().mockResolvedValue([]) },
};

describe('replaceSignageSchedules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transaction.mockImplementation((run) => run(db));
    db.signageSchedule.findMany.mockReset().mockResolvedValueOnce([]).mockResolvedValue([
      { id: 'all', enabled: true, targetClientDeviceIds: [] },
      { id: 'single', enabled: true, targetClientDeviceIds: [a] },
      { id: 'shared', enabled: true, targetClientDeviceIds: [b, c] },
      { id: 'unrelated', enabled: true, targetClientDeviceIds: [c] },
      { id: 'disabled', enabled: false, targetClientDeviceIds: [a] },
    ]);
  });

  it('disables exhausted schedules and rewrites global targets using only signage devices for a permanent switch', async () => {
    await replaceSignageSchedules(signageSwitchSchema.parse({ ...payload, when: { always: true }, startsOn: null, endsOn: null }));
    expect(transaction).toHaveBeenCalledExactlyOnceWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    });
    expect(db.signageSchedule.update.mock.calls).toEqual([
      [{ where: { id: 'all' }, data: { targetClientDeviceIds: [d], targetClientKeys: ['d'] } }],
      [{ where: { id: 'single' }, data: { enabled: false } }],
      [{ where: { id: 'shared' }, data: { targetClientDeviceIds: [c], targetClientKeys: ['c'] } }],
    ]);
    expect(db.signageSchedule.deleteMany).not.toHaveBeenCalled();
  });

  it.each([
    { when: payload.when, startsOn: null, endsOn: null },
    { when: { always: true }, startsOn: payload.startsOn, endsOn: null },
    { when: { always: true }, startsOn: null, endsOn: payload.endsOn },
  ])('only adds schedules for a switch with %j', async (window) => {
    await replaceSignageSchedules(signageSwitchSchema.parse({ ...payload, ...window }));
    expect(db.signageSchedule.findMany).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: [] } } });
    expect(db.signageSchedule.update).not.toHaveBeenCalled();
    expect(db.signageSchedule.updateMany).not.toHaveBeenCalled();
    expect(db.signageSchedule.deleteMany).not.toHaveBeenCalled();
    expect(db.signageSchedule.createMany).toHaveBeenCalledTimes(1);
  });

  it('uses a common timestamp later than the previous batch and preserves the selected order and window', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(previousBatch.getTime());
    try {
      await replaceSignageSchedules(signageSwitchSchema.parse(payload));
    } finally {
      now.mockRestore();
    }
    const createdAt = new Date(previousBatch.getTime() + 1);
    expect(db.signageSchedule.createMany).toHaveBeenCalledExactlyOnceWith({ data: [
      expect.objectContaining({
        name: '持出一覧', targetClientDeviceIds: [a, b], targetClientKeys: ['a', 'b'],
        dayOfWeek: [1, 3], startTime: '08:00', endTime: '17:00',
        startsOn: new Date('2026-12-10'), endsOn: new Date('2026-12-10'), displaySeconds: 30, priority: 1, createdAt,
      }),
      expect.objectContaining({ name: '配膳 部品棚 9枠', targetClientDeviceIds: [a, b], priority: 0, createdAt }),
    ] });
  });

  it('copies disabled Chat and distinct configurations of the same built-in board', async () => {
    const config = { deviceScopeKey: '第2工場 - 実績キオスク', resourceCds: ['MC01'] };
    const slot = { position: 'FULL', kind: 'kiosk_leader_order_cards', config };
    const otherSlot = { ...slot, config: { ...config, resourceCds: ['MC02'] } };
    const chat = { layout: 'CANVAS', width: 1920, height: 1080, elements: [] };
    db.signageSchedule.findMany.mockReset().mockResolvedValueOnce([
      { id: c, enabled: false, layoutConfig: { layout: 'FULL', slots: [slot] } },
      { id: d, enabled: false, layoutConfig: { layout: 'FULL', slots: [otherSlot] } },
      { id: a, enabled: false, name: 'Chat', contentType: 'TOOLS', pdfId: null, layoutConfig: chat },
    ]);
    await replaceSignageSchedules(signageSwitchSchema.parse({
      ...payload, contents: [
        { type: 'builtin', kind: 'kiosk_leader_order_cards', scheduleId: c },
        { type: 'builtin', kind: 'kiosk_leader_order_cards', scheduleId: d },
        { type: 'chat', id: a },
      ],
    }));
    expect(db.signageSchedule.findMany).toHaveBeenCalledExactlyOnceWith({ where: { id: { in: [c, d, a] } } });
    expect(db.signageSchedule.createMany).toHaveBeenCalledWith({ data: [
      expect.objectContaining({ name: '順位ボード・資源CDカード', layoutConfig: { layout: 'FULL', slots: [slot] } }),
      expect.objectContaining({ layoutConfig: { layout: 'FULL', slots: [otherSlot] } }),
      expect.objectContaining({ name: 'Chat', layoutConfig: chat }),
    ] });
  });

  it('rejects a board that has no usable settings', async () => {
    await expect(replaceSignageSchedules(signageSwitchSchema.parse({
      ...payload, contents: [{ type: 'builtin', kind: 'kiosk_progress_overview' }],
    }))).rejects.toMatchObject({ code: 'INVALID_SIGNAGE_CONTENT' });
    expect(db.signageSchedule.deleteMany).not.toHaveBeenCalled();
    expect(db.signageSchedule.createMany).not.toHaveBeenCalled();
  });

  it('rejects invalid targets and unavailable assets before altering the assignments', async () => {
    await expect(replaceSignageSchedules(signageSwitchSchema.parse({ ...payload, clientDeviceIds: [c] })))
      .rejects.toMatchObject({ code: 'INVALID_SIGNAGE_TARGET' });
    await expect(replaceSignageSchedules(signageSwitchSchema.parse({ ...payload, contents: [{ type: 'pdf', id: a }] })))
      .rejects.toMatchObject({ code: 'INVALID_SIGNAGE_CONTENT' });
    expect(db.signageSchedule.update).not.toHaveBeenCalled();
    expect(db.signageSchedule.deleteMany).not.toHaveBeenCalled();
    expect(db.signageSchedule.createMany).not.toHaveBeenCalled();
  });

  it('retries a serialization conflict without changing the replacement input', async () => {
    transaction.mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('conflict', { code: 'P2034', clientVersion: 'test' }));
    await replaceSignageSchedules(signageSwitchSchema.parse(payload));
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(db.signageSchedule.createMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    { startsOn: '2026-02-30' },
    { endsOn: '2026-12-09' },
    { when: { ...payload.when, startTime: '17:00' } },
    { displaySeconds: 10 },
    { displaySeconds: 15 },
  ])('rejects invalid input %j', (override) => {
    expect(signageSwitchSchema.safeParse({ ...payload, ...override }).success).toBe(false);
  });
});

describe('planSignageReplacement', () => {
  it('returns no remaining targets when every signage device is selected', () => {
    expect(planSignageReplacement([], new Set([a, b, c]), new Set([a, b, c]))).toEqual([]);
  });

  it('preserves exactly the existing assignments to unselected devices', () => {
    fc.assert(fc.property(fc.subarray([a, b, c]), fc.subarray([a, b, c], { minLength: 1 }), (targets, selected) => {
      const before = targets.length ? targets : [a, b, c];
      const plan = planSignageReplacement(targets, new Set([a, b, c]), new Set(selected));
      const after = plan ?? before;
      expect(after).toEqual(before.filter((id) => !selected.includes(id)));
    }));
  });
});
