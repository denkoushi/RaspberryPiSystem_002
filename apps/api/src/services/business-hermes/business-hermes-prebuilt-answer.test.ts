import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

import * as board from '../production-schedule/grinding-planning-board/read.js';
import { scheduleGrindingPlanningBoardRewarm } from '../production-schedule/grinding-planning-board/rewarm.js';
import * as listener from '../production-schedule/grinding-planning-board/warm-listener.js';
import * as state from '../production-schedule/grinding-planning-board/state.js';
import { BusinessHermesGrindingAnswer, warmGrindingAnswers } from './business-hermes-grinding-answer.js';

const mocks = vi.hoisted(() => ({ device: vi.fn(), readBoard: vi.fn() }));
vi.mock('../../lib/prisma.js', () => ({ prisma: { clientDevice: { findUnique: mocks.device } } }));
vi.mock('../production-schedule/grinding-planning-board.service.js', () => ({ getGrindingPlanningBoard: mocks.readBoard }));

const withArrival = (item: GrindingPlanningBoardItem, arrived: boolean) => ({
  ...item, arrived, isFirstProcess: false, firstProcessState: null, manualArrivalDate: null
});

function setup(siteKey: string) {
  const answer = new BusinessHermesGrindingAnswer();
  const token = vi.spyOn(state, 'readPlanningSnapshotGenerationToken').mockResolvedValue('v1');
  mocks.device.mockResolvedValue({ siteKey, name: 'phone' });
  const row = (id: string) => ({
    itemId: id, fseiban: id, fhinmei: `部品${id}`, fhincd: id, effectiveResourceCd: 'G1', isCompleted: false
  });
  function publish(site: string, generation: string, ids: string[]) {
    const items = ids.map(row);
    const snapshotId = state.fallbackPlanningSnapshotStore.create({
      siteKey: site, locationKey: site, generationToken: generation, filterFingerprint: 'grinding',
      partialOrdering: false, orderedRowIds: ids,
      payload: { items: [...items].reverse(), resources: [], load: [], unknownRequiredMinutesCount: 0, seibanProgress: {} }
    });
    mocks.readBoard.mockResolvedValue({ snapshotId, seibanOrder: ids, items: items.map(item => ({ ...item, arrived: false })), nextCursor: null });
  }
  publish(siteKey, 'v1', ['1', '2']);
  const ask = async (kind: 'grinding_schedule' | 'grinding_arrived' = 'grinding_schedule', lead = '予定') => {
    const diagnostic = {};
    const result = await answer.answer(kind, 'phone', lead, diagnostic);
    return { ...result, ...diagnostic };
  };
  return { ask, publish, token };
}

afterEach(() => {
  listener.setGrindingPlanningBoardWarmListener(undefined);
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('prebuilt grinding answers', () => {
  it('warms only scan sites, then serves both questions without building a board and refreshes arrivals each time', async () => {
    const { ask, token } = setup('warm');
    const arrivals = vi.spyOn(board, 'readPlanningItemsWithArrival')
      .mockImplementationOnce(async items => items.map(item => withArrival(item, item.itemId === '2')))
      .mockImplementationOnce(async items => items.map(item => withArrival(item, false)));
    await warmGrindingAnswers('shared');
    expect(mocks.readBoard).not.toHaveBeenCalled();
    await warmGrindingAnswers('warm');
    mocks.readBoard.mockClear();
    expect(await ask('grinding_schedule', '今の予定。')).toMatchObject({
      prebuilt: 'hit', itemCount: 2, message: expect.stringContaining('今の予定ですね。研削の計画ボードで次に並んでいるのは、G1は部品1')
    });
    expect(arrivals).not.toHaveBeenCalled();
    expect(token).toHaveBeenCalledWith('warm', { fseibans: ['1', '2'] });
    expect(await ask('grinding_arrived')).toMatchObject({ prebuilt: 'hit', itemCount: 1, message: expect.stringContaining('部品2') });
    expect(await ask('grinding_arrived')).toMatchObject({ prebuilt: 'hit', itemCount: 0 });
    expect(arrivals).toHaveBeenCalledTimes(2);
    expect(arrivals.mock.calls[0]![0][0]).not.toHaveProperty('arrived');
    expect(mocks.readBoard).not.toHaveBeenCalled();
  });

  it('rejects the old order without a notification and keeps the new one after a miss or stale read', async () => {
    const { ask, publish, token } = setup('changed');
    expect(await ask()).toMatchObject({ prebuilt: 'miss', message: expect.stringContaining('部品1') });
    token.mockResolvedValue('v2');
    publish('changed', 'v2', ['3']);
    expect(await ask()).toMatchObject({ prebuilt: 'stale', message: expect.stringContaining('部品3') });
    expect(await ask()).toMatchObject({ prebuilt: 'hit', message: expect.stringContaining('部品3') });
    expect(mocks.readBoard).toHaveBeenCalledTimes(2);
  });

  it('rechecks generation after live arrival reads', async () => {
    const { ask, publish, token } = setup('race');
    await warmGrindingAnswers('race');
    vi.spyOn(board, 'readPlanningItemsWithArrival').mockImplementationOnce(async items => {
      token.mockResolvedValue('v2');
      publish('race', 'v2', ['3']);
      return items.map(item => withArrival(item, true));
    });
    expect(await ask('grinding_arrived')).toMatchObject({ prebuilt: 'stale', itemCount: 0 });
  });

  it('prepares a changed site on the existing rewarm even without a reusable kiosk payload', async () => {
    const { ask, publish, token } = setup('rewarm');
    await warmGrindingAnswers('rewarm');
    token.mockResolvedValue('v2');
    publish('rewarm', 'v2', ['4']);
    listener.setGrindingPlanningBoardWarmListener(warmGrindingAnswers);
    await scheduleGrindingPlanningBoardRewarm({ siteKey: 'rewarm', delayMs: 0 });
    await listener.notifyGrindingPlanningBoardWarmed('rewarm');
    mocks.readBoard.mockClear();
    expect(await ask()).toMatchObject({ prebuilt: 'hit', message: expect.stringContaining('部品4') });
    expect(mocks.readBoard).not.toHaveBeenCalled();
  });

  it('falls back to the board when generation cannot be checked', async () => {
    const { ask, publish, token } = setup('unknown');
    await warmGrindingAnswers('unknown');
    token.mockRejectedValueOnce(new Error('unavailable'));
    publish('unknown', 'v2', ['5']);
    expect(await ask()).toMatchObject({ prebuilt: 'stale', message: expect.stringContaining('部品5') });
    expect(mocks.readBoard).toHaveBeenCalledTimes(2);
  });

  it('uses the normal read if preparation failed and can still return it if saving fails', async () => {
    const { ask } = setup('failed');
    vi.spyOn(state.fallbackPlanningSnapshotStore, 'get').mockImplementation(() => { throw new Error('snapshot unavailable'); });
    await warmGrindingAnswers('failed');
    expect(await ask()).toMatchObject({ prebuilt: 'miss', message: expect.stringContaining('部品1') });
    expect(mocks.readBoard).toHaveBeenCalledTimes(2);
  });

  it('follows the device to its new site even with identical generation tokens', async () => {
    const { ask, publish } = setup('old');
    await warmGrindingAnswers('old');
    publish('new', 'v1', ['6']);
    await warmGrindingAnswers('new');
    expect(await ask()).toMatchObject({ prebuilt: 'hit', message: expect.stringContaining('部品1') });
    mocks.device.mockResolvedValue({ siteKey: 'new', name: 'phone' });
    expect(await ask()).toMatchObject({ prebuilt: 'hit', message: expect.stringContaining('部品6') });
    expect(mocks.device).toHaveBeenCalledTimes(2);
  });
});
