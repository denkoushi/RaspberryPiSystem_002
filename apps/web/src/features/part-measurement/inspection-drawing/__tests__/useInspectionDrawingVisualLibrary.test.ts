import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listPartMeasurementVisualTemplates } from '../../../../api/client';
import { resetMobileConnectivityForTests } from '../../../mobile-placement/connectivity';
import { mobileLocalDataStore } from '../../../mobile-placement/local-data/mobileLocalDataStore';
import { useInspectionDrawingVisualLibrary } from '../useInspectionDrawingVisualLibrary';

vi.mock('../../../../api/client', () => ({
  listPartMeasurementVisualTemplates: vi.fn(),
  getResolvedClientKey: () => 'client-key'
}));

const listVisualsMock = vi.mocked(listPartMeasurementVisualTemplates);

function visual(index: number) {
  return {
    id: `visual-${index}`,
    name: `図面-${index}`,
    drawingImageRelativePath: `/api/storage/part-measurement-drawings/${index}.png`,
    isActive: true,
    createdAt: '2026-07-10T00:00:00.000Z',
    updatedAt: '2026-07-10T00:00:00.000Z'
  };
}

describe('useInspectionDrawingVisualLibrary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listVisualsMock.mockResolvedValue([]);
  });

  it('does not call list API when disabled for preview', async () => {
    renderHook(() => useInspectionDrawingVisualLibrary({ enabled: false }));

    await waitFor(() => {
      expect(listPartMeasurementVisualTemplates).not.toHaveBeenCalled();
    });
  });

  it('searches server-side by drawing-name digits and exposes a 40-row cap', async () => {
    listVisualsMock.mockResolvedValue(Array.from({ length: 41 }, (_, index) => visual(index)));
    const { result } = renderHook(() => useInspectionDrawingVisualLibrary({ digitQuery: '7161' }));

    await waitFor(() => {
      expect(listVisualsMock).toHaveBeenCalledWith(
        {
          q: undefined,
          digitQuery: '7161',
          limit: 41,
          sort: 'recentlyUpdated'
        },
        undefined
      );
    });
    await waitFor(() => expect(result.current.visuals).toHaveLength(40));
    expect(result.current.hasMore).toBe(true);
  });
});

describe('useInspectionDrawingVisualLibrary (tablet)', () => {
  const store = new Map<string, unknown>();

  beforeEach(() => {
    vi.clearAllMocks();
    resetMobileConnectivityForTests();
    store.clear();
    vi.spyOn(mobileLocalDataStore, 'readFeatureData').mockImplementation(async <T,>(key: string) => store.get(key) as T);
    vi.spyOn(mobileLocalDataStore, 'writeFeatureData').mockImplementation(async (key, value) => {
      store.set(key, value);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const render = () => renderHook(() => useInspectionDrawingVisualLibrary({ tablet: true }));

  // 一度開いて返事を受け、端末に保存させる。
  const seed = async () => {
    listVisualsMock.mockResolvedValueOnce([visual(1)]);
    const view = render();
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    return view;
  };

  const holdResponse = () => {
    let respond: (list: ReturnType<typeof visual>[]) => void = () => undefined;
    listVisualsMock.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    return async (list: ReturnType<typeof visual>[]) => {
      await act(async () => respond(list));
    };
  };

  // 全体の一覧を保存した後、名前で検索して結果も保存させる。
  const seedThenSearch = async () => {
    const view = await seed();
    listVisualsMock.mockResolvedValueOnce([visual(2)]);
    act(() => view.result.current.setSearchQuery('図面-2'));
    await waitFor(() => expect(view.result.current.visuals).toEqual([visual(2)]));
    view.unmount();
  };

  it('shows the stored list before the response and then replaces it', async () => {
    (await seed()).unmount();
    const respond = holdResponse();
    const { result } = render();

    await waitFor(() => expect(result.current.visuals).toEqual([visual(1)]));
    expect(result.current.loading).toBe(true);

    await respond([visual(2)]);
    await waitFor(() => expect(result.current.visuals).toEqual([visual(2)]));
    expect(result.current.loading).toBe(false);
  });

  it('keeps the same reference when the response matches the stored list', async () => {
    (await seed()).unmount();
    const respond = holdResponse();
    const { result } = render();
    await waitFor(() => expect(result.current.visuals).toEqual([visual(1)]));
    const stored = result.current.visuals;

    await respond([visual(1)]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visuals).toBe(stored);
  });

  it('does not show stored search results first', async () => {
    await seedThenSearch();
    holdResponse();
    const { result } = render();

    await waitFor(() => expect(result.current.visuals).toEqual([visual(1)]));
  });

  it('falls back to the stored full list when the request fails', async () => {
    await seedThenSearch();
    listVisualsMock.mockRejectedValueOnce(new Error('failed'));
    const { result } = render();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visuals).toEqual([visual(1)]);
    expect(result.current.error).toBeNull();
  });
});
