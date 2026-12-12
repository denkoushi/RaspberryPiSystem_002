import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPeripheralReports } from '../client-peripheral-state.service.js';
import { parsePeripheralReports } from '../client-peripheral-state-policy.js';
import { prisma } from '../../../lib/prisma.js';

vi.mock('../../alerts/alerts-config.js', () => ({
  loadAlertsDispatcherConfig: vi.fn().mockResolvedValue({ routing: {} }),
  resolveRouteKey: vi.fn().mockReturnValue('ops')
}));
vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    clientPeripheralState: { findMany: vi.fn(), findUnique: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
    alert: { create: vi.fn(), updateMany: vi.fn(), findFirst: vi.fn() },
    alertDelivery: { create: vi.fn() },
    $transaction: vi.fn(),
    $queryRaw: vi.fn()
  }
}));

type Row = {
  id: string; clientId: string; agent: string; state: string; pendingState: string | null;
  pendingCount: number; alertId: string | null; updatedAt: Date;
};
type AlertRow = { id: string; type: string; clientId: string; acknowledged: boolean };
let rows: Row[];
let alerts: AlertRow[];
let alertSeq: number;

const t = new Date('2026-12-12T00:00:00Z');
const deliverNotice = vi.fn().mockResolvedValue(undefined);
const apply = (reports: { agent: string; connected: boolean | null; expected: boolean }[]) =>
  applyPeripheralReports('c1', reports as never, t, 'req', deliverNotice);
const report = (connected: boolean | null, expected = true, agent = 'nfc') => [{ agent, connected, expected }];
const notices = (action: string) =>
  deliverNotice.mock.calls.filter(([, entry]) => entry.context?.action === action);
const openAlerts = () => alerts.filter((alert) => !alert.acknowledged).map((alert) => alert.id);
const matches = (alert: AlertRow, where: { type: string; source: { equals: string } }) =>
  !alert.acknowledged && alert.type === where.type && alert.clientId === where.source.equals;

beforeEach(() => {
  vi.clearAllMocks();
  rows = [];
  alerts = [];
  alertSeq = 0;
  deliverNotice.mockResolvedValue(undefined);
  vi.mocked(prisma.$transaction).mockImplementation(async (fn) => (fn as (tx: unknown) => Promise<unknown>)(prisma));
  vi.mocked(prisma.alert.create).mockImplementation((async ({ data }: { data: { type: string; source: { clientId: string } } }) => {
    const alert = { id: `alert-${++alertSeq}`, type: data.type, clientId: data.source.clientId, acknowledged: false };
    alerts.push(alert);
    return alert;
  }) as never);
  vi.mocked(prisma.alert.findFirst).mockImplementation((async ({ where }: never) =>
    [...alerts].reverse().find((alert) => matches(alert, where)) ?? null) as never);
  vi.mocked(prisma.alert.updateMany).mockImplementation((async ({ where }: never) => {
    for (const alert of alerts) if (matches(alert, where)) alert.acknowledged = true;
  }) as never);
  vi.mocked(prisma.clientPeripheralState.findMany).mockImplementation((async () => rows.map((r) => ({ ...r }))) as never);
  vi.mocked(prisma.clientPeripheralState.findUnique).mockImplementation((async ({ where }: never) => {
    const { clientId, agent } = (where as { clientId_agent: { clientId: string; agent: string } }).clientId_agent;
    const row = rows.find((r) => r.clientId === clientId && r.agent === agent);
    return row ? { ...row } : null;
  }) as never);
  vi.mocked(prisma.clientPeripheralState.delete).mockImplementation((async ({ where }: { where: { id: string } }) => {
    rows = rows.filter((r) => r.id !== where.id);
  }) as never);
  vi.mocked(prisma.clientPeripheralState.upsert).mockImplementation((async ({ where, create, update }: never) => {
    const { clientId, agent } = (where as { clientId_agent: { clientId: string; agent: string } }).clientId_agent;
    const existing = rows.find((r) => r.clientId === clientId && r.agent === agent);
    if (existing) Object.assign(existing, update, { updatedAt: t });
    else rows.push({ id: `row-${rows.length}`, ...(create as object), updatedAt: t } as Row);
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
    expect(openAlerts()).toEqual([]);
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
    alerts.push({ id: 'alert-9', type: 'terminal-agent-health-barcode-reader', clientId: 'c1', acknowledged: false });
    rows.push({ id: 'r1', clientId: 'c1', agent: 'barcode', state: 'disconnected', pendingState: null, pendingCount: 0, alertId: 'alert-9', updatedAt: t });
    await apply(report(true));
    expect(rows.map((r) => r.agent)).toEqual(['nfc']);
    expect(openAlerts()).toEqual([]);
    expect(notices('recovery')).toHaveLength(1);
  });

  it('never alerts for torque disconnects until the wrench auto-off time is known', async () => {
    await apply(report(true, true, 'torque'));
    await apply(report(false, true, 'torque'));
    await apply(report(false, true, 'torque'));
    expect(rows[0].state).toBe('disconnected');
    expect(prisma.alert.create).not.toHaveBeenCalled();
    expect(notices('unhealthy')).toHaveLength(0);
  });

  it('restarts the confirmation count when an unobservable report comes in between', async () => {
    await apply(report(true));
    await apply(report(false));
    await apply(report(null));
    await apply(report(false));
    expect(prisma.alert.create).not.toHaveBeenCalled();
    await apply(report(false));
    expect(prisma.alert.create).toHaveBeenCalledTimes(1);
  });

  it('takes over a legacy open case while still disconnected, and closes it on reconnect', async () => {
    alerts.push({ id: 'legacy-1', type: 'terminal-agent-health-barcode-reader', clientId: 'c1', acknowledged: false });
    await apply(report(false, true, 'barcode'));
    expect(rows[0].alertId).toBe('legacy-1');
    expect(prisma.alert.create).not.toHaveBeenCalled();
    await apply(report(true, true, 'barcode'));
    await apply(report(true, true, 'barcode'));
    expect(openAlerts()).toEqual([]);
    expect(notices('recovery')).toHaveLength(1);
  });

  it('closes a legacy open case when the first report is already connected', async () => {
    alerts.push({ id: 'legacy-1', type: 'terminal-agent-health-nfc-reader', clientId: 'c1', acknowledged: false });
    await apply(report(true));
    expect(openAlerts()).toEqual([]);
    expect(notices('recovery')).toHaveLength(1);
  });

  it('rolls back and retries when the notice fails, so the alert is neither lost nor duplicated', async () => {
    const snapshot = () => JSON.parse(JSON.stringify({ rows, alerts, alertSeq }));
    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => {
      const saved = snapshot();
      try {
        return await (fn as (tx: unknown) => Promise<unknown>)(prisma);
      } catch (error) {
        rows = saved.rows.map((r: Row) => ({ ...r, updatedAt: new Date(r.updatedAt) }));
        alerts = saved.alerts;
        alertSeq = saved.alertSeq;
        throw error;
      }
    });
    await apply(report(true));
    await apply(report(false));
    deliverNotice.mockRejectedValueOnce(new Error('notice'));
    await apply(report(false));
    expect(alerts).toHaveLength(0);
    expect(rows[0].state).toBe('connected');
    await apply(report(false));
    expect(alerts).toHaveLength(1);
    expect(notices('unhealthy')).toHaveLength(2);
    expect(rows[0].state).toBe('disconnected');
  });

  it('skips a report older than the stored state', async () => {
    rows.push({ id: 'r1', clientId: 'c1', agent: 'nfc', state: 'connected', pendingState: 'disconnected', pendingCount: 1, alertId: null, updatedAt: new Date(t.getTime() + 1000) });
    await apply(report(false));
    expect(prisma.clientPeripheralState.upsert).not.toHaveBeenCalled();
    expect(prisma.alert.create).not.toHaveBeenCalled();
  });

  it('keeps processing other agents when one fails', async () => {
    vi.mocked(prisma.clientPeripheralState.findUnique).mockRejectedValueOnce(new Error('db'));
    await apply([...report(true), ...report(true, true, 'barcode')]);
    expect(rows.map((r) => r.agent)).toEqual(['barcode']);
  });

  it('never throws', async () => {
    vi.mocked(prisma.clientPeripheralState.findMany).mockRejectedValueOnce(new Error('db'));
    await expect(apply(report(true))).resolves.toBeUndefined();
  });
});

describe('peripherals parsing', () => {
  it('keeps known agents, drops unknown and duplicates, and treats a broken item as unobservable', () => {
    const one = { agent: 'nfc', connected: true, expected: true };
    expect(parsePeripheralReports(undefined)).toBeUndefined();
    expect(parsePeripheralReports('bad')).toBeUndefined();
    expect(parsePeripheralReports([one, { ...one, connected: false }, { agent: 'scale', connected: true, expected: true }, null]))
      .toEqual([one]);
    expect(parsePeripheralReports([{ agent: 'barcode', connected: 'yes' }]))
      .toEqual([{ agent: 'barcode', connected: null, expected: true }]);
  });
});
