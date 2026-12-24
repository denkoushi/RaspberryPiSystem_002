import { describe, expect, it } from 'vitest';

import { rankedOverrideMark, resourceRestore, resourceRestoreRequest, withExpectedMount } from './planningBoardPageModel';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

describe('withExpectedMount', () => {
  const base = { itemId: 'a', itemRevision: 'r' };
  it('carries the mount the user saw on a move or a removal', () => {
    expect(withExpectedMount({ ...base, resourceCd: '581' }, { mountedResourceCd: '305' })).toMatchObject({ expectedMountedResourceCd: '305' });
    expect(withExpectedMount({ ...base, resourceCd: null }, { effectiveResourceCd: '581', originalResourceCd: '305' })).toMatchObject({ expectedMountedResourceCd: null });
    expect(withExpectedMount({ ...base, entered: false }, { mountedResourceCd: null })).toMatchObject({ expectedMountedResourceCd: null });
  });
  it('does not attach it when the resource stays the same, and keeps an expectation already chosen', () => {
    const seen = { mountedResourceCd: '305', effectiveResourceCd: '305', originalResourceCd: '305' };
    const same = { ...base, resourceCd: '305' }, back = { ...base, resourceCd: null }, chosen = { ...base, resourceCd: '581', expectedMountedResourceCd: null };
    expect(withExpectedMount(same, seen)).toBe(same);
    expect(withExpectedMount(back, seen)).toBe(back);
    expect(withExpectedMount(chosen, seen)).toBe(chosen);
  });
  it('leaves due, pin, entered:true and explicit mount requests unchanged', () => {
    for (const request of [{ ...base, due: { kind: 'restore' as const } }, { ...base, orderPinned: true }, { ...base, entered: true },
      { ...base, resourceCd: '581', mountedResourceCd: null }]) {
      expect(withExpectedMount(request, { mountedResourceCd: '305' })).toBe(request);
    }
  });
});

describe('restoring a move out of a lane too long to resend', () => {
  const item = { itemId: 'a', itemRevision: 'r', version: 3, alternateRank: 6 } as GrindingPlanningBoardItem;
  const unranked = { ...item, alternateRank: null };
  it('records the rank only where the API accepts one, and leaves shorter lanes as they were', () => {
    expect(resourceRestore(item, '021', 2001, 'cutting')).toEqual({ itemId: 'a', resourceCd: '021', alternateRank: 6 });
    expect(resourceRestore(unranked, '021', 2001, 'cutting')).toEqual({ itemId: 'a', resourceCd: '021', alternateRank: null });
    expect(resourceRestore(unranked, '305', 2001, 'grinding')).toEqual({ itemId: 'a', resourceCd: '305', alternateRank: null });
    expect(resourceRestore(item, '305', 2001, 'grinding')).toEqual({ itemId: 'a', resourceCd: '305' });
    expect(resourceRestore(item, '021', 2000, 'cutting')).toEqual({ itemId: 'a', resourceCd: '021' });
  });
  it('sends and marks a rank only when there is one', () => {
    const ranked = resourceRestoreRequest({ itemId: 'a', resourceCd: '021', alternateRank: 6 }, item);
    const plain = resourceRestoreRequest({ itemId: 'a', resourceCd: '021', alternateRank: null }, item);
    expect(ranked).toEqual({ itemId: 'a', itemRevision: 'r', overrideVersion: 3, resourceCd: '021', alternateRank: 6 });
    expect(plain).toEqual({ itemId: 'a', itemRevision: 'r', overrideVersion: 3, resourceCd: '021' });
    expect(rankedOverrideMark([ranked])).toEqual({ entryOrder: true, movedIds: ['a'] });
    expect(rankedOverrideMark([plain])).toEqual({});
  });
});
