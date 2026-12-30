import { beforeEach, describe, expect, it, vi } from 'vitest';

import { postInspectionDrawingPlacementDecisions } from '../../../api/domains/part-measurement-placement';

import { recordPlacementEvents, recordPlacementRejection, retryPlacementEvents } from './inspectionDrawingPlacementEvents';

const storage = vi.hoisted(() => ({ stalled: false }));

vi.mock('../../../api/domains/part-measurement-placement', () => ({ postInspectionDrawingPlacementDecisions: vi.fn() }));
vi.mock('../../mobile-placement/haizen/offline/haizenOfflineQueueStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../mobile-placement/haizen/offline/haizenOfflineQueueStore')>();
  return {
    ...actual,
    createOfflineQueueStore: (name: string) => {
      const store = actual.createOfflineQueueStore(name);
      return {
        ...store,
        put: (record: Parameters<typeof store.put>[0]) => storage.stalled ? new Promise<void>(() => undefined) : store.put(record)
      };
    }
  };
});

const post = vi.mocked(postInspectionDrawingPlacementDecisions);
const target = { visualTemplateId: 'visual-1', processGroup: 'cutting' as const };

describe('inspectionDrawingPlacementEvents', () => {
  beforeEach(() => {
    storage.stalled = false;
    post.mockReset().mockResolvedValue({ updated: 1 });
  });

  it('starts sending while the write to the queue never finishes', () => {
    storage.stalled = true;
    recordPlacementEvents({ ...target, runId: 'run-a' }, 'kiosk-key', [{ eventKey: 'event-1', action: 'OPENED' }]);
    expect(post).toHaveBeenCalledOnce();
  });

  it('keeps an untracked rejection after a network failure and sends the same request again', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    post.mockRejectedValueOnce(Object.assign(new Error('offline'), { isAxiosError: true }));
    recordPlacementRejection(target, 'kiosk-key', ['proposal-1']);
    await vi.waitFor(async () => {
      await retryPlacementEvents('kiosk-key');
      expect(post).toHaveBeenCalledTimes(2);
    });
    expect(post.mock.calls[0]).toEqual(['visual-1', { rejectedIds: ['proposal-1'], processGroup: 'cutting' }, 'kiosk-key']);
    expect(post.mock.calls[1]).toEqual(post.mock.calls[0]);
    await retryPlacementEvents('kiosk-key');
    expect(post).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
