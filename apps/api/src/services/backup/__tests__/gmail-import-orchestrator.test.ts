import { describe, expect, it, vi } from 'vitest';
import { GmailImportOrchestrator } from '../gmail-import-orchestrator.js';

vi.mock('../gmail-request-gate.service.js', () => ({
  GmailRequestGateService: class { async getStateSnapshot() { return { state: 'NORMAL' }; } }
}));

describe('GmailImportOrchestrator', () => {
  it('runs only enabled gmail csvDashboards schedules', async () => {
    const executeSchedule = vi.fn().mockResolvedValue(undefined);
    const orchestrator = new GmailImportOrchestrator({ executeSchedule });
    const config = {
      storage: { provider: 'dropbox' },
      csvImports: [
        {
          id: 'gmail-1',
          provider: 'gmail',
          enabled: true,
          schedule: '*/10 * * * *',
          targets: [{ type: 'csvDashboards', source: 'a' }],
        },
        {
          id: 'dropbox-1',
          provider: 'dropbox',
          enabled: true,
          schedule: '*/10 * * * *',
          targets: [{ type: 'employees', source: 'a.csv' }],
        },
      ],
    } as any;

    await orchestrator.runCycle({ config, triggerScheduleId: 'gmail-1', isManual: false });

    expect(executeSchedule).toHaveBeenCalledTimes(1);
    expect(executeSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        importSchedule: expect.objectContaining({ id: 'gmail-1' }),
      })
    );
  });

  it('runs only the trigger schedule when multiple gmail csvDashboards schedules are enabled', async () => {
    const executeSchedule = vi.fn().mockResolvedValue(undefined);
    const orchestrator = new GmailImportOrchestrator({ executeSchedule });
    const config = {
      storage: { provider: 'dropbox' },
      csvImports: [
        {
          id: 'gmail-1',
          provider: 'gmail',
          enabled: true,
          schedule: '15,25,35,45,55 * * * 0,1,2,3,4,5,6',
          targets: [{ type: 'csvDashboards', source: 'a' }],
        },
        {
          id: 'gmail-2',
          provider: 'gmail',
          enabled: true,
          schedule: '18,28,38,48,58 * * * 0,1,2,3,4,5,6',
          targets: [{ type: 'csvDashboards', source: 'b' }],
        },
      ],
    } as any;

    await orchestrator.runCycle({ config, triggerScheduleId: 'gmail-2', isManual: false });

    expect(executeSchedule).toHaveBeenCalledTimes(1);
    expect(executeSchedule).toHaveBeenCalledWith(
      expect.objectContaining({
        importSchedule: expect.objectContaining({ id: 'gmail-2' }),
      })
    );
  });
});


describe('scheduled Gmail queue', () => {
  function setup() {
    const config = {
      storage: { provider: 'gmail' },
      csvImports: ['A', 'B', 'C'].map(id => ({ id, enabled: true, targets: [{ type: 'csvDashboards' }] }))
    };
    let release!: () => void;
    const first = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    const runningImports = new Set<string>();
    const queue = new GmailImportOrchestrator({
      runningImports,
      executeSchedule: async ({ importSchedule }) => {
        calls.push(importSchedule.id);
        if (calls.length === 1) {
          await first;
          throw new Error('first failed');
        }
      }
    });
    const run = (triggerScheduleId: string) => queue.runCycle({ config: config as any, triggerScheduleId, isManual: false });
    return { queue, config, calls, release, run, runningImports };
  }

  it('drains B C B in order after failure and repeats a running id once', async () => {
    const { queue, run, calls, release } = setup();
    const done = run('A');
    await vi.waitFor(() => expect(calls).toEqual(['A']));
    for (const id of ['B', 'C', 'B', 'A', 'A']) await run(id);
    expect(queue.isRunning()).toBe(true);
    expect(calls).toEqual(['A']);
    release();
    await done;
    expect(calls).toEqual(['A', 'B', 'C', 'A']);
    expect(queue.isRunning()).toBe(false);
  });

  it('drops waiting runs when another leader takes over', async () => {
    const { queue, run, config, calls, release } = setup();
    const done = run('A');
    await vi.waitFor(() => expect(calls).toEqual(['A']));
    await run('B');
    queue.stop();
    release();
    await done;
    queue.resume(config as any);
    await run('C');
    expect(calls).toEqual(['A', 'C']);
  });

  it('pauses on reload, resumes once with current settings and drops disabled entries', async () => {
    const { queue, run, config, calls, release } = setup();
    const done = run('A');
    await vi.waitFor(() => expect(calls).toEqual(['A']));
    await run('B');
    await run('C');
    queue.stop(false);
    release();
    await done;
    expect(calls).toEqual(['A']);
    const next = structuredClone(config);
    next.csvImports[1].enabled = false;
    queue.resume(next as any);
    queue.resume(next as any);
    await vi.waitFor(() => expect(calls).toEqual(['A', 'C']));
  });

  it('waits only for a manual run of the same id', async () => {
    const { queue, run, calls, runningImports, release } = setup();
    runningImports.add('A');
    release();
    await run('A');
    expect(calls).toEqual([]);
    await run('B');
    expect(calls).toEqual(['B']);
    runningImports.delete('A');
    queue.resume();
    await vi.waitFor(() => expect(calls).toEqual(['B', 'A']));
  });
});
