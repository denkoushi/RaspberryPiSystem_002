import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useCsvDashboardEditor } from './useCsvDashboardEditor';

import type { ReactNode } from 'react';

const mocks = vi.hoisted(() => ({ list: vi.fn(async () => [{ id: 'off', name: '停止中の表', enabled: false }]) }));
vi.mock('../../../api/client', () => ({ getCsvDashboards: mocks.list }));

describe('useCsvDashboardEditor', () => {
  it('lists disabled dashboards too, so that they can be enabled again', async () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useCsvDashboardEditor(), { wrapper });
    await waitFor(() => expect(result.current.dashboards).toHaveLength(1));
    expect(mocks.list).toHaveBeenCalledWith();
  });
});
