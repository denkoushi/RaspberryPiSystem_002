import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { listKioskInspectionDrawingTemplates } from '../../../../api/client';
import { resetMobileConnectivityForTests } from '../../../mobile-placement/connectivity';
import { mobileLocalDataStore } from '../../../mobile-placement/local-data/mobileLocalDataStore';
import { useInspectionDrawingTemplateLibrary } from '../useInspectionDrawingTemplateLibrary';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../../types';

vi.mock('../../../../api/client', () => ({
  listKioskInspectionDrawingTemplates: vi.fn(),
  getResolvedClientKey: () => 'client-key'
}));

const templateA: KioskInspectionDrawingTemplateSummaryDto = {
  id: 'template-a',
  fhincd: 'ABC-001',
  resourceCd: 'R001',
  processGroup: 'cutting',
  name: 'テンプレA',
  version: 1,
  isActive: true,
  selfInspectionMode: 'full',
  selfInspectionFixedCount: null,
  selfInspectionSampleSize: null,
  visualTemplateId: null,
  visualTemplate: null,
  siblingGroupId: null,
  siblingGroup: null,
  itemCount: 3,
  updatedAt: '2026-07-10T00:00:00.000Z'
};

const templateB: KioskInspectionDrawingTemplateSummaryDto = {
  ...templateA,
  id: 'template-b',
  fhincd: 'XYZ-002',
  resourceCd: 'R002',
  name: 'テンプレB'
};

const listTemplatesMock = vi.mocked(listKioskInspectionDrawingTemplates);

const waitForTemplateSearchDebounce = () => new Promise((resolve) => window.setTimeout(resolve, 430));

describe('useInspectionDrawingTemplateLibrary', () => {
  beforeEach(() => {
    listTemplatesMock.mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('loads templates with default filters on mount', async () => {
    renderHook(() => useInspectionDrawingTemplateLibrary());

    await waitFor(() => {
      expect(listTemplatesMock).toHaveBeenCalledWith({
        includeInactive: false,
        fhincd: undefined,
        visualName: undefined,
        digitQuery: undefined,
        processGroup: undefined,
        resourceCd: undefined
      });
    });
  });

  it('debounces text filters and reloads immediately for select filters', async () => {
    const { result } = renderHook(() => useInspectionDrawingTemplateLibrary());

    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(1));

    act(() => result.current.setFhincd('ABC'));
    await act(async () => {
      await waitForTemplateSearchDebounce();
    });
    expect(listTemplatesMock).toHaveBeenCalledTimes(2);
    expect(listTemplatesMock.mock.calls[1][0]).toMatchObject({ fhincd: 'ABC' });

    await act(async () => {
      result.current.setResourceCd('R002');
      await Promise.resolve();
    });
    expect(listTemplatesMock).toHaveBeenCalledTimes(3);
    expect(listTemplatesMock.mock.calls[2][0]).toMatchObject({ fhincd: 'ABC', resourceCd: 'R002' });
  });

  it('resets active filters and reloads default results', async () => {
    const { result } = renderHook(() => useInspectionDrawingTemplateLibrary());

    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      result.current.setVisualName('7161');
      result.current.setIncludeInactive(true);
      await Promise.resolve();
    });
    await act(async () => {
      await waitForTemplateSearchDebounce();
    });
    expect(listTemplatesMock).toHaveBeenCalledTimes(3);
    expect(result.current.hasActiveFilters).toBe(true);

    await act(async () => {
      result.current.resetFilters();
      await Promise.resolve();
    });
    expect(listTemplatesMock.mock.calls.at(-1)?.[0]).toEqual({
      includeInactive: false,
      fhincd: undefined,
      visualName: undefined,
      digitQuery: undefined,
      processGroup: undefined,
      resourceCd: undefined
    });
    expect(result.current.hasActiveFilters).toBe(false);
  });

  it('passes the shared menubar digit query and history flag to the server', async () => {
    const { result } = renderHook(() => useInspectionDrawingTemplateLibrary({ digitQuery: '7161' }));

    await waitFor(() =>
      expect(listTemplatesMock).toHaveBeenCalledWith(
        expect.objectContaining({ digitQuery: '7161', includeInactive: false })
      )
    );

    act(() => result.current.setIncludeInactive(true));
    await waitFor(() =>
      expect(listTemplatesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ digitQuery: '7161', includeInactive: true })
      )
    );
  });

  it('includes inactive templates while the inactive-item visibility mode is enabled', async () => {
    const { rerender } = renderHook(
      ({ showInactiveTemplates }) =>
        useInspectionDrawingTemplateLibrary({ digitQuery: '7161', showInactiveTemplates }),
      { initialProps: { showInactiveTemplates: false } }
    );

    await waitFor(() =>
      expect(listTemplatesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ digitQuery: '7161', includeInactive: false })
      )
    );

    rerender({ showInactiveTemplates: true });

    await waitFor(() =>
      expect(listTemplatesMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ digitQuery: '7161', includeInactive: true })
      )
    );
  });

  it('reloads the current filters without changing them', async () => {
    const { result } = renderHook(() => useInspectionDrawingTemplateLibrary());

    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(1));

    act(() => result.current.setProcessFilter('grinding'));
    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(2));

    act(() => result.current.reload());
    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(3));
    expect(listTemplatesMock.mock.calls[2][0]).toMatchObject({ processGroup: 'grinding' });
  });

  it('ignores stale responses that arrive after a newer request', async () => {
    const resolvers: Array<(value: KioskInspectionDrawingTemplateSummaryDto[]) => void> = [];
    listTemplatesMock.mockImplementation(
      () =>
        new Promise<KioskInspectionDrawingTemplateSummaryDto[]>((resolve) => {
          resolvers.push(resolve);
        })
    );
    const { result } = renderHook(() => useInspectionDrawingTemplateLibrary());

    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(1));

    act(() => result.current.setResourceCd('R002'));
    await waitFor(() => expect(listTemplatesMock).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolvers[1]([templateB]);
    });
    await waitFor(() => expect(result.current.templates).toEqual([templateB]));

    await act(async () => {
      resolvers[0]([templateA]);
    });
    expect(result.current.templates).toEqual([templateB]);
  });
});

describe('useInspectionDrawingTemplateLibrary (tablet)', () => {
  const store = new Map<string, unknown>();

  beforeEach(() => {
    resetMobileConnectivityForTests();
    store.clear();
    vi.spyOn(mobileLocalDataStore, 'readFeatureData').mockImplementation(async <T,>(key: string) => store.get(key) as T);
    vi.spyOn(mobileLocalDataStore, 'writeFeatureData').mockImplementation(async (key, value) => {
      store.set(key, value);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  const render = (processFilter: 'all' | 'grinding' = 'all') =>
    renderHook(() => useInspectionDrawingTemplateLibrary({ tablet: true, initialFilters: { processFilter } }));

  // 一度開いて返事を受け、端末に保存させる。
  const seed = async (list: KioskInspectionDrawingTemplateSummaryDto[], processFilter?: 'grinding') => {
    listTemplatesMock.mockResolvedValueOnce(list);
    const view = render(processFilter);
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    view.unmount();
  };

  const holdResponse = () => {
    let respond: (list: KioskInspectionDrawingTemplateSummaryDto[]) => void = () => undefined;
    listTemplatesMock.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    return async (list: KioskInspectionDrawingTemplateSummaryDto[]) => {
      await act(async () => respond(list));
    };
  };

  it('shows the stored list before the response and then replaces it', async () => {
    await seed([templateA]);
    const respond = holdResponse();
    const { result } = render();

    await waitFor(() => expect(result.current.templates).toEqual([templateA]));
    expect(result.current.loading).toBe(true);

    await respond([templateB]);
    await waitFor(() => expect(result.current.templates).toEqual([templateB]));
    expect(result.current.loading).toBe(false);
  });

  it('keeps the same reference when the response matches the stored list', async () => {
    await seed([templateA]);
    const respond = holdResponse();
    const { result } = render();
    await waitFor(() => expect(result.current.templates).toEqual([templateA]));
    const stored = result.current.templates;

    await respond([{ ...templateA }]);
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.templates).toBe(stored);
  });

  it('does not show a list stored for other conditions', async () => {
    await seed([templateA]);
    vi.mocked(mobileLocalDataStore.readFeatureData).mockClear();
    holdResponse();
    const { result } = render('grinding');

    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
    expect(mobileLocalDataStore.readFeatureData).toHaveBeenCalled();
    expect(result.current.templates).toEqual([]);
  });

  it('falls back to the list stored for the same conditions when the request fails', async () => {
    await seed([templateA]);
    await seed([templateB], 'grinding');
    listTemplatesMock.mockRejectedValueOnce(new Error('failed'));
    const { result } = render();

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.templates).toEqual([templateA]);
    expect(result.current.error).toBeNull();
  });

  it('does not store a response that arrives after the timeout', async () => {
    await seed([templateB]);
    const respond = holdResponse();
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false), { timeout: 5000 });
    const before = new Map(store);

    await respond([templateA]);
    expect(store).toEqual(before);
    expect(result.current.templates).toEqual([templateB]);
  }, 10_000);

  it.each(['failure', 'offline'])('narrows the stored full list to the current search (%s)', async (mode) => {
    await seed([templateA, templateB]);
    listTemplatesMock.mockResolvedValueOnce([templateA, templateB]).mockResolvedValueOnce([templateA]);
    const { result } = render();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.setFhincd('abc'));
    await waitFor(() => expect(result.current.templates).toEqual([templateA]));

    if (mode === 'offline') vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    else listTemplatesMock.mockRejectedValueOnce(new Error('failed'));
    act(() => result.current.setFhincd('xyz'));

    await waitFor(() => expect(result.current.templates).toEqual([templateB]));
    expect(result.current.error).toBeNull();
  });

  it('narrows the stored full list by process when only the full list is stored', async () => {
    const grinding = { ...templateB, processGroup: 'grinding' as const };
    await seed([templateA, grinding]);
    listTemplatesMock.mockRejectedValueOnce(new Error('failed'));
    const { result } = render('grinding');

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.templates).toEqual([grinding]);
  });

  it('shows the error and an empty list when nothing is stored', async () => {
    listTemplatesMock.mockRejectedValueOnce(new Error('failed'));
    const { result } = render();

    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(result.current.templates).toEqual([]);
  });
});
