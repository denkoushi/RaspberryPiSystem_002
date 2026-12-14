import { afterEach, describe, expect, it, vi } from 'vitest';

const rewarm = vi.hoisted(() => vi.fn());
vi.mock('../read.js', () => ({ scheduleGrindingPlanningBoardRewarm: rewarm, getGrindingPlanningBoard: vi.fn(), getGrindingPlanningBoardLoad: vi.fn() }));

import { scheduleGrindingPlanningBoardRewarm } from '../../grinding-planning-board.service.js';
import { setGrindingPlanningBoardWarmListener } from '../warm-listener.js';

describe('grinding planning board rewarm notification', () => {
  afterEach(() => setGrindingPlanningBoardWarmListener(undefined));

  it('tells the listener after the rewarm (with its follow-up runs) finishes', async () => {
    let finish!: () => void;
    rewarm.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    const listener = vi.fn().mockResolvedValue(undefined);
    setGrindingPlanningBoardWarmListener(listener);
    const done = scheduleGrindingPlanningBoardRewarm({ siteKey: 'site-a', delayMs: 0 });
    await Promise.resolve();
    expect(listener).not.toHaveBeenCalled();
    finish();
    await done;
    await vi.waitFor(() => expect(listener).toHaveBeenCalledExactlyOnceWith('site-a'));
  });

  it('keeps the rewarm result even when the listener fails', async () => {
    rewarm.mockResolvedValue(undefined);
    setGrindingPlanningBoardWarmListener(vi.fn().mockRejectedValue(new Error('boom')));
    await expect(scheduleGrindingPlanningBoardRewarm({ siteKey: 'site-b' })).resolves.toBeUndefined();
  });
});
