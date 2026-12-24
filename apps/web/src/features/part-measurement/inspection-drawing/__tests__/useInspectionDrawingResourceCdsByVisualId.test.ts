import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { listKioskInspectionDrawingTemplates } from '../../../../api/client';
import { resetMobileConnectivityForTests } from '../../../mobile-placement/connectivity';
import { mobileLocalDataStore } from '../../../mobile-placement/local-data/mobileLocalDataStore';
import { useInspectionDrawingResourceCdsByVisualId } from '../useInspectionDrawingResourceCdsByVisualId';

import type { KioskInspectionDrawingTemplateSummaryDto } from '../../types';

vi.mock('../../../../api/client', () => ({
  listKioskInspectionDrawingTemplates: vi.fn(),
  getResolvedClientKey: () => 'client-key'
}));

const listTemplatesMock = vi.mocked(listKioskInspectionDrawingTemplates);

const templates = (resourceCd: string) => [
  { isActive: true, visualTemplateId: 'visual-1', resourceCd, processGroup: 'cutting', siblingGroup: null }
] as KioskInspectionDrawingTemplateSummaryDto[];

describe('useInspectionDrawingResourceCdsByVisualId (tablet)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('shows the stored marks before the response and then replaces them', async () => {
    resetMobileConnectivityForTests();
    const store = new Map<string, unknown>();
    vi.spyOn(mobileLocalDataStore, 'readFeatureData').mockImplementation(async <T,>(key: string) => store.get(key) as T);
    vi.spyOn(mobileLocalDataStore, 'writeFeatureData').mockImplementation(async (key, value) => {
      store.set(key, value);
    });
    const render = () => renderHook(() => useInspectionDrawingResourceCdsByVisualId(0, true));

    listTemplatesMock.mockResolvedValueOnce(templates('R001'));
    const first = render();
    await waitFor(() => expect(first.result.current.resourceCdsByVisualId).toEqual({ 'visual-1': ['R001'] }));
    first.unmount();

    let respond: (list: KioskInspectionDrawingTemplateSummaryDto[]) => void = () => undefined;
    listTemplatesMock.mockImplementationOnce(() => new Promise((resolve) => { respond = resolve; }));
    const { result } = render();
    await waitFor(() => expect(result.current.resourceCdsByVisualId).toEqual({ 'visual-1': ['R001'] }));

    await act(async () => respond(templates('R002')));
    await waitFor(() => expect(result.current.resourceCdsByVisualId).toEqual({ 'visual-1': ['R002'] }));
  });
});
