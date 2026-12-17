import { expect, it, vi } from 'vitest';

import { captureJigPhoto, getJigFrame, saveJigType } from '../../api/domains/jig-placement';
import { api } from '../../api/http';

vi.mock('../../api/http', () => ({ api: { get: vi.fn(), post: vi.fn(), put: vi.fn() } }));

it('台帳の編集・無効化ではIDと日時を本文から除く', async () => {
  const input = { code: 'V', name: 'バイス', enabled: false };
  const row = { ...input, id: 't', createdAt: '2026-12-16', updatedAt: '2026-12-17' };
  await saveJigType(row);
  expect(api.put).toHaveBeenCalledWith('/jig-placement/admin/types/t', input);
});

it('X-Jig-Corners の座標を枠ごとに1万で割る', async () => {
  vi.mocked(api.get).mockResolvedValue({ headers: {
    'x-jig-corners': '[[-123,0,5000,0,5000,10000,-123,10000],[1,2,3,4,5,6,7,8]]',
  } });
  const frame = await getJigFrame('3105', new AbortController().signal);
  expect(frame.corners).toEqual([[-0.0123, 0, 0.5, 0, 0.5, 1, -0.0123, 1],
    [0.0001, 0.0002, 0.0003, 0.0004, 0.0005, 0.0006, 0.0007, 0.0008]]);
});

it('撮影ヘッダーから読めたマークの位置を取り出す', async () => {
  vi.mocked(api.post).mockResolvedValue({ headers: { 'x-jig-markers': '[[0.1,0.2]]' } });
  const photo = await captureJigPhoto({ resourceCd: '3105', fhincd: 'A', palletNo: 1 }, 'X');
  expect(photo.markers).toEqual([[0.1, 0.2]]);
});
