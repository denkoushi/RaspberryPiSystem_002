import { describe, expect, it, vi } from 'vitest';

import { createPlanningBoardWriteGate, isPlanningBoardWriteBlocked, PlanningBoardWriteBlockedError } from './planningBoardWriteGate';

describe('planning board write gate', () => {
  it('checks its synchronous source before enqueue and send and emits the rejection notification', async () => {
    let online = true; const rejected = vi.fn(); const send = vi.fn().mockResolvedValue('saved');
    const gate = createPlanningBoardWriteGate(() => online, () => 0, rejected);
    expect(gate.attempt()).toBe(true); online = false;
    expect(gate.attempt()).toBe(false); expect(() => gate.assertCanWrite()).toThrow(PlanningBoardWriteBlockedError);
    await expect(gate.run(send)).rejects.toBeInstanceOf(PlanningBoardWriteBlockedError);
    expect(send).not.toHaveBeenCalled(); expect(rejected).toHaveBeenCalledTimes(3);
  });
  it('rejects the response of an old generation and waits for the already-sent request to settle', async () => {
    let generation = 0; let finish!: (value: string) => void;
    const gate = createPlanningBoardWriteGate(() => true, () => generation, vi.fn());
    const save = gate.run(() => new Promise<string>((resolve) => { finish = resolve; }));
    const rejection = expect(save).rejects.toBeInstanceOf(PlanningBoardWriteBlockedError);
    const idle = vi.fn(); const waiting = gate.waitForIdle(new AbortController().signal).then(idle);
    generation++; await Promise.resolve(); expect(idle).not.toHaveBeenCalled();
    finish('old'); await rejection; await waiting; expect(idle).toHaveBeenCalledOnce();
  });
  it('allows a recovery deadline to abort waiting without retransmitting a pending write', async () => {
    let finish!: () => void; const send = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const gate = createPlanningBoardWriteGate(() => true, () => 0, vi.fn());
    const saving = gate.run(send); const abort = new AbortController();
    const wait = gate.waitForIdle(abort.signal); abort.abort();
    await expect(wait).rejects.toBeInstanceOf(PlanningBoardWriteBlockedError);
    expect(send).toHaveBeenCalledOnce(); finish(); await saving;
  });
  it('notifies subscribers synchronously when the read-only generation begins', () => {
    const gate = createPlanningBoardWriteGate(() => false, () => 1, vi.fn());
    const cancel = vi.fn(); const unsubscribe = gate.subscribeReadOnly(cancel);
    gate.close(); expect(cancel).toHaveBeenCalledOnce(); unsubscribe(); gate.close(); expect(cancel).toHaveBeenCalledOnce();
  });
  it('blocks offline controls only on a terminal without local operation', () => {
    const ordinary = createPlanningBoardWriteGate(() => false, () => 1, vi.fn());
    const local = createPlanningBoardWriteGate(() => false, () => 1, vi.fn(), () => true);
    expect(isPlanningBoardWriteBlocked(true, ordinary)).toBe(true);
    expect(isPlanningBoardWriteBlocked(true, local)).toBe(false);
    expect(isPlanningBoardWriteBlocked(false, ordinary)).toBe(false);
  });
});

it.each([false, true])('separates local acceptance from sending during an outage (local=%s)', async local => {
  let online = false;
  const rejected = vi.fn();
  const send = vi.fn().mockResolvedValue('ok');
  const gate = createPlanningBoardWriteGate(() => online, () => 0, rejected, () => local || online);
  expect(gate.attemptLocal()).toBe(local);
  await expect(gate.run(send)).rejects.toBeInstanceOf(PlanningBoardWriteBlockedError);
  expect(rejected).toHaveBeenCalledTimes(local ? 1 : 2);
  expect(send).not.toHaveBeenCalled();
  online = true;
  await expect(gate.run(send)).resolves.toBe('ok');
  expect(send).toHaveBeenCalledOnce();
  expect(gate.hasInFlight()).toBe(false);
});

it('keeps a second in-flight write tracked when the first save fails', async () => {
  const gate = createPlanningBoardWriteGate(() => true, () => 0, vi.fn());
  let release!: () => void;
  const first = gate.run(async () => { throw new Error('conflict'); });
  const second = gate.run(() => new Promise<void>(resolve => { release = resolve; }));
  const idle = vi.fn();
  const waiting = gate.waitForIdle(new AbortController().signal).then(idle);
  await expect(first).rejects.toThrow('conflict');
  expect(gate.hasInFlight()).toBe(true);
  expect(idle).not.toHaveBeenCalled();
  release();
  await Promise.all([waiting, second]);
  expect(idle).toHaveBeenCalledOnce();
  expect(gate.hasInFlight()).toBe(false);
});
