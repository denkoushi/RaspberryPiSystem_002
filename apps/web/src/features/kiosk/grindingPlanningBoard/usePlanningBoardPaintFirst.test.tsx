import { act, renderHook } from '@testing-library/react';
import { type useDeferredValue, type useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { beginForwardDropCache, endForwardDropCache } from './gantt/planningBoardForwardDrop';
import { usePlanningBoardPaintFirst } from './usePlanningBoardPaintFirst';

type Input = { scope: string; value: number };

// `stalled` keeps the deferred render from finishing, as when input keeps arriving.
const deferral = vi.hoisted(() => ({ stalled: false }));
vi.mock('react', async (original) => {
  const react = await original<{ useDeferredValue: typeof useDeferredValue; useState: typeof useState }>();
  return { ...react, useDeferredValue: <T,>(value: T) => {
    const deferred = react.useDeferredValue(value);
    const [first] = react.useState(value);
    return deferral.stalled ? first : deferred;
  } };
});

function setup() {
  const drawn: { live: number; shown: number; settled: boolean }[] = [];
  const hook = renderHook((input: Input) => {
    const paint = usePlanningBoardPaintFirst(input);
    drawn.push({ live: paint.live.value, shown: paint.shown.value, settled: paint.settled });
    return paint;
  }, { initialProps: { scope: 'a', value: 1 } });
  drawn.length = 0;
  return { ...hook, drawn };
}

afterEach(() => { document.body.innerHTML = ''; deferral.stalled = false; });

describe('usePlanningBoardPaintFirst', () => {
  it('draws the previous state first and then catches up', () => {
    const { result, rerender, drawn } = setup();
    rerender({ scope: 'a', value: 2 });
    expect(drawn[0]).toEqual({ live: 2, shown: 1, settled: false });
    expect(drawn.at(-1)).toEqual({ live: 2, shown: 2, settled: true });
    expect(result.current.shown).toBe(result.current.live);
  });

  it('keeps the same object while no field changes', () => {
    const { result, rerender } = setup();
    const before = result.current.live;
    rerender({ scope: 'a', value: 1 });
    expect(result.current.live).toBe(before);
  });

  it('never holds back a change of scope', () => {
    const { rerender, drawn } = setup();
    rerender({ scope: 'b', value: 2 });
    expect(drawn[0]).toEqual({ live: 2, shown: 2, settled: true });
    expect(drawn.every(draw => draw.shown === 2)).toBe(true);
  });

  it('settles synchronously when asked while behind', () => {
    deferral.stalled = true;
    const { result, rerender } = setup();
    rerender({ scope: 'a', value: 2 });
    expect(result.current.shown.value).toBe(1);
    let inside: number | undefined;
    act(() => { result.current.settle(); inside = result.current.shown.value; });
    expect(inside).toBe(2);
    expect(result.current.settled).toBe(true);
  });

  it('draws the latest state when a drag starts', () => {
    deferral.stalled = true;
    const { result, rerender } = setup();
    rerender({ scope: 'a', value: 2 });
    expect(result.current.settled).toBe(false);
    act(() => beginForwardDropCache());
    expect(result.current.shown.value).toBe(2);
    act(() => endForwardDropCache());
  });

  it('never returns to an older version after settling', () => {
    deferral.stalled = true;
    const { result, rerender } = setup();
    rerender({ scope: 'a', value: 2 });
    act(() => result.current.settle());
    rerender({ scope: 'a', value: 3 });
    expect(result.current.shown.value).toBe(2);
    act(() => result.current.settle());
    rerender({ scope: 'a', value: 4 });
    expect(result.current.shown.value).toBe(3);
  });

  it('never goes back through successive deferred changes', () => {
    const { result, rerender, drawn } = setup();
    for (let value = 2; value <= 6; value++) rerender({ scope: 'a', value });
    expect(drawn.map(draw => draw.shown)).toEqual(drawn.map(draw => draw.shown).sort((a, b) => a - b));
    expect(result.current.shown.value).toBe(6);
  });

  it('draws at once while the quantity popup is open', () => {
    const { rerender, drawn } = setup();
    const popup = document.body.appendChild(document.createElement('div'));
    popup.setAttribute('data-planning-board-piece-dialog', '');
    rerender({ scope: 'a', value: 2 });
    expect(drawn[0]).toEqual({ live: 2, shown: 2, settled: true });
  });
});
