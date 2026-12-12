import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPeripheralReports } from '../client-peripheral-state.service.js';
import { prisma } from '../../../lib/prisma.js';
import { deliverTelemetryNotice } from '../../kiosk-inquiry/system-notice-sources.js';
import { metricSchema } from '../../../routes/clients/shared.js';

vi.mock('../../kiosk-inquiry/system-notice-sources.js', () => ({ deliverTelemetryNotice: vi.fn() }));
vi.mock('../../alerts/alerts-config.js', () => ({
  loadAlertsDispatcherConfig: vi.fn().mockResolvedValue({ routing: {} }),
  resolveRouteKey: vi.fn().mockReturnValue('ops')
}));
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    clientPeripheralState: { findMany: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
    alert: { create: vi.fn(), updateMany: vi.fn() },
    alertDelivery: { create: vi.fn() },
    $transaction: vi.fn()
  }
}));

type Row = { id: string; clientId: string; agent: string; state: string; pendingState: string | null; pendingCount: number; alertId: string | null };
let rows: Row[];
let alertSeq: number;

const t = new Date('2026-12-12T00:00:00Z');
const apply = (reports: { agent: string; connected: boolean | null; expected: boolean }[]) =>
  applyPeripheralReports('c1', reports as never, t, 'req');
const report = (connected: boolean | null, expected = true, agent = 'nfc') => [{ agent, connected, expected }];
const notices = (action: string) =>
  vi.mocked(deliverTelemetryNotice).mock.calls.filter(([, entry]) => entry.context?.action === action);

beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  alertSeq = 0;
  vi.mocked(prisma.$transaction).mockImplementation(async (fn) => (fn as (tx: unknown) => Promise<unknown>)(prisma));
  vi.mocked(prisma.alert.create).mockImplementation((async () => ({ id: `alert-${++alertSeq}` })) as never);
  vi.mocked(prisma.clientPeripheralState.findMany).mockImplementation((async () => rows.map((r) => ({ ...r }))) as never);
  vi.mocked(prisma.clientPeripheralState.delete).mockImplementation((async ({ where }: { where: { id: string } }) => {
    rows = rows.filter((r) => r.id !== where.id);
  }) as never);
  vi.mocked(prisma.clientPeripheralState.upsert).mockImplementation((async ({ where, create, update }: never) => {
    const { clientId, agent } = (where as { clientId_agent: { clientId: string; agent: string } }).clientId_agent;
    const existing = rows.find((r) => r.clientId === clientId && r.agent === agent);
    if (existing) Object.assign(existing, update);
    else rows.push({ id: `row-${rows.length}`, ...(create as object) } as Row);
  }) as never);
});

describe('applyPeripheralReports', () => {
  it('alerts exactly once after connected -> disconnected twice', async () => {
    await apply(report(true));
    await apply(report(false));
    expect(prisma.alert.create).not.toHaveBeenCalled();
    await apply(report(false));
    expect(prisma.alert.create).toHaveBeenCalledTimes(1);
    expect(prisma.alertDelivery.create).toHaveBeenCalledTimes(1);
    expect(notices('unhealthy')).toHaveLength(1);
    expect(rows[0].alertId).toBe('alert-1');
    await apply(report(false));
    await apply(report(false));
    expect(prisma.alert.create).toHaveBeenCalledTimes(1);
    expect(notices('unhealthy')).toHaveLength(1);
  });

  it('does not alert again after acknowledgement, even with an existing row (reboot)', async () => {
    await apply(report(true));
    await apply(report(false));
    await apply(report(false));
    // acknowledged by an operator: alertId stays on the row, no new alert expected
    await apply(report(false));
    await apply(report(null));
    await apply(report(false));
    expect(prisma.alert.create).toHaveBeenCalledTimes(1);
    expect(notices('unhealthy')).toHaveLength(1);
  });

  it('closes the case on reconnect, then alerts again on the next disconnect', async () => {
    await apply(report(true));
    await apply(report(false));
    await apply(report(false));
    await apply(report(true));
    expect(prisma.alert.updateMany).not.toHaveBeenCalled();
    await apply(report(true));
    expect(prisma.alert.updateMany).toHaveBeenCalledWith({
      where: { id: 'alert-1', acknowledged: false },
      data: { acknowledged: true, acknowledgedAt: t }
    });
    expect(notices('recovery')).toHaveLength(1);
    expect(rows[0].alertId).toBeNull();
    await apply(report(false));
    await apply(report(false));
    expect(prisma.alert.create).toHaveBeenCalledTimes(2);
  });

  it('never alerts for torque standby (expected=false)', async () => {
    await apply(report(false, false, 'torque'));
    await apply(report(false, false, 'torque'));
    await apply(report(false, false, 'torque'));
    expect(rows[0].state).toBe('standby');
    expect(prisma.alert.create).not.toHaveBeenCalled();
  });

  it('first report disconnected does not alert', async () => {
    await apply(report(false));
    await apply(report(false));
    expect(prisma.alert.create).not.toHaveBeenCalled();
    expect(rows[0].state).toBe('disconnected');
  });

  it('deletes rows for agents missing from the report and closes their open case', async () => {
    rows.push({ id: 'r1', clientId: 'c1', agent: 'barcode', state: 'disconnected', pendingState: null, pendingCount: 0, alertId: 'alert-9' });
    await apply(report(true));
    expect(rows.map((r) => r.agent)).toEqual(['nfc']);
    expect(prisma.alert.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'alert-9', acknowledged: false } }));
    expect(notices('recovery')).toHaveLength(1);
  });

  it('never throws', async () => {
    vi.mocked(prisma.clientPeripheralState.findMany).mockRejectedValueOnce(new Error('db'));
    await expect(apply(report(true))).resolves.toBeUndefined();
  });
});

describe('metricSchema peripherals', () => {
  const base = { clientId: 'c1', hostname: 'h', ipAddress: '1.2.3.4', cpuUsage: 1, memoryUsage: 1, diskUsage: 1 };
  it('accepts payloads without peripherals', () => {
    expect(metricSchema.safeParse(base).success).toBe(true);
  });
  it('accepts valid and rejects duplicate agents', () => {
    const one = { agent: 'nfc', connected: null, expected: true };
    expect(metricSchema.safeParse({ ...base, peripherals: [one] }).success).toBe(true);
    expect(metricSchema.safeParse({ ...base, peripherals: [one, one] }).success).toBe(false);
    expect(metricSchema.safeParse({ ...base, peripherals: [{ ...one, agent: 'x' }] }).success).toBe(false);
  });
});
