import { expect, it, vi } from 'vitest';

import { saveJigType } from '../../api/domains/jig-placement';
import { api } from '../../api/http';

vi.mock('../../api/http', () => ({ api: { put: vi.fn() } }));

it('台帳の編集・無効化ではIDと日時を本文から除く', async () => {
  const input = { code: 'V', name: 'バイス', enabled: false };
  const row = { ...input, id: 't', createdAt: '2026-12-16', updatedAt: '2026-12-17' };
  await saveJigType(row);
  expect(api.put).toHaveBeenCalledWith('/jig-placement/admin/types/t', input);
});
