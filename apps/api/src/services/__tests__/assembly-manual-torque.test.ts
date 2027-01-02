import { afterEach, describe, expect, it, vi } from 'vitest';

import { AssemblyWorkSessionService } from '../assembly/assembly-work-session.service.js';

const mocks = vi.hoisted(() => ({ locked: vi.fn(), detail: vi.fn() }));
vi.mock('../../lib/prisma.js', () => ({ prisma: { assemblyWorkSession: { findUnique: mocks.detail } } }));
vi.mock('../assembly/assembly-transaction.js', () => ({ runLockedAssemblyWorkSessionTransaction: mocks.locked }));

// 同じ条件の隣り合う2本。DB は記録と現在位置だけを保持し、公差・重複判定は実サービスに通す。
function setup() {
  const bolts = ['a', 'b'].map((id, sortOrder) => ({ id, sortOrder, unit: 'N-m', lowerLimit: '9', upperLimit: '11' }));
  type RecordRow = { templateBoltId: string; accepted: boolean; judgement: string; recordedAt: Date };
  const state = {
    id: 'session', status: 'IN_PROGRESS', currentAreaId: 'area', currentBoltId: 'a',
    template: { traceabilityMode: 'LEGACY', areas: [{ id: 'area', sortOrder: 0, bolts }] },
    torqueRecords: [] as RecordRow[], restartLogs: [] as { areaId: string; createdAt: Date }[]
  };
  const tx = {
    assemblyTorqueRecord: { create: async ({ data }: { data: RecordRow }) => { state.torqueRecords.push(data); } },
    assemblyWorkSession: { update: async ({ data }: { data: { currentBoltId: string | null } }) => Object.assign(state, data) }
  };
  const snapshot = () => ({ ...state, torqueRecords: [...state.torqueRecords] });
  mocks.locked.mockImplementation(async (_, run) => run(tx, snapshot()));
  mocks.detail.mockImplementation(async () => snapshot());
  const service = new AssemblyWorkSessionService();
  return (value: number, expected?: { expectedBoltId: string; expectedRecordCount: number }) =>
    service.recordTorque({ sessionId: state.id, value, inputSource: 'MANUAL', ...expected });
}

describe('assembly manual torque', () => {
  afterEach(() => { vi.useRealTimers(); });

  it.each([8.99, 9, 11, 11.01])('applies inclusive limits to %s', async value => {
    const result = await setup()(value);
    const ok = value === 9 || value === 11;
    expect(result.outcome.kind).toBe(ok ? 'accepted_ok' : 'recorded_ng');
    expect(result.session.currentBoltId).toBe(ok ? 'b' : 'a');
  });

  it.each([10, 12])('rejects a stale retry of %s even after the suppression interval', async value => {
    vi.useFakeTimers();
    const record = setup();
    const expected = { expectedBoltId: 'a', expectedRecordCount: 0 };
    const first = await record(value, expected);
    vi.advanceTimersByTime(1500);
    await expect(record(value, expected)).rejects.toMatchObject({ statusCode: 409 });
    const next = await record(10, { expectedBoltId: first.session.currentBoltId!, expectedRecordCount: 1 });
    expect(next.session.torqueRecords).toHaveLength(2);
  });

  it('documents the exact suppression interval for identical manual readings on adjacent bolts', async () => {
    vi.useFakeTimers();
    const record = setup();
    expect((await record(10)).session.currentBoltId).toBe('b');
    vi.advanceTimersByTime(999);
    expect((await record(10)).outcome.kind).toBe('ignored_duplicate');
    vi.advanceTimersByTime(1);
    const result = await record(10);
    expect(result.outcome.allBoltsCompleted).toBe(true);
    expect(result.session.torqueRecords.filter(r => r.accepted).map(r => r.templateBoltId)).toEqual(['a', 'b']);
  });
});
