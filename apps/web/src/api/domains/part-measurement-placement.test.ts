import { describe, expect, it, vi } from 'vitest';

import { api } from '../http';

import { getInspectionDrawingPlacementProposals, postInspectionDrawingPlacementDecisions } from './part-measurement-placement';

vi.mock('../http', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

describe('getInspectionDrawingPlacementProposals', () => {
  it.each(['cutting', 'grinding'] as const)('sends %s as a query parameter', async (processGroup) => {
    const data = { status: 'no-sibling', sourceDrawingName: null, proposals: [], unplaced: [] };
    vi.mocked(api.get).mockResolvedValue({ data });
    expect(await getInspectionDrawingPlacementProposals('visual', processGroup, 'client-key')).toEqual(data);
    expect(api.get).toHaveBeenLastCalledWith('/part-measurement/visual-templates/visual/placement-proposals', {
      params: { processGroup }, headers: { 'x-client-key': 'client-key' }
    });
  });
});

describe('postInspectionDrawingPlacementDecisions', () => {
  // {"rejectedIds":[""]} is 20 characters.
  it.each([[59_999, true], [60_000, false]])('sends a %i character body with keepalive %s', async (length, keepalive) => {
    vi.mocked(api.post).mockResolvedValue({ data: { updated: 1 } });
    const body = { rejectedIds: ['x'.repeat(length - 20)] };
    expect(JSON.stringify(body)).toHaveLength(length);
    await postInspectionDrawingPlacementDecisions('visual', body, 'client-key');
    expect(api.post).toHaveBeenLastCalledWith('/part-measurement/visual-templates/visual/placement-proposals/decisions', body, {
      headers: { 'x-client-key': 'client-key' }, adapter: 'fetch', fetchOptions: { keepalive }
    });
  });
});
