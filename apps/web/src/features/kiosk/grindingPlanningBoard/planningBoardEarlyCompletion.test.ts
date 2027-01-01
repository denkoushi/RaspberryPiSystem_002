import { describe, expect, it } from 'vitest';

import { earlyCompletion, earlyHiddenBarStyle, NO_EARLY_COMPLETION, withEarlyCompletion } from './planningBoardEarlyCompletion';

import type { SeibanShelfColumn } from './gantt/planningBoardSeibanShelfData';

const item = (itemId: string, isCompleted = false) => ({ itemId, isCompleted });
const done = { isCompleted: true, completionSource: 'manual' as const }, undone = { isCompleted: false, completionSource: null };
const column = (...ids: string[]) => ({ parts: [{ units: [ids.map(id => ({ item: item(id) }))] }] }) as unknown as SeibanShelfColumn;

describe('earlyCompletion', () => {
  it('is the same empty map while nothing differs', () => {
    const board = { items: [item('a')], hidden: [] };
    expect(earlyCompletion(board, board)).toBe(NO_EARLY_COMPLETION);
    expect(earlyCompletion(board, { items: [item('a')], hidden: [] })).toBe(NO_EARLY_COMPLETION);
  });

  it('reports pieces whose state changed, including ones that moved to the hidden list', () => {
    const shown = { items: [item('a'), item('b', true)], hidden: [] };
    const live = { items: [item('b')], hidden: [{ itemId: 'a', isCompleted: true, completionSource: 'import' as const }] };
    expect(Object.fromEntries(earlyCompletion(shown, live))).toEqual({ a: { isCompleted: true, completionSource: 'import' }, b: { isCompleted: false } });
  });

  it('patches only the columns holding a changed piece', () => {
    const columns = [column('a', 'b'), column('c')];
    const next = withEarlyCompletion(columns, new Map([['a', done]]));
    expect(next[0]).not.toBe(columns[0]);
    expect(next[1]).toBe(columns[1]);
    expect(next[0]!.parts[0]!.units[0]!.map(tile => tile.item)).toEqual([
      { itemId: 'a', isCompleted: true, completionSource: 'manual' }, item('b')]);
    expect(withEarlyCompletion(columns, NO_EARLY_COMPLETION)).toBe(columns);
  });

  it('hides only bars of completed pieces that left the board, with safe ids', () => {
    const early = new Map([['gone', done], ['stays', done], ['undone', undone], ['x"]{}<', done]]);
    const style = earlyHiddenBarStyle(early, [item('stays', true), item('undone')])!;
    expect(style).toContain('[data-gantt-track] [data-gantt-bar-item="gone"]');
    expect(style).not.toContain('"stays"');
    expect(style).not.toContain('"undone"');
    expect(style).not.toContain('<');
    expect(style).toContain('x\\22 ');
    expect(earlyHiddenBarStyle(new Map([['stays', done]]), [item('stays', true)])).toBeNull();
    expect(earlyHiddenBarStyle(NO_EARLY_COMPLETION, [])).toBeNull();
  });
});
