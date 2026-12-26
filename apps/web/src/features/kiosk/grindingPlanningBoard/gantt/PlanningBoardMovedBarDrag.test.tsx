import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { productionFixture } from '../__perf__/fixture';

import { PlanningBoardForwardGanttRow } from './PlanningBoardForwardGanttRow';
import { MovedBarContext, usePlanningBoardMovedBar } from './usePlanningBoardMovedBar';
import { usePlanningBoardDragPreview } from './usePlanningBoardSharedDrag';

import type { GanttBar } from './planningBoardGanttLayout';

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function drag(mode: 'flat' | 'folded' | 'empty' | 'other row' | 'split' | 'zero' | 'later') {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('PointerEvent', class extends MouseEvent { readonly pointerId = 1; });
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  const { items } = productionFixture(3, 2);
  const folded = mode === 'folded' || mode === 'other row';
  const resource = mode === 'other row' ? '300' : '301';
  const bar = (index: number, resource: string, start: number): GanttBar => ({
    item: { ...items[index]!, originalResourceCd: resource, specialDue: null }, resource, partKey: String(index),
    due: null, start, end: start + 1, segments: [{ start, end: start + 1 }],
    unknown: false, tone: 'planned', overlaps: [], flagged: false
  });
  const source = bar(1, '300', 1);
  if (mode === 'split') {
    source.segments!.push({ start: 3, end: 3.5 });
    source.end = 3.5;
  }
  const target = bar(2, resource, mode === 'zero' ? 0 : 5);
  const empty = mode === 'empty' || mode === 'other row';
  const own = mode === 'later' ? [source, bar(0, '300', 5)] : [source];
  const lanes = { current: [
    { resource: '300', rowKey: folded ? 'a' : undefined, bars: own },
    { resource, rowKey: folded ? 'b' : undefined, bars: empty ? [] : [target] },
    ...(mode === 'other row' ? [{ resource, rowKey: 'c', bars: [target] }] : [])
  ] };
  const enqueue = vi.fn(() => true);
  let undo!: () => void;
  function Board() {
    const moved = usePlanningBoardMovedBar(enqueue, { current: 1 });
    const drag = usePlanningBoardDragPreview();
    const register = () => { moved.enqueueWrite({ label: 'move', itemIds: [source.item.itemId], seibans: [],
      apply: display => display, save: async () => ({}) }); };
    undo = () => moved.undo(1, register);
    function row(key: string, label: string, bars: GanttBar[]) {
      return <PlanningBoardForwardGanttRow row={{ key, label, bars, connectors: [], detail: '', flagged: false }}
        foldedRowDisplay={folded ? { window: { key, day: 0, start: 0, end: 8, periods: [], working: false },
          ticks: { ticks: [], dates: [], weekends: [] } } : undefined}
        fillRowHeight={key === 'b' ? folded ? 248 : 168 : undefined}
        start={0} end={8} now={0} dayWidth={100} width={800} scale={2} hours={8}
        showResourceChips={false} chipsByPart={new Map()} placementByPart={new Map()}
        selectedItemIds={new Set()} disabled={false} dragDisabled={false} resourceView
        onShowQueue={vi.fn()} onLeaveQueue={vi.fn()} onCloseQueue={vi.fn()} onToggleItem={vi.fn()}
        canMoveResource={() => true} onResourceMove={register} onResourceReorder={register}
        lanes={lanes} laneResource={label} draggedItemId={null} selectionPreview={null}
        dragStore={drag.store} onDragPreview={drag.setPreview} focusedPartKey={null}
        chainPositions={new Map()} pieceRanges={new Map()} onFocusChain={vi.fn()} />;
    }
    return <MovedBarContext.Provider value={moved.place}><section data-testid="planning-board-gantt">
      <div data-gantt-lane="" data-resource-code="300">{row('a', '300', own)}</div>
      <div data-gantt-lane="" data-resource-code={resource}>
        {mode === 'flat' && row('first', resource, [])}
        {row('b', resource, lanes.current[1]!.bars)}
        {mode === 'other row' && row('c', resource, [target])}
      </div>
    </section></MovedBarContext.Provider>;
  }
  const view = render(<Board />);
  const lane = (key: string) => view.getByTestId('planning-forward-lane-' + key);
  const hit = lane(mode === 'later' ? 'a' : 'b').closest('[data-gantt-lane]')!;
  vi.spyOn(hit, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 800, 200));
  const originals = Array.from(lane('a').querySelectorAll<HTMLElement>(`[data-gantt-bar-item="${source.item.itemId}"]`));
  const grabbed = originals.at(-1)!;
  fireEvent.pointerDown(grabbed, { button: 0, clientX: 100, clientY: 10 });
  fireEvent.pointerMove(grabbed, { clientX: 20, clientY: 120 });
  fireEvent.pointerUp(grabbed, { clientX: 20, clientY: 120 });
  fireEvent.click(grabbed, { detail: 1 });
  expect(enqueue).toHaveBeenCalledTimes(empty ? 1 : 0);
  const copies = (key: string) => Array.from(lane(key).querySelectorAll<HTMLElement>('button[aria-hidden="true"]'));
  return { originals, copies, undo: () => {
    act(() => frames.splice(0).forEach(callback => callback(0)));
    act(() => { vi.advanceTimersByTime(0); });
    expect(enqueue).toHaveBeenCalledOnce();
    act(undo);
  } };
}

it.each(['flat', 'folded', 'zero'] as const)('shows the moved bar in the target row immediately (%s)', mode => {
  const { originals, copies } = drag(mode);
  expect(copies('b')).toHaveLength(1);
  expect(copies('b')[0]!.style).toMatchObject({ left: mode === 'zero' ? '0px' : '500px',
    top: mode === 'folded' ? '68px' : '22px', height: '140px' });
  expect(originals[0]!.style.visibility).toBe('hidden');
});

it.each(['empty', 'other row'] as const)('waits for layout when zero is a placeholder (%s)', mode => {
  const { originals, copies } = drag(mode);
  expect(copies('b')).toHaveLength(0);
  expect(originals[0]!.style.visibility).toBe('');
});

it('keeps segment offsets when dragging the second segment and restores both on undo', () => {
  const { originals, copies, undo } = drag('split');
  const positions = (key: string) => copies(key).map(node => [node.style.left, node.style.width]);
  expect(positions('b')).toEqual([['300px', '98px'], ['500px', '48px']]);
  expect(originals.map(node => node.style.visibility)).toEqual(['hidden', 'hidden']);
  undo();
  expect(positions('a')).toEqual([['100px', '98px'], ['300px', '48px']]);
});

it('closes the space it leaves when moved later in its own row', () => {
  const { copies } = drag('later');
  expect(copies('a').map(node => node.style.left)).toEqual(['402px']);
});
