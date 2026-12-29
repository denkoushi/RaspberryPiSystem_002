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
    const respond = holdResponse();
    const { result } = render();

    await waitFor(() => expect(result.current.visuals).toEqual([visual(1)]));
    // 返事を待ったまま終えると、3秒後の時間切れが後の試験を圏外にする。
    await respond([visual(1)]);
  });

  it('falls back to the stored full list when the request fails', async () => {
    await seedThenSearch();
    listVisualsMock.mockRejectedValueOnce(new Error('failed'));
    const { result } = render();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visuals).toEqual([visual(1)]);
    expect(result.current.error).toBeNull();
  });

  const failSearch = async (query: string) => {
    const view = render();
    await waitFor(() => expect(view.result.current.visuals).not.toHaveLength(0));
    listVisualsMock.mockRejectedValueOnce(new Error('failed'));
    act(() => view.result.current.setSearchQuery(query));
    await waitFor(() => expect(listVisualsMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: query }), undefined));
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    return view.result;
  };

  it('does not show the previous search result, only stored drawings that match', async () => {
    const { result } = await seed();
    listVisualsMock.mockResolvedValueOnce([visual(2)]);
    act(() => result.current.setSearchQuery('図面-2'));
    await waitFor(() => expect(result.current.visuals).toEqual([visual(2)]));
    listVisualsMock.mockRejectedValueOnce(new Error('failed'));
    act(() => result.current.setSearchQuery('図面-1'));

    await waitFor(() => expect(result.current.visuals).toEqual([visual(1)]));
    expect(result.current.error).toBeNull();
  });

  it('uses the newer entry when the same drawing is stored twice', async () => {
    const { result } = await seed();
    const renamed = { ...visual(1), name: '新しい名前', updatedAt: '2026-07-11T00:00:00.000Z' };
    listVisualsMock.mockResolvedValueOnce([renamed]);
    act(() => result.current.setSearchQuery('新しい名前'));
    await waitFor(() => expect(result.current.visuals).toEqual([renamed]));
    listVisualsMock.mockRejectedValueOnce(new Error('failed'));
    act(() => result.current.setSearchQuery('新しい'));

    await waitFor(() => expect(listVisualsMock).toHaveBeenLastCalledWith(expect.objectContaining({ q: '新しい' }), undefined));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.visuals).toEqual([renamed]);
  });

  it('shows stored drawings that match the search', async () => {
    listVisualsMock.mockResolvedValueOnce([visual(1), visual(2)]);
    const result = await failSearch('図面-2');

    expect(result.current.visuals).toEqual([visual(2)]);
  });

  it('shows the error when nothing matches and the stored list is cut off', async () => {
    listVisualsMock.mockResolvedValueOnce(Array.from({ length: 41 }, (_, index) => visual(index)));
    const result = await failSearch('無い図面');

    expect(result.current.visuals).toEqual([]);
    expect(result.current.error).not.toBeNull();
  });
});
