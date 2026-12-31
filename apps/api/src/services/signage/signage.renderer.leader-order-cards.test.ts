import { afterEach, describe, expect, it, vi } from 'vitest';

import * as cards from './leader-order-cards/leader-order-cards-data.service.js';
import * as raster from './raster/raster.js';
import { SignageRenderer } from './signage.renderer.js';

describe('SignageRenderer leader order cards', () => {
  afterEach(() => vi.restoreAllMocks());

  it('2ページ目では正規化・重複除去後の2ページ目の資源だけを読む', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const build = vi.spyOn(cards, 'buildLeaderOrderCardViewModels').mockResolvedValue([]);
    vi.spyOn(raster, 'drawRaster').mockResolvedValue(Buffer.from('image'));
    const renderer = new SignageRenderer({} as never);
    const render = () => renderer['renderKioskLeaderOrderCardsFull']('SignageTest', ['A', ' a ', 'B', ' c '], 5, 2);

    await render();
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ deviceScopeKey: 'SignageTest', resourceCds: ['A', 'B'] }));
    build.mockClear();
    now.mockReturnValue(6000);
    await render();
    expect(build).toHaveBeenCalledOnce();
    expect(build).toHaveBeenCalledWith(expect.objectContaining({ deviceScopeKey: 'SignageTest', resourceCds: ['C'] }));
  });
});
