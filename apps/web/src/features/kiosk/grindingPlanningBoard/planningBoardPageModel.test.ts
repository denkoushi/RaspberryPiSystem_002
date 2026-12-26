import { describe, expect, it } from 'vitest';

import { applyOptimisticOverride, resourceRestore, resourceRestoreRequest, withExpectedMount } from './planningBoardPageModel';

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

describe('restoring a move', () => {
  it('keeps the display place through later edits until one of them gives or clears a rank', () => {
    const ref = { itemId: 'a', itemRevision: 'r' };
    const away = { ...ref, version: 3, alternateRank: 6, originalResourceCd: '021', effectiveResourceCd: '022', effectiveDueDate: '2026-12-01' } as GrindingPlanningBoardItem;
    const returned = applyOptimisticOverride(away, { ...ref, resourceCd: '021' }, 20.5);
    const marked = applyOptimisticOverride(returned, { ...ref, specialDue: 'today' });
    const cleared = applyOptimisticOverride(marked, { ...ref, specialDue: null });
    for (const item of [returned, marked, cleared]) expect(item).toMatchObject({ alternateRank: null, displayRank: 20.5 });
    expect(applyOptimisticOverride(returned, { ...ref, alternateRank: 3 })).toMatchObject({ alternateRank: 3, displayRank: undefined });
    expect(applyOptimisticOverride(returned, { ...ref, due: { kind: 'date', date: '2026-12-09' } })).toMatchObject({ alternateRank: null, displayRank: undefined });
    expect(applyOptimisticOverride(returned, { ...ref, resourceCd: '022' })).toMatchObject({ alternateRank: null, displayRank: undefined });
  });
  const item = { itemId: 'a', itemRevision: 'r', version: 3, alternateRank: 6 } as GrindingPlanningBoardItem;
  it('keeps the anchor independently of whether the lane can be resent', () => {
    for (const skip of [true, false]) {
      const restore = resourceRestore(item, '021', skip, { before: 'hidden', after: null, sequence: 0 });
      expect(!!restore.skipBulk).toBe(skip);
      expect(resourceRestoreRequest(restore, item)).toEqual({ itemId: 'a', itemRevision: 'r', overrideVersion: 3, resourceCd: '021', restorePosition: { before: 'hidden', after: null, sequence: 0 } });
    }
  });
  it('does not infer a position without a response', () => {
    const restore = resourceRestore({ ...item, alternateRank: null }, '305');
    expect(resourceRestoreRequest(restore, item)).toHaveProperty('restorePosition', undefined);
  });
});
