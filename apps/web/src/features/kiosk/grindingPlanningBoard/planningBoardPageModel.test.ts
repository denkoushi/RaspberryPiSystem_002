import { describe, expect, it } from 'vitest';

import { withExpectedMount } from './planningBoardPageModel';

describe('withExpectedMount', () => {
  const base = { itemId: 'a', itemRevision: 'r' };
  it('carries the mount the user saw on a move or a removal', () => {
    expect(withExpectedMount({ ...base, resourceCd: '581' }, { mountedResourceCd: '305' })).toMatchObject({ expectedMountedResourceCd: '305' });
    expect(withExpectedMount({ ...base, resourceCd: null }, {})).toMatchObject({ expectedMountedResourceCd: null });
    expect(withExpectedMount({ ...base, entered: false }, { mountedResourceCd: null })).toMatchObject({ expectedMountedResourceCd: null });
  });
  it('leaves due, pin, entered:true and explicit mount requests unchanged', () => {
    for (const request of [{ ...base, due: { kind: 'restore' as const } }, { ...base, orderPinned: true }, { ...base, entered: true },
      { ...base, resourceCd: '581', mountedResourceCd: null }]) {
      expect(withExpectedMount(request, { mountedResourceCd: '305' })).toBe(request);
    }
  });
});
