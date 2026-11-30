import { act, renderHook } from '@testing-library/react';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { usePlanningBoardWriteQueue } from './usePlanningBoardWriteQueue';

import type { PlanningBoardWrite, PlanningBoardWriteResult } from './usePlanningBoardWriteQueue';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const itemIds = ['a', 'b', 'c'];
const items = itemIds.map((itemId) => ({ itemId, itemRevision: `${itemId}-0`, version: 0, fseiban: itemId,
  effectiveResourceCd: '305', alternateRank: null, specialDue: null, machineName: null } as unknown as GrindingPlanningBoardItem));
type Spec = { ids: string[]; order: boolean; ok: boolean };
const specs = fc.array(fc.record({ ids: fc.subarray(itemIds), order: fc.boolean(), ok: fc.boolean() }), { minLength: 1, maxLength: 8 });
const overlaps = (a: Spec, b: Spec) => (a.order && b.order) || a.ids.some((id) => b.ids.includes(id));

/** Independent model: send in acceptance order; a failure cancels later writes that overlap it or an already cancelled one. */
function model(list: Spec[]) {
  const outcome: ('saved' | 'failed')[] = [];
  const sent: number[] = [];
  let queue = list.map((_, index) => index);
  while (queue.length) {
    const index = queue.shift()!;
    sent.push(index);
    outcome[index] = list[index]!.ok ? 'saved' : 'failed';
    if (list[index]!.ok) continue;
    const cancelled = [index];
    queue = queue.filter((later) => {
      if (!cancelled.some((prior) => overlaps(list[prior]!, list[later]!))) return true;
      cancelled.push(later);
      outcome[later] = 'failed';
      return false;
    });
  }
  return { outcome, sent };
}

async function run(list: Spec[]) {
  const calls = { saved: list.map(() => 0), failed: list.map(() => 0), discarded: list.map(() => 0) };
  const sent: number[] = [];
  const seen: { index: number; versions: number[] }[] = [];
  const pending: { settle: () => void }[] = [];
  let inflight = 0, overlapped = false;
  const hook = renderHook(() => usePlanningBoardWriteQueue({ scope: 'property', items, order: itemIds, sourceRevision: 'board-0',
    refresh: async () => ({ isError: false }), onStart: () => {}, onSuccess: () => {}, onError: () => {} }));
  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  try {
    list.forEach((spec, index) => {
      const write: PlanningBoardWrite = { label: 'w', quiet: true, itemIds: spec.ids, seibans: spec.ids, order: spec.order,
        apply: (display) => display,
        save: (context) => {
          if (++inflight > 1) overlapped = true;
          sent.push(index);
          seen.push({ index, versions: items.map((item) => context.item(item).version) });
          return new Promise<PlanningBoardWriteResult>((resolve, reject) => pending.push({ settle: () => {
            inflight--;
            if (!spec.ok) return reject(new Error(`w${index}`));
            resolve({ sourceRevision: 'board-0', items: spec.ids.map((id) => ({ ...items.find((item) => item.itemId === id)!, version: index + 1, itemRevision: `${id}-${index + 1}` })) });
          } }));
        },
        onSaved: () => { calls.saved[index]!++; }, onFailed: () => { calls.failed[index]!++; }, onDiscarded: () => { calls.discarded[index]!++; } };
      act(() => { expect(hook.result.current.enqueue(write)).toBe(true); });
    });
    let settled = 0;
    while (settled < pending.length) { await act(async () => { pending[settled++]!.settle(); }); await flush(); }
    await flush();
    return { calls, sent, seen, overlapped, finalVersions: hook.result.current.items.map((item) => item.version), pending: hook.result.current.pending };
  } finally { hook.unmount(); }
}

describe('usePlanningBoardWriteQueue properties', () => {
  it('reports every accepted write exactly once, cancels only overlapping writes after a failure and sends the rest in order, one at a time', async () => {
    await fc.assert(fc.asyncProperty(specs, async (list) => {
      const expected = model(list);
      const actual = await run(list);
      expect(actual.sent).toEqual(expected.sent);
      expect(actual.overlapped).toBe(false);
      list.forEach((_, index) => {
        expect(actual.calls.saved[index]! + actual.calls.failed[index]! + actual.calls.discarded[index]!).toBe(1);
        expect(actual.calls.discarded[index]).toBe(0);
        expect(actual.calls[expected.outcome[index] === 'saved' ? 'saved' : 'failed'][index]).toBe(1);
      });
      expect(actual.pending).toBe(false);
    }), { numRuns: 100 });
  });

  it('never shows a confirmed version older than the last acknowledged one', async () => {
    await fc.assert(fc.asyncProperty(specs, async (list) => {
      const expected = model(list);
      const actual = await run(list);
      const lastSaved = (before: number) => itemIds.map((id) => {
        const wrote = expected.sent.filter((index) => index < before && list[index]!.ok && list[index]!.ids.includes(id));
        return wrote.length ? wrote[wrote.length - 1]! + 1 : 0;
      });
      for (const { index, versions } of actual.seen) expect(versions).toEqual(lastSaved(index));
      expect(actual.finalVersions).toEqual(lastSaved(list.length));
    }), { numRuns: 100 });
  });
});
