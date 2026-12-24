import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlanningBoardOffline } from './offline/planningBoardOfflineContext';
import { usePlanningBoardChecks } from './usePlanningBoardChecks';

import type { PlanningBoardWrite } from './usePlanningBoardWriteQueue';

vi.mock('./offline/planningBoardOfflineContext', () => ({ usePlanningBoardOffline: vi.fn() }));

let writes: PlanningBoardWrite[];
let readOnly: () => void;
const enqueue = vi.fn<(write: PlanningBoardWrite) => boolean>();
const onChecked = vi.fn();
const board = (local: boolean) => {
  const gate = { subscribeReadOnly: (listener: () => void) => { readOnly = listener; return () => undefined; } };
  vi.mocked(usePlanningBoardOffline).mockReturnValue({ gate, localOperationEnabled: local } as unknown as ReturnType<typeof usePlanningBoardOffline>);
  return renderHook((props: { unchecked: string[]; scope?: string }) => usePlanningBoardChecks({
    scope: props.scope ?? 'cutting', process: 'cutting', sourceRevision: 'v1', registeredFseibans: ['A', 'B', 'C'],
    uncheckedFseibans: props.unchecked, saveChecks: vi.fn(), onChecked, enqueue
  }), { initialProps: { unchecked: [] as string[] } });
};
/** Each write as the seibans it was made from and the seibans it leaves unchecked. */
const edits = () => writes.map(({ localRequest }) => {
  if (localRequest?.operationType !== 'seiban-checks') throw new Error();
  return [localRequest.payload.expectedUncheckedFseibans, localRequest.payload.uncheckedFseibans];
});
const saved = (index: number) => act(() => { writes[index]!.onSaved?.({}, new Map()); });

beforeEach(() => {
  writes = []; onChecked.mockReset();
  enqueue.mockReset().mockImplementation(write => { writes.push(write); return true; });
});

describe.each([true, false])('checks pressed before the board is drawn again (local operation: %s)', local => {
  it('returns a seiban pressed twice', () => {
    const { result } = board(local);
    act(() => { result.current.toggle('A'); result.current.toggle('A'); });
    expect(edits()).toEqual([[[], ['A']], [['A'], []]]);
  });

  it('keeps different seibans apart and clears the rest', () => {
    const { result } = board(local);
    act(() => { result.current.toggle('B'); result.current.toggle('A'); result.current.clear(['C']); });
    expect(edits()).toEqual([[[], ['B']], [['B'], ['B', 'A']], [['B', 'A'], ['A', 'B', 'C']]]);
  });

  it('starts from the drawn checks after a refused edit', () => {
    const { result } = board(local);
    enqueue.mockReturnValueOnce(false);
    act(() => { result.current.toggle('A'); result.current.toggle('A'); });
    expect(edits()).toEqual([[[], ['A']]]);
  });
});

it('keeps unsaved presses while the board draws only the first of them', () => {
  const { result, rerender } = board(true);
  act(() => { result.current.toggle('A'); result.current.toggle('B'); });
  rerender({ unchecked: ['A'] }); saved(0);
  act(() => result.current.toggle('B'));
  expect(edits()[2]).toEqual([['A', 'B'], ['A']]);
});

it('follows the board after the queue reports a failure and refuses the edit', () => {
  const { result, rerender } = board(true);
  enqueue.mockImplementationOnce(write => { write.onFailed?.(new Error()); return false; });
  act(() => result.current.toggle('A'));
  rerender({ unchecked: ['A'] });
  act(() => result.current.toggle('A'));
  expect(edits()).toEqual([[['A'], []]]);
});

it('follows the board again once every press is saved', () => {
  const { result, rerender } = board(true);
  act(() => result.current.toggle('A'));
  rerender({ unchecked: ['A'] }); saved(0);
  rerender({ unchecked: ['A', 'C'] });
  act(() => result.current.toggle('A'));
  expect(edits()[1]).toEqual([['A', 'C'], ['C']]);
  saved(1);
  expect(onChecked).toHaveBeenCalledExactlyOnceWith(['A']);
});

it.each(['a failed save', 'a read-only board', 'another scope'])('returns to the drawn checks after %s', reason => {
  const { result, rerender } = board(true);
  act(() => result.current.toggle('A'));
  if (reason === 'a failed save') act(() => writes[0]!.onFailed?.(new Error()));
  else if (reason === 'a read-only board') act(() => readOnly());
  else rerender({ unchecked: [], scope: 'grinding' });
  act(() => result.current.toggle('A'));
  expect(edits()[1]).toEqual([[], ['A']]);
});
