import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createRef, forwardRef, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DScheduleMinutesContext } from '../../productionSchedule/DScheduleMinutesContext';
import { PlanningBoardCompletionBlockedContext } from '../planningBoardCompletionBlocked';
import { PlanningBoardNonconformitiesContext } from '../planningBoardNonconformities';
import { PlanningBoardPiecesContext, usePlanningBoardPieceActions } from '../PlanningBoardPiecePopover';
import { buildPlanningBoardPlacementByPart } from '../planningBoardProcessChipData';
import { PlanningBoardPlacementContext, PlanningBoardProcessChipsContext } from '../planningBoardProcessChips';
import { FILL_HEIGHT_STORAGE_KEY, usePersistedPlanningBoardFillHeight } from '../usePersistedPlanningBoardFillHeight';

import { PlanningBoardChainLinks } from './PlanningBoardChainLinks';
import { PlanningBoardChainStrip } from './PlanningBoardChainStrip';
import { GANTT_FILL_MAX_TEXT_SCALE } from './PlanningBoardForwardGanttRow';
import { forwardQueueWindow } from './planningBoardForwardQueue';
import { PlanningBoardForwardQueuePopover } from './PlanningBoardForwardQueuePopover';
import { PlanningBoardGanttDisplay } from './PlanningBoardGanttDisplay';
import { buildPlanningBoardGanttLayout, nextWorkingStart, planningBoardPartKey, workingPeriods } from './planningBoardGanttLayout';
import { GANTT_IMPORT_HATCH } from './PlanningBoardGanttRow';
import { PlanningBoardGanttView as ControlledPlanningBoardGanttView } from './PlanningBoardGanttView';
import { setPlanningBoardMinutesFailure } from './planningBoardMinutesFailures';
import { placeMissingHoursMarks } from './planningBoardMissingHoursMarks';
import { pieceNotchClipPath } from './planningBoardPieceNotch';
import { buildSingleResourceWindows } from './planningBoardSingleResourceWindows';
import { CHAIN_VIEW_STORAGE_KEY } from './usePersistedPlanningBoardChainView';
import { RESOURCE_CHIPS_STORAGE_KEY } from './usePersistedPlanningBoardResourceChips';

import type { ForwardQueueHandle } from './PlanningBoardForwardQueuePopover';
import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

vi.mock('../../../../api/hooks/production-schedule/grinding-planning-board-mutations', () => ({
  useConfigureKioskSessakuPieceOps: () => ({ mutateAsync: vi.fn().mockResolvedValue({}), isPending: false })
}));
const uptimeQuery = vi.hoisted(() => vi.fn((): { data: { resources: Array<{ resourceCd: string; medianRunSeconds: number }> } | undefined } => ({ data: undefined })));
vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: uptimeQuery }));

// Exercise the controlled view with the same state ownership as the page.
const PlanningBoardGanttView = forwardRef<import('./PlanningBoardGanttView').PlanningBoardGanttHandle,
  Omit<React.ComponentPropsWithoutRef<typeof ControlledPlanningBoardGanttView>, 'focusedSeiban' | 'onFocusedSeibanChange'>>(
  function TestGanttView(props, ref) {
    const [focusedSeiban, setFocusedSeiban] = useState<string | null>(null);
    return <ControlledPlanningBoardGanttView {...props} ref={ref} focusedSeiban={focusedSeiban} onFocusedSeibanChange={setFocusedSeiban} />;
  }
);

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  constructor(type: string, init: MouseEventInit & { pointerId?: number; pointerType?: string } = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
  }
}
const item = (overrides: Partial<GrindingPlanningBoardItem> = {}): GrindingPlanningBoardItem => ({
  itemId: 'a', kind: 'row', itemRevision: 'r1', version: 1, sourceRowId: 'a',
  fseiban: '26-1001', fhincd: 'P1', fhinmei: '部品', machineName: '機種', productNo: '1', processOrder: '10',
  originalResourceCd: '305', effectiveResourceCd: null, originalDueDate: '2026-10-16', effectiveDueDate: null,
  originalRank: null, alternateRank: null, plannedQuantity: 1, requiredMinutes: 480, lslhSurface: false, requiredMinutesKnown: true,
  isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }, ...overrides
});
function props(items: GrindingPlanningBoardItem[] = [item()]) {
  const capacity = { dailyHoursByResource: {}, capacityPending: false, capacityError: false, onCapacityChange: vi.fn(), onBreaksChange: vi.fn() };
  return {
    layout: buildPlanningBoardGanttLayout({ items, allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'],
      dailyHoursByResource: {}, today: '2026-10-14', scale: 14 }),
    scale: 14, capacity, onCapacityChange: capacity.onCapacityChange, onBreaksChange: capacity.onBreaksChange, resourceNameMap: {},
    onToggleItem: vi.fn(), onDueDrop: vi.fn(), disabled: false, dragDisabled: false,
    selectedItemIds: new Set<string>(), resourceView: true
  };
}
function enableResourceChips() {
  localStorage.setItem(RESOURCE_CHIPS_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, enabled: true }));
}

afterEach(() => { localStorage.removeItem(RESOURCE_CHIPS_STORAGE_KEY); });

function hoverBarAndWaitForQueue(bar: HTMLElement) {
  if (!vi.isFakeTimers()) vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  fireEvent.pointerEnter(bar, { pointerType: 'mouse' });
  act(() => vi.advanceTimersByTime(2000));
}

describe('pieceNotchClipPath', () => {
  it.each([[true, true], [true, false], [false, true], [false, false]])('marks only requested ends (left=%s, right=%s)', (left, right) => {
    const clipPath = pieceNotchClipPath({ left, right });
    if (!left && !right) {
      expect(clipPath).toBeUndefined();
      return;
    }
    expect(clipPath).toContain('polygon(evenodd,');
    expect(clipPath).toContain('-12px -12px,calc(100% + 12px) -12px');
    expect(clipPath?.includes(',6px 50%')).toBe(left);
    expect(clipPath?.includes('calc(100% - 6px) 50%')).toBe(right);
  });
});

describe('PlanningBoardGanttView', () => {
  beforeEach(() => {
    uptimeQuery.mockReturnValue({ data: undefined });
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => {
      const lane = document.querySelector('[data-gantt-lane-resource="305"]');
      return lane ? [lane] : [];
    }) });
  });
  afterEach(() => { Reflect.deleteProperty(document, 'elementsFromPoint'); vi.unstubAllGlobals(); vi.useRealTimers(); });
  it.each(['backward', 'forward'] as const)('keeps overdue LSLH stars until completion in %s mode', (mode) => {
    const items = [item({ lslhSurface: true, requiredMinutes: 1 }),
      item({ itemId: 'b', processOrder: '20', lslhSurface: true }),
      item({ itemId: 'paint', fhincd: 'P3', fseiban: 'PAINT' }),
      item({ itemId: 'current', fhincd: 'P4', fseiban: 'CURRENT', lslhSurface: true })];
    const extras = (fseiban: string, dates: string[]) => ({ fseiban, outsourceMarks: [], memo: null,
      surfaceSendOutDates: dates.map((date) => ({ date, note: null })) });
    const rows = new Map([
      ['26-1001', extras('26-1001', ['2026-10-13', '2026-10-11', '2026-10-13', '2026-10-14', '2026-10-15'])],
      ['PAINT', extras('PAINT', ['2026-10-10'])],
      ['CURRENT', extras('CURRENT', ['2026-10-14', '2026-10-15'])]
    ]);
    const draw = (visible: GrindingPlanningBoardItem[]) => <DScheduleMinutesContext.Provider value={{ dueSource: 'excel', rows }}>
      <PlanningBoardGanttView {...props(visible)} layout={buildPlanningBoardGanttLayout({ items: visible, mode,
        allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'], dailyHoursByResource: {},
        today: '2026-10-14', now: new Date('2026-10-14T01:00:00Z'), scale: 2 })} />
    </DScheduleMinutesContext.Provider>;
    const { rerender } = render(draw(items));
    const stars = screen.getAllByTestId('planning-gantt-late-star');
    expect(stars).toHaveLength(2);
    for (const star of stars) {
      expect(star.closest('button')).toBeNull();
      expect(star).toHaveClass('pointer-events-none', 'text-violet-300');
      expect(star.style.textShadow).not.toBe('');
    }
    const trigger = () => screen.queryByRole('button', { name: '305 処理出しの部品 3件' });
    expect(trigger()).toHaveTextContent('★3');
    rerender(draw(items.map((entry) => ({ ...entry, isCompleted: true }))));
    expect(screen.queryByTestId('planning-gantt-late-star')).toBeNull();
    expect(screen.queryByRole('button', { name: /処理出しの部品/ })).toBeNull();
  });

  it('toggles a non-modal send-out list and closes it with Escape or its close button', () => {
    const items = [item({ lslhSurface: true })];
    const rows = new Map([['26-1001', { fseiban: '26-1001', outsourceMarks: [], memo: null,
      surfaceSendOutDates: [{ date: '2026-10-16', note: null }] }]]);
    render(<DScheduleMinutesContext.Provider value={{ dueSource: 'excel', rows }}>
      <PlanningBoardGanttView {...props(items)} />
    </DScheduleMinutesContext.Provider>);
    const button = screen.getByRole('button', { name: '305 処理出しの部品 1件' });
    const open = () => {
      fireEvent.click(button);
      const dialog = screen.getByRole('region', { name: '305 ★1' });
      expect(dialog).not.toHaveAttribute('aria-modal', 'true');
      expect(button).toHaveAttribute('aria-expanded', 'true');
      expect(button).toHaveClass('ring-white');
      return dialog;
    };
    const expectClosed = () => {
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(button).toHaveAttribute('aria-expanded', 'false');
      expect(button).not.toHaveClass('ring-white');
    };
    const table = within(open());
    expect(table.getByRole('columnheader', { name: '機種名' })).toBeInTheDocument();
    expect(table.getByRole('cell', { name: '機種' })).toBeInTheDocument();
    fireEvent.click(button);
    expectClosed();
    open();
    fireEvent.keyDown(document, { key: 'Escape' });
    expectClosed();
    expect(button).toHaveFocus();
    fireEvent.click(within(open()).getByRole('button', { name: '閉じる' }));
    expectClosed();
  });

  it.each(['backward', 'forward'] as const)('jumps to the starred bar in the pressed machine row, not the seiban earliest bar, in %s mode', (mode) => {
    // Same seiban: an earlier unstarred part on 503 and the starred LSLH part on 021, queued behind another seiban.
    const items = [item({ itemId: 'early', fhincd: 'P0', productNo: '9', originalResourceCd: '503', originalDueDate: '2026-10-15', requiredMinutes: 60 }),
      item({ itemId: 'ahead', fseiban: '26-0999', fhincd: 'P8', productNo: '8', originalResourceCd: '021', originalDueDate: '2026-10-15', requiredMinutes: 240 }),
      item({ itemId: 'star', fhincd: 'P1', productNo: '1', originalResourceCd: '021', originalDueDate: '2026-10-20', lslhSurface: true, requiredMinutes: 60 })];
    const rows = new Map([['26-1001', { fseiban: '26-1001', outsourceMarks: [], memo: null, surfaceSendOutDates: [{ date: '2026-10-11', note: null }] }]]);
    const layout = buildPlanningBoardGanttLayout({ items, mode, allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['021', '503'],
      dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T01:00:00Z'), scale: 2 });
    const bars = layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars));
    const startOf = (id: string) => { const bar = bars.find((entry) => entry.item.itemId === id)!; return bar.segments?.[0]?.start ?? bar.start ?? bar.end!; };
    expect(startOf('early')).toBeLessThan(startOf('star'));
    render(<DScheduleMinutesContext.Provider value={{ dueSource: 'excel', rows }}>
      <PlanningBoardGanttView {...props(items)} layout={layout} scale={2} colorBySeiban />
    </DScheduleMinutesContext.Provider>);
    const rowOf = (id: string) => {
      const button = screen.getByTestId(`planning-gantt-bar-${id}`);
      return mode === 'forward' ? button.closest('[data-gantt-track]')!.parentElement! : button.parentElement!.parentElement!;
    };
    const rect = { left: 0, top: 300, right: 1000, bottom: 340, width: 1000, height: 40 } as DOMRect;
    const starRow = vi.spyOn(rowOf('star'), 'getBoundingClientRect').mockReturnValue(rect);
    const earlyRow = vi.spyOn(rowOf('early'), 'getBoundingClientRect').mockReturnValue(rect);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: '021 処理出しの部品 1件' }));
    fireEvent.click(within(screen.getByRole('region', { name: /★/ })).getByText('★10/11'));
    const target = screen.getByTestId('planning-gantt-bar-star');
    const other = screen.getByTestId('planning-gantt-bar-early');
    expect(mode === 'forward' ? target : target.firstElementChild).toHaveClass('ring-white');
    expect(mode === 'forward' ? other : other.firstElementChild).not.toHaveClass('ring-white');
    expect(starRow).toHaveBeenCalled();
    expect(earlyRow).not.toHaveBeenCalled();
  });

  it('shows a normalized resource monthly average only in forward, without changing lane height', () => {
    uptimeQuery.mockReturnValue({ data: { resources: [{ resourceCd: ' ３０５ ', medianRunSeconds: 28080 }] } });
    const values = props();
    const layout = buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    const { rerender } = render(<PlanningBoardGanttView {...values} layout={layout} />);
    const average = screen.getByTitle('稼働した日の1日あたり稼働時間の中央値');
    expect(average).toHaveTextContent('月平均7.8h');
    const lane = screen.getByTestId(`planning-forward-lane-${layout.groups[0]!.rows[0]!.key}`);
    expect(lane).toHaveStyle({ minHeight: '84px' });
    expect(average.parentElement).toHaveClass('justify-evenly', 'py-0.5');
    expect(average.parentElement).not.toHaveClass('gap-1');
    rerender(<PlanningBoardGanttView {...values} />);
    expect(screen.queryByText('月平均')).toBeNull();
    expect(uptimeQuery).toHaveBeenLastCalledWith(false);
    uptimeQuery.mockReturnValue({ data: { resources: [] } });
    rerender(<PlanningBoardGanttView {...values} layout={layout} />);
    expect(screen.queryByText('月平均')).toBeNull();
    uptimeQuery.mockReturnValue({ data: { resources: [{ resourceCd: '305', medianRunSeconds: 0 }] } });
    rerender(<PlanningBoardGanttView {...values} layout={layout} />);
    expect(screen.getByText('0.0h')).toBeInTheDocument();
  });

  it('keeps resource chips visible without a seiban shelf, where the chip button is not shown', () => {
    const target = item({ placement: { shelves: [{ shelfCodeRaw: 'A', label: '棚A', placedAt: '2026-10-24T06:20:00Z' }] } });
    const layout = buildPlanningBoardGanttLayout({ items: [target], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    render(<PlanningBoardGanttView {...props([target])} layout={layout} />);
    expect(screen.queryByRole('button', { name: 'チップ', exact: true })).toBeNull();
    expect(screen.getByTestId('planning-gantt-chips-a')).toHaveTextContent('棚A');
  });

  it.each([false, true])('shows placement before forward process chips and falls back to material (chips=%s)', async (withChips) => {
    enableResourceChips();
    const placement = { shelves: [
      { shelfCodeRaw: 'A', label: '棚A', placedAt: '2026-10-24T06:20:00Z' },
      { shelfCodeRaw: 'B', label: '棚B', placedAt: '2026-10-23T06:20:00Z' }
    ] };
    const target = item({ placement, materialArrivalStatus: 'received' });
    const values = props([target]);
    const layoutFor = (targetItem: GrindingPlanningBoardItem, mode: 'forward' | 'backward' = 'forward') =>
      buildPlanningBoardGanttLayout({ items: [targetItem], mode, allocation: 'alternate', view: 'resource',
        seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    const layout = layoutFor(target);
    const partKey = planningBoardPartKey(target);
    const chips = new Map(withChips ? [[partKey, [
      { rowId: 'done', resourceCd: '100', isCompleted: true },
      { rowId: 'active', resourceCd: '305', isCompleted: false }
    ]]] : []);
    const draw = (nextLayout: typeof layout) => <PlanningBoardProcessChipsContext.Provider value={chips}>
      <PlanningBoardGanttView {...values} layout={nextLayout} />
    </PlanningBoardProcessChipsContext.Provider>;
    const { rerender } = render(draw(layout));
    const strip = screen.getByTestId('planning-gantt-chips-a');
    expect(strip.firstElementChild).toHaveTextContent('棚A+1');
    expect(within(strip).queryByText('材料入荷済')).toBeNull();
    if (withChips) expect(strip).toHaveTextContent('棚A+1済1305');
    fireEvent.pointerDown(within(strip).getByText('+1'));
    fireEvent.click(within(strip).getByText('+1'));
    expect(await screen.findByRole('dialog')).toHaveTextContent('棚B');
    expect(values.onToggleItem).not.toHaveBeenCalled();
    expect(screen.queryByTestId('planning-gantt-chain-strip')).toBeNull();
    rerender(draw(layoutFor({ ...target, placement: undefined })));
    expect(screen.queryByText('材料入荷済')).toBeNull();
    expect(screen.queryByText('棚A')).toBeNull();
    rerender(draw(layoutFor(target, 'backward')));
    expect(screen.queryByTestId('planning-gantt-chips-a')).toBeNull();
    expect(screen.queryByText('棚A')).toBeNull();
    expect(screen.queryByText('材料入荷済')).toBeNull();
  });

  it.each(['later', 'completed'] as const)('shows placement recorded on another process row of the same part (%s)', (variant) => {
    enableResourceChips();
    const first = item({ itemId: 'a', productNo: '1', processOrder: '10',
      placement: { shelves: [{ shelfCodeRaw: 'B', label: '棚B', placedAt: '2026-10-23T06:20:00Z' }] } });
    const placed = item({ itemId: 'b', sourceRowId: 'b', productNo: '1', processOrder: '20', isCompleted: variant === 'completed',
      placement: { shelves: [{ shelfCodeRaw: 'A', label: '棚A', placedAt: '2026-10-24T06:20:00Z' }, { shelfCodeRaw: 'B', label: '棚B', placedAt: '2026-10-22T06:20:00Z' }] } });
    const items = [first, placed];
    const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    render(<PlanningBoardPlacementContext.Provider value={buildPlanningBoardPlacementByPart(items)}>
      <PlanningBoardGanttView {...props(items)} layout={layout} />
    </PlanningBoardPlacementContext.Provider>);
    expect(screen.getByTestId('planning-gantt-chips-a').firstElementChild).toHaveTextContent('棚A+1');
    expect(screen.queryByTestId('planning-gantt-chips-b')).toBeNull();
  });

  it('completes each parent forward chain step with a sibling button', () => {
    const items = [item(), item({ itemId: 'b', processOrder: '20' })];
    const values = props(items);
    const onCompleteToggle = vi.fn();
    const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    render(<PlanningBoardGanttView {...values} layout={layout} onCompleteToggle={onCompleteToggle} />);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    const strip = screen.getByTestId('planning-gantt-chain-strip');
    const buttons = within(strip).getAllByRole('button', { name: '完了にする' });
    const button = buttons[0];
    expect(button.parentElement?.closest('button')).toBeNull();
    fireEvent.click(button);
    expect(onCompleteToggle).toHaveBeenCalledWith(items[0], 'complete');
    fireEvent.click(buttons[1]);
    expect(onCompleteToggle).toHaveBeenLastCalledWith(items[1], 'complete');
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });

  it('completes a bar whose sibling piece is saving while its quantity window stays off', () => {
    const items = ['a', 'b'].map((id) => item({ itemId: `piece:${id}`, kind: 'piece', parentItemId: 'parent', plannedQuantity: 3, parentPlannedQuantity: 6, requiredMinutes: 60 }));
    const actions = { enabled: true, createEnabled: true, isCutting: () => true, selectedItemsByParent: new Map(),
      subscribeBlocking: () => () => {}, getBlocking: () => ({ blocked: false, message: '保存中…', isError: false }),
      completionPendingParentIds: new Set(['parent']), onSplit: vi.fn(), onMerge: vi.fn() };
    const onCompleteToggle = vi.fn();
    const draw = (blocked: ReadonlySet<string>) => <PlanningBoardPiecesContext.Provider value={actions}>
      <PlanningBoardCompletionBlockedContext.Provider value={blocked}>
        <PlanningBoardGanttView {...props(items)} onCompleteToggle={onCompleteToggle} completionPendingItemIds={new Set(['piece:a', 'piece:b'])} />
      </PlanningBoardCompletionBlockedContext.Provider>
    </PlanningBoardPiecesContext.Provider>;
    const { rerender } = render(draw(new Set(['piece:a'])));
    fireEvent.click(screen.getByTestId('planning-gantt-bar-piece:b'));
    expect(document.querySelector('[data-planning-board-quantity-item="piece:b"]')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: '完了にする' }));
    expect(onCompleteToggle).toHaveBeenCalledExactlyOnceWith(items[1], 'complete');
    rerender(draw(new Set(['piece:b'])));
    expect(screen.getByRole('button', { name: '完了にする' })).toBeDisabled();
  });
  it('completes a chain strip piece whose sibling is saving while its mount button stays off', () => {
    const items = ['a', 'b'].map((id) => item({ itemId: `piece:${id}`, kind: 'piece', parentItemId: 'parent', effectiveResourceCd: '305', requiredMinutes: 60 }));
    const onCompleteToggle = vi.fn();
    const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'],
      dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
    const draw = (blocked: ReadonlySet<string>) => <PlanningBoardCompletionBlockedContext.Provider value={blocked}>
      <PlanningBoardGanttView {...props(items)} layout={layout} category="cutting" chainItems={items} onCompleteToggle={onCompleteToggle}
        completionPendingItemIds={new Set(['piece:a', 'piece:b'])} mount={{ toggle: vi.fn(), setPallet: vi.fn(), disabled: false }} />
    </PlanningBoardCompletionBlockedContext.Provider>;
    const { rerender } = render(draw(new Set(['piece:a'])));
    fireEvent.click(screen.getByTestId('planning-gantt-bar-piece:a'));
    const strip = within(screen.getByTestId('planning-gantt-chain-strip'));
    const [first, second] = strip.getAllByRole('button', { name: '完了にする' });
    expect(first).toBeDisabled();
    expect(second).toBeEnabled();
    for (const button of strip.getAllByRole('button', { name: '取り付け' })) expect(button).toBeDisabled();
    fireEvent.click(second!);
    expect(onCompleteToggle).toHaveBeenCalledExactlyOnceWith(items[1], 'complete');
    rerender(draw(new Set(['piece:b'])));
    expect(strip.getAllByRole('button', { name: '完了にする' })[1]).toBeDisabled();
  });
  it('toggles the cutting chain mount and marks only the last segment at its right edge', () => {
    const target = item({ effectiveResourceCd: '305', requiredMinutes: 900 });
    const done = item({ itemId: 'b', processOrder: '20', isCompleted: true });
    function Board({ category }: { category: 'cutting' | 'grinding' }) {
      const [mountedResourceCd, setMount] = useState<string | null>(null);
      const items = [{ ...target, mountedResourceCd }, done];
      const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
        seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
      return <PlanningBoardGanttView {...props(items)} layout={layout} category={category} chainItems={items}
        onCompleteToggle={vi.fn()} mount={{ toggle: (_, resource) => setMount((current) => current === resource ? null : resource), setPallet: vi.fn(), disabled: false }} />;
    }
    const view = render(<Board category="cutting" />);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    const strip = within(screen.getByRole('region', { name: '工程のつながり' }));
    const completedStep = strip.getByRole('button', { name: '工順20 305' });
    expect(within(completedStep.parentElement!).getByText('✓')).toBeInTheDocument();
    expect(strip.queryByRole('button', { name: '戻す' })).not.toBeInTheDocument();
    fireEvent.click(completedStep);
    expect(strip.getByRole('button', { name: '戻す' })).toBeInTheDocument();
    const button = strip.getByRole('button', { name: '取り付け' });
    expect(button).toHaveTextContent(/^段$/);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('planning-gantt-mount-a')).toBeNull();

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    const segments = screen.getAllByTestId(/^planning-gantt-bar-a(?:-segment-\d+)?$/);
    expect(segments.length).toBeGreaterThan(1);
    const last = segments.at(-1)!;
    const mark = screen.getByTestId('planning-gantt-mount-a');
    expect(mark).toHaveClass('pointer-events-none', 'h-4', 'w-4', 'border-2', 'border-[#0f172a]', 'bg-white');
    expect(parseFloat(mark.style.left)).toBeCloseTo(parseFloat(last.style.left) + parseFloat(last.style.width) - 16);
    expect(mark.style.top).toBe('0px');

    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('planning-gantt-mount-a')).toBeNull();
    view.rerender(<Board category="grinding" />);
    expect(strip.getByRole('button', { name: '完了にする' })).toBeInTheDocument();
    expect(strip.queryByRole('button', { name: '取り付け' })).toBeNull();
  });

  describe('mounting a cutting bar by double tap', () => {
    const other = item({ itemId: 'c', fhincd: 'P2', processOrder: '10', effectiveResourceCd: '305', requiredMinutes: 60 });
    function renderBoard(category: 'cutting' | 'grinding', mountedResourceCd: string | null = null) {
      const target = item({ effectiveResourceCd: '305', requiredMinutes: 60, mountedResourceCd });
      const items = [target, other];
      const toggle = vi.fn();
      const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
        seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
      render(<PlanningBoardGanttView {...props(items)} layout={layout} category={category} chainItems={items}
        mount={{ toggle, setPallet: vi.fn(), disabled: false }} />);
      return { toggle, target };
    }
    const bar = (id: string) => screen.getAllByTestId(new RegExp(`^planning-gantt-bar-${id}(?:-segment-\\d+)?$`))[0]!;
    it('toggles once and opens the pallet keypad on an unmounted bar', () => {
      const { toggle, target } = renderBoard('cutting');
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).not.toHaveBeenCalled();
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).toHaveBeenCalledTimes(1);
      expect(toggle).toHaveBeenCalledWith(expect.objectContaining({ itemId: target.itemId }), '305');
      expect(screen.getByRole('region', { name: '工程のつながり' })).toBeInTheDocument();
    });
    it('opens the keypad once the mark is on', () => {
      const target = item({ effectiveResourceCd: '305', requiredMinutes: 60 });
      function Board() {
        const [mounted, setMounted] = useState<string | null>(null);
        const items = [{ ...target, mountedResourceCd: mounted }];
        const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
          seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
        return <PlanningBoardGanttView {...props(items)} layout={layout} category="cutting" chainItems={items}
          mount={{ toggle: (_, resource) => setMounted((current) => current === resource ? null : resource), setPallet: vi.fn(), disabled: false }} />;
      }
      render(<Board />);
      fireEvent.click(bar('a'), { detail: 1 });
      fireEvent.click(bar('a'), { detail: 1 });
      expect(screen.getByRole('dialog', { name: 'パレット番号' })).toBeInTheDocument();
    });
    it('waits for the previous mark to finish saving instead of dropping the double tap', () => {
      const target = item({ effectiveResourceCd: '305', requiredMinutes: 60, mountedResourceCd: '305' });
      const items = [target];
      const toggle = vi.fn();
      const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
        seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
      const board = (pending: boolean) => <PlanningBoardGanttView {...props(items)} layout={layout} category="cutting" chainItems={items}
        completionPendingItemIds={pending ? new Set([target.itemId]) : new Set()} mount={{ toggle, setPallet: vi.fn(), disabled: false }} />;
      const { rerender } = render(board(true));
      fireEvent.click(bar('a'), { detail: 1 });
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).not.toHaveBeenCalled();
      rerender(board(false));
      expect(toggle).toHaveBeenCalledTimes(1);
      rerender(board(false));
      expect(toggle).toHaveBeenCalledTimes(1);
    });
    it('toggles once and opens no keypad on a mounted bar', () => {
      const { toggle } = renderBoard('cutting', '305');
      fireEvent.click(bar('a'), { detail: 1 });
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog', { name: 'パレット番号' })).toBeNull();
    });
    it('takes the second tap at the same place even when the opened strip lies under it', () => {
      const { toggle } = renderBoard('cutting');
      fireEvent.click(bar('a'), { detail: 1, clientX: 40, clientY: 500 });
      fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }), { detail: 1, clientX: 42, clientY: 502 });
      expect(toggle).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('region', { name: '工程のつながり' })).toBeInTheDocument();
    });
    it('leaves a quick tap on a neighbouring bar to that bar', () => {
      const { toggle } = renderBoard('cutting');
      fireEvent.click(bar('a'), { detail: 1, clientX: 40, clientY: 500 });
      fireEvent.click(bar('c'), { detail: 1, clientX: 50, clientY: 500 });
      expect(toggle).not.toHaveBeenCalled();
    });
    it('ignores clicks without a pointer such as the Enter key', () => {
      const { toggle } = renderBoard('cutting');
      fireEvent.click(bar('a'));
      fireEvent.click(bar('a'));
      expect(toggle).not.toHaveBeenCalled();
    });
    it('does nothing in grinding', () => {
      const { toggle } = renderBoard('grinding');
      fireEvent.click(bar('a'), { detail: 1 });
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).not.toHaveBeenCalled();
    });
    describe('in both categories and in 納期から', () => {
      const categories = { '305': 'cutting', '306': 'grinding' } as const;
      const grindingItem = item({ itemId: 'g', fhincd: 'P3', processOrder: '10', originalResourceCd: '306', effectiveResourceCd: '305', requiredMinutes: 60 });
      function renderAll(category: 'all' | 'grinding', mode: 'forward' | 'backward' = 'forward', mountedResourceCd: string | null = null) {
        const target = item({ effectiveResourceCd: '305', requiredMinutes: 60, mountedResourceCd });
        const items = [target, grindingItem];
        const toggle = vi.fn();
        const layout = buildPlanningBoardGanttLayout({ items, mode, allocation: 'alternate', view: 'resource',
          seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
        render(<PlanningBoardGanttView {...props(items)} layout={layout} category={category} resourceCategories={categories} chainItems={items}
          mount={{ toggle, setPallet: vi.fn(), disabled: false }} />);
        return { toggle };
      }
      it('toggles a cutting bar in both, and leaves a grinding bar alone', () => {
        const { toggle } = renderAll('all');
        fireEvent.click(bar('g'), { detail: 1 });
        fireEvent.click(bar('g'), { detail: 1 });
        expect(toggle).not.toHaveBeenCalled();
        fireEvent.click(bar('a'), { detail: 1 });
        fireEvent.click(bar('a'), { detail: 1 });
        expect(toggle).toHaveBeenCalledTimes(1);
        expect(toggle).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'a' }), '305');
      });
      it('shows the mount button only for cutting steps in both', () => {
        renderAll('all');
        fireEvent.click(bar('g'), { detail: 1 });
        expect(screen.getByRole('region', { name: '工程のつながり' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '取り付け' })).toBeNull();
        fireEvent.click(bar('a'), { detail: 1 });
        expect(screen.getByRole('button', { name: '取り付け' })).toBeInTheDocument();
      });
      it('does nothing in grinding even for a cutting item', () => {
        const { toggle } = renderAll('grinding');
        fireEvent.click(bar('a'), { detail: 1 });
        fireEvent.click(bar('a'), { detail: 1 });
        expect(toggle).not.toHaveBeenCalled();
      });
      it('toggles by double tap in 納期から and opens the keypad once the mark is on', () => {
        const target = item({ effectiveResourceCd: '305', requiredMinutes: 60 });
        function Board() {
          const [mounted, setMounted] = useState<string | null>(null);
          const items = [{ ...target, mountedResourceCd: mounted }];
          const layout = buildPlanningBoardGanttLayout({ items, mode: 'backward', allocation: 'alternate', view: 'resource',
            seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T00:00:00Z'), scale: 14 });
          return <PlanningBoardGanttView {...props(items)} layout={layout} category="cutting" chainItems={items}
            mount={{ toggle: (_, resource) => setMounted((current) => current === resource ? null : resource), setPallet: vi.fn(), disabled: false }} />;
        }
        render(<Board />);
        fireEvent.click(bar('a'), { detail: 1 });
        expect(screen.queryByRole('dialog', { name: 'パレット番号' })).toBeNull();
        fireEvent.click(bar('a'), { detail: 1 });
        expect(screen.getByRole('dialog', { name: 'パレット番号' })).toBeInTheDocument();
      });
    });
    it('ignores a single tap, taps on different bars and taps apart in time', () => {
      const { toggle } = renderBoard('cutting');
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).not.toHaveBeenCalled();
      fireEvent.click(bar('c'), { detail: 1, clientX: 300, clientY: 0 });
      expect(toggle).not.toHaveBeenCalled();
      vi.useFakeTimers({ toFake: ['Date'] });
      fireEvent.click(bar('a'), { detail: 1 });
      vi.setSystemTime(Date.now() + 500);
      fireEvent.click(bar('a'), { detail: 1 });
      expect(toggle).not.toHaveBeenCalled();
    });
  });

  it('places the mount halfway over the backward bar at its right edge', () => {
    render(<PlanningBoardGanttView {...props([item({ mountedResourceCd: '305' })])} category="cutting" />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const mark = screen.getByTestId('planning-gantt-mount-a');
    expect(mark.style.top).toBe('10px');
    expect(parseFloat(mark.style.left)).toBeCloseTo(parseFloat(bar.style.left) + parseFloat(bar.style.width) - 16);
  });

  it('enlarges the backward mount to carry the pallet number on the same right edge', () => {
    render(<PlanningBoardGanttView {...props([item({ mountedResourceCd: '305', mountedPalletNo: 12 })])} category="cutting" />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const mark = screen.getByTestId('planning-gantt-mount-a');
    expect(mark).toHaveTextContent('12');
    expect(mark).toHaveClass('h-6', 'min-w-6', 'font-extrabold');
    expect(mark.style.top).toBe('6px');
    expect(parseFloat(mark.style.left)).toBeCloseTo(parseFloat(bar.style.left) + parseFloat(bar.style.width));
  });

  it.each([false, true])('toggles backward completion without selecting or dragging completed bars (completed=%s)', (completed) => {
    const target = item({ isCompleted: completed });
    const values = props([target]);
    const onCompleteToggle = vi.fn();
    render(<PlanningBoardGanttView {...values} onCompleteToggle={onCompleteToggle} />);
    const label = completed ? '未完了に戻す' : '完了にする';
    expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument();
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar).toBeEnabled();
    fireEvent.click(bar);
    const button = screen.getByRole('button', { name: label });
    expect(button.parentElement!.parentElement).toBe(bar.parentElement);
    fireEvent.click(button);
    expect(onCompleteToggle).toHaveBeenCalledWith(target, completed ? 'incomplete' : 'complete');
    expect(values.onToggleItem).toHaveBeenCalledTimes(completed ? 0 : 1);
    fireEvent.click(bar);
    expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument();
    if (completed) {
      expect(bar).toHaveAttribute('data-drag-disabled', 'true');
      fireEvent.pointerDown(bar, { pointerId: 1, clientX: 100, button: 0 });
      fireEvent.pointerMove(bar, { pointerId: 1, clientX: 500 });
      fireEvent.pointerUp(bar, { pointerId: 1, clientX: 500 });
      expect(values.onDueDrop).not.toHaveBeenCalled();
    }
  });

  it.each([{}, { isLaterProcess: true }, { isCompleted: true, completionSource: 'import' as const }])('notches backward pieces while preserving imported hatching (%j)', (overrides) => {
    render(<PlanningBoardGanttView {...props([
      item({ itemId: 'piece:a', kind: 'piece', parentItemId: 'parent', sourceRowId: 'source', ...overrides }),
      item({ itemId: 'row', processOrder: '20' })
    ])} />);
    expect((screen.getByTestId('planning-gantt-bar-piece:a').firstElementChild as HTMLElement).style.clipPath).toBe(pieceNotchClipPath({ left: true, right: true }));
    if ('completionSource' in overrides) expect(screen.getByTestId('planning-gantt-bar-piece:a').firstElementChild).toHaveStyle({ background: GANTT_IMPORT_HATCH });
    expect((screen.getByTestId('planning-gantt-bar-row').firstElementChild as HTMLElement).style.clipPath).toBe('');
  });

  it('omits notches on backward pieces narrower than 16px', () => {
    render(<PlanningBoardGanttView {...props([item({ kind: 'piece', requiredMinutes: 1 })])} />);
    const span = screen.getByTestId('planning-gantt-bar-a').firstElementChild as HTMLElement;
    expect(parseFloat(span.style.width)).toBeLessThan(16);
    expect(span.style.clipPath).toBe('');
  });

  it('stripes imported backward bars and shows a disabled import badge after tap', () => {
    const values = props([item({ isCompleted: true, completionSource: 'import' }),
      item({ itemId: 'manual', isCompleted: true, completionSource: 'manual' })]);
    const onCompleteToggle = vi.fn();
    render(<PlanningBoardGanttView {...values} onCompleteToggle={onCompleteToggle} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar.firstElementChild).toHaveStyle({ background: GANTT_IMPORT_HATCH });
    expect(screen.getByTestId('planning-gantt-bar-manual').firstElementChild).toHaveClass('bg-slate-600');
    expect(screen.getByTestId('planning-gantt-bar-manual').firstElementChild).not.toHaveStyle({ background: GANTT_IMPORT_HATCH });
    expect(screen.queryByRole('button', { name: '取込で完了' })).not.toBeInTheDocument();
    fireEvent.click(bar);
    const badge = screen.getByRole('button', { name: '取込で完了' });
    expect(badge).toHaveTextContent('取込');
    expect(badge).toBeDisabled();
    expect(badge.parentElement!.parentElement).toBe(bar.parentElement);
    fireEvent.click(badge);
    expect(onCompleteToggle).not.toHaveBeenCalled();
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });

  it.each(['backward', 'forward'] as const)('draws each warning piece with a red border in %s mode', (mode) => {
    const items = [item({ itemId: 'piece:a', kind: 'piece', parentItemId: 'parent', sourceRowId: 'source', requiredMinutes: 40,
      quantityWarning: 'INVALID_PLANNED_QUANTITY' }), item({ itemId: 'piece:b', kind: 'piece', parentItemId: 'parent', sourceRowId: 'source', requiredMinutes: 60 })];
    const values = props(items);
    const layout = buildPlanningBoardGanttLayout({ items, mode, allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'],
      dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T08:00:00+09:00'), scale: 14 });
    render(<PlanningBoardGanttView {...values} layout={layout} />);
    expect(screen.getAllByTestId('planning-gantt-bar-piece:a')[0]).toHaveClass(mode === 'forward' ? '!outline-red-500' : 'outline-red-500');
    expect(screen.getAllByTestId('planning-gantt-bar-piece:b')[0]).not.toHaveClass('!outline-red-500', 'outline-red-500');
  });

  it('completes another parent and disables the target while pending or locked', () => {
    const parents = [item(), item({ itemId: 'b' })];
    const values = props(parents);
    const onCompleteToggle = vi.fn();
    const draw = (blocked: ReadonlySet<string>, disabled = false) => <PlanningBoardCompletionBlockedContext.Provider value={blocked}>
      <PlanningBoardGanttView {...values} onCompleteToggle={onCompleteToggle} disabled={disabled} /></PlanningBoardCompletionBlockedContext.Provider>;
    const { rerender } = render(draw(new Set()));
    fireEvent.click(screen.getByTestId('planning-gantt-bar-b'));
    fireEvent.click(screen.getByRole('button', { name: '完了にする' }));
    expect(onCompleteToggle).toHaveBeenCalledWith(parents[1], 'complete');
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    rerender(draw(new Set(['a'])));
    expect(screen.getByRole('button', { name: '完了にする' })).toBeDisabled();
    rerender(draw(new Set(), true));
    expect(screen.getByRole('button', { name: '完了にする' })).toBeDisabled();
  });

  it('clears the backward completion target when its item disappears', () => {
    const values = props();
    const onCompleteToggle = vi.fn();
    const { rerender } = render(<PlanningBoardGanttView {...values} onCompleteToggle={onCompleteToggle} />);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    expect(screen.getByRole('button', { name: '完了にする' })).toBeVisible();
    rerender(<PlanningBoardGanttView {...props([])} onCompleteToggle={onCompleteToggle} />);
    rerender(<PlanningBoardGanttView {...values} onCompleteToggle={onCompleteToggle} />);
    expect(screen.queryByRole('button', { name: '完了にする' })).not.toBeInTheDocument();
  });

  it.each(['backward', 'forward'] as const)('keeps late and unknown split-bar backgrounds in %s mode without seiban colors', (mode) => {
    const entries = [item({ itemId: 'piece:late', kind: 'piece', pieceId: 'late', parentItemId: 'parent',
      opRange: { fromOpNo: 1, toOpNo: 1 }, unitRequiredMinutes: 60, originalDueDate: '2026-10-13' }),
      item({ itemId: 'piece:unknown', kind: 'piece', pieceId: 'unknown', parentItemId: 'other',
        fhincd: 'UNKNOWN', opRange: { fromOpNo: 1, toOpNo: 1 }, requiredMinutesKnown: false, requiredMinutes: null })];
    const layout = buildPlanningBoardGanttLayout({ items: entries, mode, allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2,
      now: new Date('2026-10-14T08:00:00+09:00') });
    render(<PlanningBoardGanttView {...props(entries)} layout={layout} scale={2} />);
    const surface = (id: string) => {
      const bar = screen.getByTestId(`planning-gantt-bar-piece:${id}`);
      return (mode === 'backward' ? bar.firstElementChild : bar) as HTMLElement;
    };
    expect(surface('late')).toHaveStyle({ background: '#fb7185' });
    expect(surface('unknown')).toHaveClass('border-dashed', 'bg-slate-800');
    expect(surface('unknown').style.background).toBe('');
  });

  it.each(['backward', 'forward'] as const)('colors visible bars and split segments with a legend in %s mode without late badges or outlines', (mode) => {
    const items = [item({ originalDueDate: '2026-10-13' }),
      item({ itemId: 'b', fseiban: '********', fhincd: 'P2' }),
      item({ itemId: 'c', fseiban: 'completed', fhincd: 'P3', isCompleted: true }),
      item({ itemId: 'd', fseiban: 'unknown', fhincd: 'P4', requiredMinutesKnown: false, requiredMinutes: null })];
    const values = props(items);
    const layout = buildPlanningBoardGanttLayout({ items, mode, allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    const viewProps = { ...values, layout, scale: 2, seibanOrder: ['unused', '26-1001'] };
    const { rerender } = render(<PlanningBoardGanttView {...viewProps} />);
    const surface = (bar: HTMLElement) => mode === 'backward' ? bar.firstElementChild! : bar;
    const late = () => surface(screen.getByTestId('planning-gantt-bar-a'));
    expect(late()).toHaveClass('bg-rose-400');
    expect(screen.queryByRole('group', { name: '製番の色分け凡例' })).not.toBeInTheDocument();
    rerender(<PlanningBoardGanttView {...viewProps} colorBySeiban />);
    expect(late()).toHaveClass('bg-amber-400', 'text-slate-950');
    expect(late()).not.toHaveStyle({ outline: '3px solid rgb(251 113 133)' });
    expect(screen.queryByLabelText('遅れ')).not.toBeInTheDocument();
    const legend = screen.getByRole('group', { name: '製番の色分け凡例' });
    expect(legend).toHaveClass('max-h-[52px]', 'overflow-y-auto', 'snap-y', 'snap-mandatory', 'scroll-pt-1', 'overscroll-contain', 'gap-2', 'py-1');
    for (const button of within(legend).getAllByRole('button')) expect(button).toHaveClass('min-h-[44px]', 'snap-start');
    expect(within(legend).getAllByText('26-1001')).toHaveLength(1);
    expect(within(legend).getByText('********')).toBeVisible();
    expect(within(legend).queryByText('unused')).not.toBeInTheDocument();
    expect(within(legend).queryByText('赤い枠は遅れ')).not.toBeInTheDocument();
    expect(surface(screen.getByTestId('planning-gantt-bar-b'))).toHaveClass('bg-slate-400');
    expect(surface(screen.getByTestId('planning-gantt-bar-d'))).toHaveClass('text-slate-950');
    if (mode === 'backward') expect(surface(screen.getByTestId('planning-gantt-bar-c'))).toHaveClass('bg-slate-600');
    if (mode === 'forward') {
      const segments = screen.getAllByTestId(/^planning-gantt-bar-a-segment-/);
      expect(segments.length).toBeGreaterThan(0);
      for (const segment of segments) {
        expect(segment).toHaveClass('bg-amber-400');
        expect(segment.style.outline).toBe('');
        expect(within(segment).queryByLabelText('遅れ')).not.toBeInTheDocument();
      }
      fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
      expect(late()).toHaveClass('outline-white');
      expect(late()).not.toHaveStyle({ outline: '3px solid rgb(251 113 133)' });
    }
    rerender(<PlanningBoardGanttView {...viewProps} />);
    expect(late()).toHaveClass('bg-rose-400');
    expect(late()).not.toHaveClass('bg-amber-400');
    expect(screen.queryByRole('group', { name: '製番の色分け凡例' })).not.toBeInTheDocument();
  });
  it.each(['backward', 'forward'] as const)('orders legend chips by the left pane seiban priority in %s mode', (mode) => {
    const items = [item({ itemId: 'x', fseiban: '26-9000', fhincd: 'P9' }), item({ itemId: 'b', fseiban: '26-2000', fhincd: 'P2' }),
      item({ itemId: 'a', fseiban: '26-1000', fhincd: 'P1' })];
    const layout = buildPlanningBoardGanttLayout({ items, mode, allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    render(<PlanningBoardGanttView {...props(items)} layout={layout} scale={2} colorBySeiban seibanOrder={['26-1000', '26-2000']} />);
    const chips = within(screen.getByRole('group', { name: '製番の色分け凡例' })).getAllByRole('button').map((chip) => chip.textContent);
    expect(chips).toEqual(['26-1000', '26-2000', '26-9000']);
  });

  it.each(['backward', 'forward'] as const)('scrolls to the earliest bar of a seiban when its legend chip is pressed in %s mode', (mode) => {
    const items = [item(), item({ itemId: 'b', fhincd: 'P2' }), item({ itemId: 'c', fseiban: '26-1002', fhincd: 'P3' })];
    const layout = buildPlanningBoardGanttLayout({ items, mode, allocation: 'alternate', view: 'resource', seibanOrder: [],
      resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    render(<PlanningBoardGanttView {...props(items)} layout={layout} scale={2} colorBySeiban />);
    const startOf = (id: string) => {
      const bar = layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars)).find((entry) => entry.item.itemId === id)!;
      return bar.segments?.[0]?.start ?? bar.start ?? bar.end!;
    };
    const [earliest, later] = startOf('a') <= startOf('b') ? ['a', 'b'] : ['b', 'a'];
    const viewport = screen.getByLabelText('ガントの日付と工程');
    const rect = (left: number, top: number, width: number) => ({ left, top, right: left + width, bottom: top + 40, width, height: 40 } as DOMRect);
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(rect(0, 100, 1000));
    const rowOf = (id: string) => {
      const button = screen.getByTestId(`planning-gantt-bar-${id}`);
      return mode === 'forward' ? button.closest('[data-gantt-track]')!.parentElement! : button.parentElement!.parentElement!;
    };
    vi.spyOn(rowOf(earliest), 'getBoundingClientRect').mockReturnValue(rect(0, mode === 'forward' ? 397 : 394, 1000));
    // Bar geometry comes from layout even when its DOM reports no geometry.
    const firstButton = screen.getByTestId(`planning-gantt-bar-${earliest}`);
    const labelWidth = mode === 'forward' ? 168 : 320;
    const barLeft = parseFloat(firstButton.style.left);
    const barWidth = parseFloat(firstButton.style.width);
    vi.spyOn(firstButton, 'getBoundingClientRect').mockImplementation(() => { throw new Error('bar DOM must not be measured'); });
    expect(screen.getByTestId(`planning-gantt-bar-${later}`)).toBeInTheDocument();
    const scrollTo = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollTo });
    const chip = within(screen.getByRole('group', { name: '製番の色分け凡例' })).getByRole('button', { name: '26-1001' });
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0]![0]).toMatchObject({ top: mode === 'forward' ? 284 : 276, behavior: 'smooth' });
    expect(scrollTo.mock.calls[0]![0].left).toBeCloseTo(Math.max(0, Math.min(barLeft + barWidth / 2 - (1120 - labelWidth) / 2, barLeft - 16)));
    // Pressing the same chip again only clears the spotlight.
    fireEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'false');
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });
  it.each(['backward', 'forward'] as const)('spotlights a seiban from the legend and clears it in %s mode', (mode) => {
    const items = [item(), item({ itemId: 'b', fseiban: '26-1002', fhincd: 'P2' }),
      item({ itemId: 'c', fhincd: 'P3', isCompleted: true }),
      item({ itemId: 'd', fhincd: 'P4', orderPinned: true })];
    const layoutFor = (visible: GrindingPlanningBoardItem[]) => buildPlanningBoardGanttLayout({ items: visible, mode,
      allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    const viewProps = { ...props(items), layout: layoutFor(items), scale: 2, selectedItemIds: new Set(['b']), colorBySeiban: true };
    const { rerender } = render(<PlanningBoardGanttView {...viewProps} />);
    const chip = (seiban: string) => within(screen.getByRole('group', { name: '製番の色分け凡例' })).getByRole('button', { name: seiban });
    const surfaces = (id: string) => screen.getAllByTestId(new RegExp(`^planning-gantt-bar-${id}(-segment-\\d+)?$`))
      .map((bar) => mode === 'backward' ? bar.firstElementChild! : bar);
    const expectClear = () => {
      expect(chip('26-1001')).toHaveAttribute('aria-pressed', 'false');
      expect(screen.queryByRole('button', { name: 'すべて表示' })).not.toBeInTheDocument();
      for (const surface of [...surfaces('a'), ...surfaces('b')]) {
        expect(surface).not.toHaveClass(mode === 'forward' ? 'ring-[3px]' : 'ring-2');
        expect(surface).not.toHaveClass('opacity-20');
        expect(surface).not.toHaveClass('saturate-[.3]');
      }
    };
    // Existing selection/chain dimming must not dim the spotlighted seiban.
    if (mode === 'forward') fireEvent.click(screen.getByTestId('planning-gantt-bar-b'));
    expect(chip('26-1001')).toHaveAttribute('type', 'button');
    expect(chip('26-1001')).toHaveClass('min-h-[44px]', 'font-mono');
    expectClear();
    fireEvent.click(chip('26-1001'));
    expect(chip('26-1001')).toHaveAttribute('aria-pressed', 'true');
    expect(chip('26-1002')).toHaveAttribute('aria-pressed', 'false');
    for (const surface of [...surfaces('a'), ...surfaces('d')]) {
      expect(surface).toHaveClass(mode === 'forward' ? 'ring-[3px]' : 'ring-2', 'ring-white');
      expect(surface).not.toHaveClass('opacity-20');
      expect(surface).not.toHaveClass('opacity-30');
    }
    for (const surface of surfaces('b')) expect(surface).toHaveClass('opacity-20', 'saturate-[.3]');
    if (mode === 'backward') {
      expect(surfaces('c')[0]).toHaveClass('bg-slate-600', 'ring-2', 'ring-white');
      expect(surfaces('c')[0]).not.toHaveClass('opacity-30');
    } else {
      expect(screen.getByTestId('planning-gantt-bar-d').style.boxShadow).toContain('var(--tw-ring-shadow');
    }
    // Bar taps retain their actions without changing the spotlight.
    fireEvent.click(screen.getByTestId('planning-gantt-bar-b'));
    expect(chip('26-1001')).toHaveAttribute('aria-pressed', 'true');
    if (mode === 'backward') expect(viewProps.onToggleItem).toHaveBeenCalledWith(items[1], false);
    else expect(screen.queryByTestId('planning-gantt-chain-badge-b')).not.toBeInTheDocument();
    fireEvent.click(chip('26-1001'));
    expectClear();
    fireEvent.click(chip('26-1001'));
    fireEvent.click(chip('26-1002'));
    expect(chip('26-1001')).toHaveAttribute('aria-pressed', 'false');
    expect(chip('26-1002')).toHaveAttribute('aria-pressed', 'true');
    for (const surface of surfaces('a')) expect(surface).toHaveClass('opacity-20', 'saturate-[.3]');
    fireEvent.click(screen.getByRole('button', { name: 'すべて表示' }));
    expectClear();
    fireEvent.click(chip('26-1001'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expectClear();
    fireEvent.click(chip('26-1001'));
    rerender(<PlanningBoardGanttView {...viewProps} colorBySeiban={false} />);
    expect(screen.queryByRole('group', { name: '製番の色分け凡例' })).not.toBeInTheDocument();
    for (const surface of surfaces('a')) expect(surface).not.toHaveClass(mode === 'forward' ? 'ring-[3px]' : 'ring-2');
    rerender(<PlanningBoardGanttView {...viewProps} />);
    expectClear();
    fireEvent.click(chip('26-1001'));
    rerender(<PlanningBoardGanttView {...viewProps} layout={layoutFor([items[1]!])} />);
    expect(chip('26-1002')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('button', { name: 'すべて表示' })).not.toBeInTheDocument();
    for (const surface of surfaces('b')) expect(surface).not.toHaveClass('opacity-20');
    rerender(<PlanningBoardGanttView {...viewProps} />);
    expectClear();
  });
  it('remeasures the legend when the reset button changes its height', () => {
    let measure = () => {};
    const observe = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { measure = callback; }
      observe = observe;
      disconnect = vi.fn();
    });
    render(<PlanningBoardGanttView {...props()} colorBySeiban />);
    const legend = screen.getByRole('group', { name: '製番の色分け凡例' });
    const viewport = screen.getByLabelText('ガントの日付と工程');
    expect(observe).toHaveBeenCalledWith(legend);
    Object.defineProperty(legend, 'offsetHeight', { configurable: true, value: 52 });
    act(() => measure());
    expect(viewport).toHaveStyle({ height: `${window.innerHeight - 10 - 52}px` });
    fireEvent.click(within(legend).getByRole('button', { name: '26-1001' }));
    expect(within(legend).getByRole('button', { name: 'すべて表示' })).toBeVisible();
    expect(within(legend).getByRole('button', { name: 'すべて表示' })).toHaveClass('min-h-[44px]', 'snap-start');
    Object.defineProperty(legend, 'offsetHeight', { configurable: true, value: 104 });
    act(() => measure());
    expect(viewport).toHaveStyle({ height: `${window.innerHeight - 10 - 104}px` });
  });
  it.each(['pointerUp', 'pointerCancel', 'lostPointerCapture'] as const)('pans with the middle button and stops on %s', (end) => {
    const values = props();
    render(<PlanningBoardGanttView {...values} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    viewport.scrollLeft = 200;
    viewport.scrollTop = 100;
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(fireEvent.pointerDown(bar, { pointerId: 9, button: 1, clientX: 100, clientY: 100 })).toBe(false);
    const cover = document.querySelector<HTMLElement>('[data-planning-gantt-pan-cover]')!;
    expect(cover).toHaveClass('fixed', 'inset-0', 'cursor-grabbing');
    expect(viewport.style.cursor).toBe('');
    fireEvent.pointerMove(cover, { pointerId: 10, clientX: 130, clientY: 120 });
    expect(viewport.scrollLeft).toBe(200);
    fireEvent.pointerMove(cover, { pointerId: 9, clientX: 130, clientY: 120 });
    expect(viewport.scrollLeft).toBe(170);
    expect(viewport.scrollTop).toBe(80);
    fireEvent[end](cover, { pointerId: 9, button: 1 });
    expect(document.querySelector('[data-planning-gantt-pan-cover]')).toBeNull();
    fireEvent.pointerMove(cover, { pointerId: 9, clientX: 150, clientY: 150 });
    expect(viewport.scrollLeft).toBe(170);
    expect(viewport.scrollTop).toBe(80);
    expect(fireEvent(viewport, new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 }))).toBe(false);
    expect(values.onDueDrop).not.toHaveBeenCalled();
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });
  it.each(['blur', 'pointerUp', 'pointerCancel', 'lostPointerCapture', 'unmount'] as const)('removes the pan cover and blur listener on %s', (end) => {
    const add = vi.spyOn(window, 'addEventListener');
    const remove = vi.spyOn(window, 'removeEventListener');
    try {
      const { unmount } = render(<PlanningBoardGanttView {...props()} />);
      const viewport = screen.getByLabelText('ガントの日付と工程');
      const initialLeft = viewport.scrollLeft;
      add.mockClear();
      fireEvent.pointerDown(viewport, { pointerId: 9, button: 1, clientX: 100, clientY: 100 });
      const cover = document.querySelector<HTMLElement>('[data-planning-gantt-pan-cover]')!;
      expect(cover).toBeInTheDocument();
      const listener = add.mock.calls.find(([type]) => type === 'blur')?.[1];
      if (end === 'blur') fireEvent(window, new Event('blur'));
      else if (end === 'unmount') unmount();
      else fireEvent[end](cover, { pointerId: 9 });
      expect(document.querySelector('[data-planning-gantt-pan-cover]')).toBeNull();
      expect(listener).toBeTypeOf('function');
      expect(remove).toHaveBeenCalledWith('blur', listener);
      fireEvent.pointerMove(cover, { pointerId: 9, clientX: 150, clientY: 150 });
      expect(viewport.scrollLeft).toBe(initialLeft);
      if (end !== 'unmount') {
        fireEvent.pointerDown(viewport, { pointerId: 10, button: 1 });
        expect(document.querySelector('[data-planning-gantt-pan-cover]')).toBeInTheDocument();
        fireEvent(window, new Event('blur'));
        expect(document.querySelector('[data-planning-gantt-pan-cover]')).toBeNull();
      }
    } finally {
      add.mockRestore();
      remove.mockRestore();
    }
  });
  it.each([9, 10])('ignores delayed events from the blurred pan while pointer %s pans again', (pointerId) => {
    render(<PlanningBoardGanttView {...props()} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    viewport.scrollLeft = 200;
    viewport.scrollTop = 100;
    fireEvent.pointerDown(viewport, { pointerId: 9, button: 1, clientX: 100, clientY: 100 });
    const oldCover = document.querySelector<HTMLElement>('[data-planning-gantt-pan-cover]')!;
    fireEvent(window, new Event('blur'));
    fireEvent.pointerDown(viewport, { pointerId, button: 1, clientX: 100, clientY: 100 });
    const cover = document.querySelector<HTMLElement>('[data-planning-gantt-pan-cover]')!;
    expect(cover).not.toBe(oldCover);
    fireEvent.pointerMove(oldCover, { pointerId: 9, clientX: 150, clientY: 150 });
    for (const end of ['pointerUp', 'pointerCancel', 'lostPointerCapture'] as const) {
      fireEvent[end](oldCover, { pointerId: 9 });
    }
    expect(cover).toBeInTheDocument();
    expect(viewport.scrollLeft).toBe(200);
    expect(viewport.scrollTop).toBe(100);
    fireEvent.pointerMove(cover, { pointerId, clientX: 130, clientY: 120 });
    expect(viewport.scrollLeft).toBe(170);
    expect(viewport.scrollTop).toBe(80);
    fireEvent.pointerUp(cover, { pointerId });
    expect(document.querySelector('[data-planning-gantt-pan-cover]')).toBeNull();
  });
  it.each(['backward', 'forward'] as const)('shows one small header per category in %s resource view', (mode) => {
    const layout = buildPlanningBoardGanttLayout({ items: [item()], allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['100', '305', '584'], category: 'all', resourceCategories: { '100': 'cutting', '305': 'grinding', '584': 'grinding' },
      dailyHoursByResource: {}, today: '2026-10-14', scale: 14, mode });
    const { rerender } = render(<PlanningBoardGanttView {...props()} layout={layout} />);
    const headers = screen.getAllByTestId('planning-gantt-category-header');
    expect(headers.map((header) => header.textContent)).toEqual(['研削', '切削']);
    expect(headers[0]).toHaveClass('h-6', 'bg-slate-800', 'font-bold', 'text-[11px]');
    expect(headers[0]!.firstChild).toHaveClass('sticky', 'left-0');
    rerender(<PlanningBoardGanttView {...props()} />);
    expect(screen.queryByTestId('planning-gantt-category-header')).not.toBeInTheDocument();
  });
  it('ドラッグはRAFで表示し、今日で止まり、指を離して納期を確定する', async () => {
    const values = props();
    render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const capture = vi.fn();
    Object.defineProperty(bar, 'setPointerCapture', { value: capture });
    fireEvent.pointerDown(bar, { clientX: 500, clientY: 20, button: 0 });
    expect(capture).toHaveBeenCalledWith(1);
    fireEvent.pointerMove(bar, { clientX: 100, clientY: 20 });
    expect(values.onDueDrop).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('納期 10/14')).toBeVisible());
    fireEvent.pointerUp(bar, { clientX: 100, clientY: 20 });
    expect(values.onDueDrop).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'a' }), '2026-10-14');
    fireEvent.click(bar);
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });
  it('元割当・操作禁止では移動を保存せず、完了アイテムは選べない', () => {
    const values = props([item(), item({ itemId: 'b', isCompleted: true })]);
    render(<PlanningBoardGanttView {...values} dragDisabled />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    fireEvent.pointerUp(bar, { clientX: 500 });
    expect(values.onDueDrop).not.toHaveBeenCalled();
    const completed = screen.getByTestId('planning-gantt-bar-b');
    expect(completed).toBeEnabled();
    fireEvent.click(completed);
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });
  it('標準工数入力忘れは128px、所要不明は72pxのまま、編集不可で色分けに従う', () => {
    const missing = item({ itemId: 'missing', processOrder: '710', standardHoursMissing: true, requiredMinutes: null, requiredMinutesKnown: false });
    const values = props([missing, item({ itemId: 'unknown', requiredMinutesKnown: false })]);
    const complete = vi.fn();
    const { rerender } = render(<PlanningBoardGanttView {...values} onCompleteToggle={complete} />);
    const marker = screen.getByText('710 標準工数入力忘れ');
    expect(marker).toHaveStyle({ width: '128px' });
    expect(marker).toHaveClass('border-dashed', 'bg-slate-800');
    expect(screen.getByText('10 所要不明')).toHaveStyle({ width: '72px' });
    const bar = screen.getByTestId('planning-gantt-bar-missing');
    expect(bar).toBeDisabled();
    expect(bar).toHaveAttribute('title', expect.stringContaining('710 標準工数入力忘れ'));
    fireEvent.click(bar);
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    fireEvent.pointerUp(bar, { clientX: 500 });
    expect(values.onToggleItem).not.toHaveBeenCalled();
    expect(values.onDueDrop).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
    const changedCapacity = { ...values.capacity, dailyHoursByResource: { '305': 10 } as const };
    rerender(<PlanningBoardGanttView {...values} scale={56} capacity={changedCapacity} seibanColors={new Map([[missing.fseiban, 'bg-amber-400']])} />);
    expect(screen.getByText('710 標準工数入力忘れ')).toHaveStyle({ width: '128px' });
    expect(screen.getByText('710 標準工数入力忘れ')).toHaveClass('border-dashed', 'bg-amber-400');
    expect(screen.getByText('10 所要不明')).toHaveStyle({ width: '72px' });
  });
  it('固定幅の所要不明と納期なしを表示する', () => {
    const values = props([item({ requiredMinutesKnown: false }), item({ itemId: 'b', originalDueDate: null })]);
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    expect(screen.getByText(/所要不明/)).toHaveStyle({ width: '72px' });
    expect(screen.getByText('納期なし')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    rerender(<PlanningBoardGanttView {...values} scale={56} />);
    expect(screen.getByText(/所要不明/)).toHaveStyle({ width: '72px' });
  });
  it('選択した部品の他工程を白枠にし、無関係な工程を薄くする', () => {
    const values = props([item(), item({ itemId: 'b', processOrder: '20' }), item({ itemId: 'c', fhincd: 'P2' })]);
    render(<PlanningBoardGanttView {...values} selectedItemIds={new Set(['a'])} />);
    expect(screen.getByTestId('planning-gantt-bar-a').firstElementChild).toHaveClass('outline-emerald-300');
    expect(screen.getByTestId('planning-gantt-bar-b').firstElementChild).toHaveClass('outline-white');
    expect(screen.getByTestId('planning-gantt-bar-c').firstElementChild).toHaveClass('opacity-30');
  });
  it('資源の稼働時間を8/10/24Hで選び、保存中は再操作を止める', () => {
    const values = props();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    const group = screen.getByRole('group', { name: '305の1日の稼働時間' });
    expect(within(group).getByRole('button', { name: '8H' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(within(group).getByRole('button', { name: '10H' }));
    expect(values.onCapacityChange).toHaveBeenCalledWith('305', 10);
    const pendingCapacity = { ...values.capacity, capacityPending: true };
    rerender(<PlanningBoardGanttView {...values} capacity={pendingCapacity} />);
    expect(within(group).getByRole('button', { name: '24H' })).toBeDisabled();
  });
});

describe('forward PlanningBoardGanttView', () => {
  beforeEach(() => {
    localStorage.removeItem(CHAIN_VIEW_STORAGE_KEY);
    vi.stubGlobal('PointerEvent', TestPointerEvent);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => {
      const lane = document.querySelector('[data-gantt-lane-resource="305"]');
      return lane ? [lane] : [];
    }) });
  });
  afterEach(() => { Reflect.deleteProperty(document, 'elementsFromPoint'); vi.unstubAllGlobals(); vi.useRealTimers(); });
  function forwardProps(items = [item({ requiredMinutes: 60, alternateRank: 1 }), item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 })]) {
    const resourceMove = { onResourceReorder: vi.fn() };
    return { ...props(items), scale: 2, resourceMove,
      layout: buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'],
        dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 }) };
  }
  const missingHours = (itemId: string, fhincd = 'P1') => item({ itemId, fhincd, standardHoursMissing: true, processOrder: '710',
    requiredMinutes: null, requiredMinutesKnown: false, originalDueDate: '2026-10-15' });
  const withTags = (items: GrindingPlanningBoardItem[]) => {
    const values = forwardProps(items);
    return { ...values, layout: placeMissingHoursMarks(values.layout, (_, time) => nextWorkingStart(time, 8, true)) };
  };

  it('renders a read-only combined tag above a clickable order', () => {
    const values = withTags([item({ requiredMinutes: 60 }), missingHours('m'), missingHours('n', 'P2')]);
    render(<PlanningBoardGanttView {...values} />);
    const tag = screen.getByText('710 標準工数入力忘れ ×2');
    expect(tag).toHaveClass('pointer-events-none');
    expect(tag).toHaveAttribute('title', '710 標準工数入力忘れ ×2');
    expect(JSON.parse(tag.dataset.missingHoursMarks!)).toEqual(expect.arrayContaining(['m', 'n']));
    expect(screen.queryByTestId('planning-gantt-bar-m')).toBeNull();
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
  });

  it.each([360, 420])('shows a tail tag in exactly one folded row after %i working minutes from 09:00', minutes => {
    const values = withTags([item({ requiredMinutes: minutes }), { ...missingHours('m', 'P2'), originalDueDate: null }]);
    render(<PlanningBoardGanttView {...values} singleResourceCd="305" scale={1} />);
    const tag = screen.getByTestId('planning-gantt-missing-hours-m');
    expect(tag.closest('[data-gantt-window-row]')?.getAttribute('data-gantt-window-row')).toMatch(/:single:1$/);
    expect(tag.style.top).toBe('23px');
  });

  it.each(['scrollToNextLate', 'scrollToItem'] as const)('moves to a tag in a folded row with %s', method => {
    const values = withTags([item({ requiredMinutes: 420, originalDueDate: '2026-10-30' }), { ...missingHours('m', 'P2'), originalDueDate: method === 'scrollToItem' ? null : '2026-10-13' }]);
    const ref = { current: null as import('./PlanningBoardGanttView').PlanningBoardGanttHandle | null };
    render(<PlanningBoardGanttView {...values} ref={ref} singleResourceCd="305" scale={1} />);
    const row = screen.getByTestId('planning-gantt-missing-hours-m').closest('[data-gantt-window-row]')!;
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({ top: 900, bottom: 1000, left: 0, right: 0, width: 0, height: 100 } as DOMRect);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    act(() => { if (method === 'scrollToItem') ref.current!.scrollToItem('m'); else ref.current!.scrollToNextLate(); });
    expect(viewport.scrollTop).toBeGreaterThan(0);
  });

  it.each([true, false])('prefers the matching order for chips and triangles and otherwise uses the tag (matching=%s)', matching => {
    enableResourceChips();
    const missing = missingHours('m');
    const values = withTags([item({ fhincd: matching ? 'P1' : 'P2', requiredMinutes: 60 }), missing]);
    const chips = new Map([[planningBoardPartKey(missing), [{ rowId: 'm', resourceCd: '305', isCompleted: false }]]]);
    const nc = { id: 'nc', process: 'grinding' as const, discoveredOn: null, originDepartmentName: null, remarks: null,
      nonconformityContent: null, dispositionContent: null, correctiveContent1: null, correctiveContent2: null, partName: null, machineName: null };
    render(<PlanningBoardNonconformitiesContext.Provider value={new Map([['P1', [nc]]])}>
      <PlanningBoardProcessChipsContext.Provider value={chips}><PlanningBoardGanttView {...values} /></PlanningBoardProcessChipsContext.Provider>
    </PlanningBoardNonconformitiesContext.Provider>);
    const id = matching ? 'a' : 'm';
    expect(screen.getByTestId(`planning-gantt-chips-${id}`)).toBeInTheDocument();
    expect(screen.getByTestId(`planning-gantt-nonconformity-${id}`)).toBeInTheDocument();
  });

  it.each([[3, '2026-10-13T23:55:00.000Z'], [-3, '2026-10-13T23:35:00.000Z'], [-80, '2026-10-13T23:05:00.000Z']] as const)
    ('shifts only the mounted head and its lane with the right button (%i px)', (delta, expected) => {
      const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
      const next = item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 45, alternateRank: 2 });
      const parallel = item({ itemId: 'c', originalResourceCd: '306', fhincd: 'P3', requiredMinutes: 60,
        mountedResourceCd: '306', countingStartedAt: '2026-10-14T00:00:00.000Z' });
      const values = forwardProps([head, next, parallel]);
      const shiftHead = vi.fn();
      render(<PlanningBoardGanttView {...values} category="cutting" mount={{ disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
      const bar = (id: string) => screen.getByTestId(`planning-gantt-bar-${id}`);
      const left = (id: string) => parseFloat(bar(id).style.left);
      const before = ['a', 'b', 'c'].map(left);
      fireEvent.pointerDown(bar('a'), { clientX: 100, button: 2, buttons: 2 });
      expect(fireEvent.contextMenu(bar('a'))).toBe(false);
      fireEvent.pointerMove(bar('a'), { clientX: 100 + delta, buttons: 2 });
      expect(left('a') - before[0]!).toBeCloseTo(left('b') - before[1]!);
      expect(Math.sign(left('a') - before[0]!)).toBe(Math.sign(delta));
      expect(left('c')).toBe(before[2]);
      expect(shiftHead).not.toHaveBeenCalled();
      fireEvent.pointerUp(bar('a'), { clientX: 100 + delta, button: 2 });
      expect(shiftHead).toHaveBeenCalledExactlyOnceWith(head, expected);
      expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    });

  it('shifts a mounted head clipped by the one-day folded view', () => {
    const head = item({ requiredMinutes: 60, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
    const shiftHead = vi.fn();
    render(<PlanningBoardGanttView {...forwardProps([head])} category="cutting" singleResourceCd="305" scale={1}
      mount={{ disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar.style.left).toBe('0px');
    const width = parseFloat(bar.style.width);
    fireEvent.pointerDown(bar, { clientX: 100, button: 2, buttons: 2 });
    fireEvent.pointerMove(bar, { clientX: 116, buttons: 2 });
    expect(parseFloat(bar.style.width)).toBeGreaterThan(width);
    fireEvent.pointerUp(bar, { clientX: 116, button: 2 });
    expect(shiftHead).toHaveBeenCalledExactlyOnceWith(head, '2026-10-13T23:50:00.000Z');
  });

  it('keeps the browser menu off a mounted head while grabbing is briefly unavailable, and only there', () => {
    const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
    const next = item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 });
    const shiftHead = vi.fn();
    render(<PlanningBoardGanttView {...forwardProps([head, next])} category="cutting" mount={{ disabled: true, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const before = bar.style.left;
    fireEvent.pointerDown(bar, { clientX: 100, button: 2, buttons: 2 });
    expect(fireEvent.contextMenu(bar)).toBe(false);
    fireEvent.pointerMove(bar, { clientX: 140, buttons: 2 });
    fireEvent.pointerUp(bar, { clientX: 140, button: 2 });
    expect(bar.style.left).toBe(before);
    expect(shiftHead).not.toHaveBeenCalled();
    expect(fireEvent.contextMenu(screen.getByTestId('planning-gantt-bar-b'))).toBe(true);
  });

  it('keeps the browser menu on every bar of the grinding board', () => {
    const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
    render(<PlanningBoardGanttView {...forwardProps([head])} category="grinding" mount={{ disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead: vi.fn() }} />);
    expect(fireEvent.contextMenu(screen.getByTestId('planning-gantt-bar-a'))).toBe(true);
  });

  it.each([['a', false], ['b', true]] as const)('handles the context menu on mounted bar %s before its start arrives', (id, menuAllowed) => {
    const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: null });
    const next = item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2, mountedResourceCd: '305', countingStartedAt: null });
    const values = forwardProps([head, next]);
    const shiftHead = vi.fn();
    render(<PlanningBoardGanttView {...values} category="cutting" mount={{ disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
    expect(screen.getByTestId(`planning-gantt-mount-${id}`)).toBeInTheDocument();
    const bar = screen.getByTestId(`planning-gantt-bar-${id}`);
    fireEvent.pointerDown(bar, { clientX: 100, button: 2, buttons: 2 });
    expect(fireEvent.contextMenu(bar)).toBe(menuAllowed);
    fireEvent.pointerMove(bar, { clientX: 140, buttons: 2 });
    fireEvent.pointerUp(bar, { clientX: 140, button: 2 });
    expect(shiftHead).not.toHaveBeenCalled();
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
  });

  it('lets the next move start while the previous one is still saving', () => {
    const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
    const shiftHead = vi.fn();
    render(<PlanningBoardGanttView {...forwardProps([head])} category="cutting" mount={{ disabled: true, shiftDisabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, button: 2, buttons: 2 });
    fireEvent.pointerUp(bar, { clientX: 103, button: 2 });
    expect(shiftHead).toHaveBeenCalledExactlyOnceWith(head, '2026-10-13T23:55:00.000Z');
  });

  it('treats control+click as a right press on macOS', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
    const next = item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 });
    const values = forwardProps([head, next]);
    const shiftHead = vi.fn();
    render(<PlanningBoardGanttView {...values} category="cutting" mount={{ disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, button: 0, buttons: 1, ctrlKey: true });
    expect(fireEvent.contextMenu(bar, { ctrlKey: true })).toBe(false);
    fireEvent.pointerUp(bar, { clientX: 103, button: 0 });
    expect(shiftHead).toHaveBeenCalledExactlyOnceWith(head, '2026-10-13T23:55:00.000Z');
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('cancels a right drag and keeps the same mounted bar reorderable with the left button', () => {
    const head = item({ requiredMinutes: 60, alternateRank: 1, mountedResourceCd: '305', countingStartedAt: '2026-10-13T23:45:00.000Z' });
    const next = item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 });
    const values = forwardProps([head, next]);
    const shiftHead = vi.fn();
    render(<PlanningBoardGanttView {...values} category="cutting" mount={{ disabled: false, toggle: vi.fn(), setPallet: vi.fn(), shiftHead }} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const before = bar.style.left;
    fireEvent.pointerDown(bar, { clientX: 100, button: 2, buttons: 2 });
    fireEvent.pointerMove(bar, { clientX: 120, buttons: 2 });
    expect(bar.style.left).not.toBe(before);
    fireEvent.pointerCancel(bar);
    expect(bar.style.left).toBe(before);
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    fireEvent.pointerMove(bar, { clientX: 300 });
    fireEvent.pointerUp(bar, { clientX: 300 });
    expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(head, next, 'after');
    expect(shiftHead).not.toHaveBeenCalled();
  });

  describe('dragging across layout refreshes', () => {
    const entries = () => [item({ requiredMinutes: 60, alternateRank: 1 }), item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 })];
    const tickLayout = (items: GrindingPlanningBoardItem[]) => buildPlanningBoardGanttLayout({ items,
      mode: 'forward', allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'],
      dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T09:00:30+09:00'), scale: 2 });
    const startDrag = (source: 'pinned queue' | 'hover queue' | 'bar') => {
      if (source === 'bar') {
        const bar = screen.getByTestId('planning-gantt-bar-b');
        fireEvent.pointerDown(bar, { pointerId: 1, clientX: 100, clientY: 100, button: 0 });
        fireEvent.pointerMove(bar, { pointerId: 1, clientX: 10, clientY: 100 });
        return bar;
      }
      // Keep the anchor while removing b so the removal test checks the dragged item independently.
      hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
      if (source === 'pinned queue') fireEvent.pointerEnter(screen.getByRole('region', { name: /の次にやる順/ }), { pointerType: 'mouse' });
      return dragQueue('b', 10);
    };
    it.each(['pinned queue', 'hover queue', 'bar'] as const)('continues the %s drag after a 30-second tick', (source) => {
      const items = entries();
      const values = forwardProps(items);
      const { rerender } = render(<PlanningBoardGanttView {...values} />);
      const target = startDrag(source);
      expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
      rerender(<PlanningBoardGanttView {...values} layout={tickLayout(items)} />);
      expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
      fireEvent.pointerMove(target, { pointerId: 1, clientX: 0, clientY: 100 });
      expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
      fireEvent.pointerUp(target, { pointerId: 1, clientX: 0, clientY: 100 });
      expect(screen.queryByTestId('planning-gantt-drag-ghost')).not.toBeInTheDocument();
      expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ itemId: 'b' }), expect.objectContaining({ itemId: 'a' }), 'before');
    });
    it.each(['pinned queue', 'bar'] as const)('cancels the %s drag when the dragged item disappears', (source) => {
      const items = entries();
      const values = forwardProps(items);
      const { rerender } = render(<PlanningBoardGanttView {...values} />);
      startDrag(source);
      expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
      rerender(<PlanningBoardGanttView {...values} layout={tickLayout(items.filter((entry) => entry.itemId !== 'b'))} />);
      expect(screen.queryByTestId('planning-gantt-drag-ghost')).not.toBeInTheDocument();
      if (source === 'pinned queue') expect(screen.getByRole('region', { name: /の次にやる順/ })).toBeInTheDocument();
      expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    });
    it.each([
      ['pinned queue', 'arrivalPending'], ['pinned queue', 'isCompleted'],
      ['pinned queue', 'resource'], ['bar', 'arrivalPending'], ['bar', 'isCompleted'], ['bar', 'resource']
    ] as const)('cancels the %s drag when %s changes', (source, state) => {
      const items = entries();
      const values = forwardProps(items);
      const { rerender } = render(<PlanningBoardGanttView {...values} />);
      startDrag(source);
      expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
      const layout = tickLayout(items);
      const bar = layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars)).find((entry) => entry.item.itemId === 'b')!;
      if (state === 'arrivalPending') bar.arrivalPending = true;
      else if (state === 'resource') bar.resource = '306';
      else bar.item = { ...bar.item, isCompleted: true };
      rerender(<PlanningBoardGanttView {...values} layout={layout} />);
      expect(screen.queryByTestId('planning-gantt-drag-ghost')).not.toBeInTheDocument();
      expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    });
  });
  function BlankBoard({ clear, mode = 'forward', pinMode = false }: { clear: () => void; mode?: 'forward' | 'backward'; pinMode?: boolean }) {
    const items = [item({ requiredMinutes: 60 }), item({ itemId: 'b', processOrder: '20', requiredMinutes: 60 })];
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    return <PlanningBoardGanttView {...(mode === 'forward' ? forwardProps(items) : props(items))} singleResourceCd="305"
      pinMode={pinMode} selectedItemIds={selected} onClearSelection={() => { clear(); setSelected(new Set()); }}
      onToggleItem={(entry, checked) => setSelected(current => { const next = new Set(current); if (checked) next.add(entry.itemId); else next.delete(entry.itemId); return next; })} />;
  }
  const blankTap = (target: HTMLElement, delta = 0) => {
    fireEvent.pointerDown(target, { button: 0, clientX: 100, clientY: 20 });
    fireEvent.pointerUp(target, { button: 0, clientX: 100 + delta, clientY: 20 });
    fireEvent.click(target);
  };
  it.each(['forward', 'backward'] as const)('clears selected and sibling outlines on blank taps (%s)', mode => {
    const clear = vi.fn();
    render(<BlankBoard clear={clear} mode={mode} />);
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-a')[0]!);
    const visual = (id: string) => { const bar = screen.getAllByTestId(`planning-gantt-bar-${id}`)[0]!; return mode === 'backward' ? bar.firstElementChild! : bar; };
    expect(visual('a')).toHaveClass('outline-emerald-300');
    expect(visual('b')).toHaveClass('outline-white');
    if (mode === 'forward') expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    blankTap(screen.getByLabelText('ガントの日付と工程'), 7);
    expect(clear).toHaveBeenCalledOnce();
    expect(visual('a')).not.toHaveClass('outline-emerald-300');
    expect(visual('b')).not.toHaveClass('outline-white');
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    blankTap(screen.getByLabelText('ガントの日付と工程'));
    expect(clear).toHaveBeenCalledOnce();
  });
  it.each(['distance', 'return', 'cancel', 'middle', 'button', 'strip', 'bar-start', 'bar-end', 'no-down'])(
    'does not clear on %s gestures', reason => {
      const clear = vi.fn();
      render(<BlankBoard clear={clear} mode={reason === 'button' ? 'backward' : 'forward'} />);
      const bar = screen.getAllByTestId('planning-gantt-bar-a')[0]!;
      fireEvent.click(bar);
      const viewport = screen.getByLabelText('ガントの日付と工程');
      const target = reason === 'button' ? screen.getByRole('button', { name: '2時間戻る' })
        : reason === 'strip' ? screen.getByTestId('planning-gantt-chain-strip') : viewport;
      if (reason !== 'no-down') fireEvent.pointerDown(reason === 'bar-start' ? bar : target, { button: reason === 'middle' ? 1 : 0, clientX: 100, clientY: 20 });
      if (reason === 'return') fireEvent.pointerMove(target, { clientX: 108, clientY: 20 });
      if (reason === 'cancel') fireEvent.pointerCancel(target);
      fireEvent.pointerUp(reason === 'bar-end' ? bar : target, { button: reason === 'middle' ? 1 : 0, clientX: reason === 'distance' ? 108 : 100, clientY: 20 });
      expect(clear).not.toHaveBeenCalled();
      if (reason !== 'button') expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    }
  );
  it('前向きの標準工数入力忘れは70pxで全文titleを持ちチェーン操作を出さない', () => {
    const missing = item({ itemId: 'missing', processOrder: '710', standardHoursMissing: true, requiredMinutes: null, requiredMinutesKnown: false });
    const values = forwardProps([missing]);
    render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId('planning-gantt-bar-missing');
    expect(bar).toHaveStyle({ width: '70px' });
    expect(bar).toHaveAttribute('title', '710 標準工数入力忘れ');
    expect(bar).toHaveClass('border-dashed');
    expect(bar).toBeDisabled();
    fireEvent.click(bar);
    expect(values.onToggleItem).not.toHaveBeenCalled();
    expect(screen.queryByTestId('planning-gantt-chain-badge-missing')).not.toBeInTheDocument();
  });
  it('deselects a test bar and closes its strip on blank taps', () => {
    const test: import('@raspi-system/shared-types').GrindingPlanningBoardTestBar = {
      kind: 'test', itemId: 'test:blank', itemRevision: 'r1', version: 1, sequence: 1,
      name: 'テスト1', resourceCd: '305', minutes: 30, alternateRank: 1, isCompleted: false, completedAt: null, deletedAt: null
    };
    const select = vi.fn(); const anchor = vi.fn();
    function Board() {
      const [selected, setSelected] = useState(true);
      return <PlanningBoardGanttView {...forwardProps()} singleResourceCd="305" onTestBarAnchorChange={anchor}
        testBarControls={{ bars: [test], nextSequence: 2, selectedId: selected ? test.itemId : null, selectedBar: selected ? test : null,
          select: (item, checked) => { select(item, checked); setSelected(checked); }, disabled: false,
          create: vi.fn(), remove: vi.fn(), complete: vi.fn(), rename: vi.fn(), accept: vi.fn(), undo: vi.fn() }} />;
    }
    render(<Board />);
    expect(screen.getByRole('button', { name: '消す' })).toBeInTheDocument();
    blankTap(screen.getByLabelText('ガントの日付と工程'));
    expect(select).toHaveBeenCalledExactlyOnceWith(test, false);
    expect(anchor).toHaveBeenCalledExactlyOnceWith(null);
    expect(screen.queryByRole('button', { name: '消す' })).not.toBeInTheDocument();
    blankTap(screen.getByLabelText('ガントの日付と工程'));
    expect(anchor).toHaveBeenCalledOnce();
  });
  it('does not clear while pinning', () => {
    const clear = vi.fn();
    render(<PlanningBoardGanttView {...forwardProps()} selectedItemIds={new Set(['a'])} pinMode onClearSelection={clear} />);
    blankTap(screen.getByLabelText('ガントの日付と工程'));
    expect(clear).not.toHaveBeenCalled();
  });
  it('only closes an open forward queue on the first blank tap', () => {
    const clear = vi.fn();
    render(<PlanningBoardGanttView {...forwardProps()} selectedItemIds={new Set(['a'])} onClearSelection={clear} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    expect(document.querySelector('[data-forward-queue]')).not.toBeNull();
    blankTap(screen.getByLabelText('ガントの日付と工程'));
    expect(document.querySelector('[data-forward-queue]')).toBeNull();
    expect(clear).not.toHaveBeenCalled();
    blankTap(screen.getByLabelText('ガントの日付と工程'));
    expect(clear).toHaveBeenCalledOnce();
  });
  it('keeps chain navigation on the current machine during an order preview without queuing a jump', () => {
    const values = forwardProps([item({ requiredMinutes: 60 }), item({ itemId: 'b', originalResourceCd: '306', processOrder: '20', requiredMinutes: 60 })]);
    const change = vi.fn(); const navigate = vi.fn();
    const { rerender } = render(<PlanningBoardGanttView {...values} singleResourceCd="305" machineSelectionLocked onSingleResourceChange={change} onNavigateBar={navigate} />);
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-a')[0]!);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    const scroll = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scroll });
    const strip = within(screen.getByTestId('planning-gantt-chain-strip'));
    fireEvent.click(strip.getByRole('button', { name: /工順.*305/ }));
    expect(scroll).toHaveBeenCalledOnce();
    scroll.mockClear();
    fireEvent.click(strip.getByRole('button', { name: /工順.*306/ }));
    expect(change).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(scroll).not.toHaveBeenCalled();
    rerender(<PlanningBoardGanttView {...values} singleResourceCd="306" onSingleResourceChange={change} />);
    expect(scroll).not.toHaveBeenCalled();
  });
  it.each(['piece', 'row'] as const)('notches a single forward segment only for pieces (%s)', (kind) => {
    render(<PlanningBoardGanttView {...forwardProps([item({ kind, requiredMinutes: 60 })])} />);
    expect(screen.getByTestId('planning-gantt-bar-a').style.clipPath).toBe(kind === 'piece' ? pieceNotchClipPath({ left: true, right: true }) : '');
  });
  it('notches both ends of an unknown-duration forward piece', () => {
    render(<PlanningBoardGanttView {...forwardProps([item({ kind: 'piece', requiredMinutesKnown: false })])} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar.style.width).toBe('70px');
    expect(bar.style.clipPath).toBe(pieceNotchClipPath({ left: true, right: true }));
  });
  it('notches only the outer ends of forward pieces split across breaks', () => {
    render(<PlanningBoardGanttView {...forwardProps([item({ kind: 'piece', requiredMinutes: 480 })])} />);
    const segments = screen.getAllByTestId(/^planning-gantt-bar-a/);
    expect(segments.length).toBeGreaterThan(2);
    segments.forEach((segment, index) => {
      expect(segment.style.clipPath).toBe(pieceNotchClipPath({ left: index === 0, right: index === segments.length - 1 }) ?? '');
    });
  });
  it('omits notches on narrow forward end segments', () => {
    const values = forwardProps([item({ kind: 'piece', requiredMinutes: 480 })]);
    const segments = values.layout.groups[0]!.rows[0]!.bars[0]!.segments!;
    for (const index of [0, segments.length - 1]) segments[index]!.end = segments[index]!.start + 1 / 1440;
    render(<PlanningBoardGanttView {...values} />);
    const buttons = screen.getAllByTestId(/^planning-gantt-bar-a/);
    for (const button of [buttons[0]!, buttons.at(-1)!]) {
      expect(parseFloat(button.style.width)).toBeLessThan(16);
      expect(button.style.clipPath).toBe('');
    }
  });
  function laterProps(special = false) {
    const values = forwardProps([item({ requiredMinutes: 60, alternateRank: 1,
      specialDue: special ? { kind: 'today', expiresAt: '2026-10-14T15:00:00Z' } : undefined }),
    item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 }),
    item({ itemId: 'c', fhincd: 'P3', requiredMinutes: 60, alternateRank: 3 })]);
    const bars = values.layout.groups[0]!.rows[0]!.bars;
    // Keep two jobs beyond even the two-day viewport.
    for (const [index, bar] of bars.entries()) {
      bar.start = values.layout.today + (index === 0 ? 9 / 24 : 4 + index);
      bar.end = bar.start + 1 / 24;
      bar.segments = [{ start: bar.start, end: bar.end }];
    }
    return values;
  }
  it('shows one chip line on queue cards, folding done chips, also for not-yet-arrived items', () => {
    const values = laterProps();
    for (const bar of values.layout.groups[0]!.rows[0]!.bars) bar.arrivalPending = true;
    const target = values.layout.groups[0]!.rows[0]!.bars[1]!.item;
    const chips = new Map([[planningBoardPartKey(target), [
      { rowId: 'd1', resourceCd: '100', isCompleted: true }, { rowId: 'd2', resourceCd: '200', isCompleted: true },
      { rowId: 'active', resourceCd: '305', isCompleted: false }
    ]]]);
    render(<PlanningBoardProcessChipsContext.Provider value={chips}><PlanningBoardGanttView {...values} /></PlanningBoardProcessChipsContext.Provider>);
    fireEvent.click(screen.getByRole('button', { name: '305の先の待ち' }));
    const strip = screen.getByTestId('planning-forward-queue-chips-b');
    expect(strip).toHaveTextContent('済2305');
    expect(screen.queryByTestId('planning-forward-queue-chips-c')).toBeNull();
  });
  it('opens the full pinned queue from the edge and updates the edge on scroll', async () => {
    render(<PlanningBoardGanttView {...laterProps()} />);
    const column = screen.getByRole('button', { name: '305の先の待ち' });
    expect(column.style.width).toBe('14px');
    fireEvent.click(column);
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    expect(panel).toHaveAttribute('data-pinned', 'true');
    expect(panel).toHaveClass('border-2', 'border-amber-400');
    expect(within(panel).getAllByTestId(/planning-forward-queue-card-/)).toHaveLength(3);
    expect(screen.getByTestId('planning-forward-queue-card-b')).toHaveClass('outline-amber-400');
    expect(screen.getByTestId('planning-forward-queue-card-a').style.borderTop).toBe('');
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    vi.useRealTimers();
    expect(screen.getByTestId('planning-forward-queue-card-b')).toHaveClass('outline-amber-400');
    const viewport = screen.getByLabelText('ガントの日付と工程');
    viewport.scrollLeft = 100000;
    fireEvent.scroll(viewport);
    await waitFor(() => expect(screen.queryByRole('button', { name: '305の先の待ち' })).toBeNull());
    expect(panel).toBeInTheDocument();
  });
  it('moves a queue card onto another permitted lane', () => {
    const values = laterProps();
    const other = structuredClone(values.layout.groups[0]!);
    other.key = other.resource = other.label = '306';
    other.rows[0]!.key = '306';
    for (const bar of other.rows[0]!.bars) { bar.resource = '306'; bar.item.itemId = `other-${bar.item.itemId}`; }
    values.layout.groups.push(other);
    const onResourceMove = vi.fn();
    render(<PlanningBoardGanttView {...values} resourceMove={{ ...values.resourceMove, onResourceMove, canMoveResource: () => true }} />);
    fireEvent.click(screen.getByRole('button', { name: '305の先の待ち' }));
    const card = screen.getByTestId('planning-forward-queue-card-b');
    vi.mocked(document.elementsFromPoint).mockReturnValue([document.querySelector('[data-gantt-lane-resource="306"]')!]);
    fireEvent.pointerDown(card, { clientX: 100, clientY: 100, button: 0 });
    fireEvent.pointerMove(card, { clientX: 0, clientY: 20 });
    expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
    fireEvent.pointerUp(card, { clientX: 0, clientY: 20 });
    expect(onResourceMove).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'b' }), '306', expect.objectContaining({ itemId: 'other-a' }), 'before', undefined, expect.anything());
  });
  it('blocks gantt drops over the queue for both bar and card drags', () => {
    const values = laterProps();
    const onResourceMove = vi.fn();
    render(<PlanningBoardGanttView {...values} resourceMove={{ ...values.resourceMove, onResourceMove }} />);
    fireEvent.click(screen.getByRole('button', { name: '305の先の待ち' }));
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    const card = screen.getByTestId('planning-forward-queue-card-b');
    const lane = document.querySelector('[data-gantt-lane-resource="305"]')!;
    vi.mocked(document.elementsFromPoint).mockReturnValue([card, panel, lane]);
    for (const source of [card, screen.getByTestId('planning-gantt-bar-a')]) {
      fireEvent.pointerDown(source, { clientX: 100, clientY: 100, button: 0 });
      fireEvent.pointerMove(source, { clientX: 0, clientY: 120 });
      expect(screen.queryByTestId('planning-gantt-insertion')).toBeNull();
      fireEvent.pointerUp(source, { clientX: 0, clientY: 120 });
    }
    expect(onResourceMove).not.toHaveBeenCalled();
  });
  it('toggles pins without chain focus, selection or drag, and marks pinned segments', () => {
    vi.useFakeTimers();
    const values = forwardProps([item({ orderPinned: true, requiredMinutes: 600 })]);
    const onTogglePin = vi.fn();
    const { rerender } = render(<PlanningBoardGanttView {...values} pinMode onTogglePin={onTogglePin} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar).toHaveAttribute('data-gantt-pinned', 'true');
    expect(bar.style.boxShadow).toBe('inset 0 0 0 3px rgb(251 191 36)');
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    act(() => vi.advanceTimersByTime(600));
    fireEvent.pointerUp(bar, { clientX: 100 });
    fireEvent.click(bar);
    expect(onTogglePin).toHaveBeenCalledOnce();
    expect(values.onToggleItem).not.toHaveBeenCalled();
    expect(screen.queryByRole('region', { name: '工程のつながり' })).not.toBeInTheDocument();
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    fireEvent.pointerUp(bar, { clientX: 400 });
    fireEvent.click(bar);
    expect(onTogglePin).toHaveBeenCalledOnce();
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    rerender(<PlanningBoardGanttView {...values} onTogglePin={onTogglePin} />);
    expect(bar).toHaveAttribute('data-gantt-pinned', 'true');
    fireEvent.click(bar);
    expect(screen.getByRole('region', { name: '工程のつながり' })).toBeInTheDocument();
    rerender(<PlanningBoardGanttView {...values} disabled pinMode onTogglePin={onTogglePin} />);
    fireEvent.click(bar);
    expect(onTogglePin).toHaveBeenCalledOnce();
  });
  it('draws hatched breaks only in pausing lanes and toggles the per-machine flag', () => {
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    const bands = screen.getAllByTestId('planning-gantt-break');
    expect(bands).toHaveLength(3);
    for (const band of bands) {
      expect(band.closest('[data-testid="planning-forward-lane-305"]')).not.toBeNull();
      expect(band.style.background).toContain('repeating-linear-gradient');
      expect(band).toHaveClass('pointer-events-none', 'opacity-80');
    }
    const toggle = screen.getByRole('button', { name: '休憩' });
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(values.onBreaksChange).toHaveBeenLastCalledWith('305', true);
    const runningCapacity = { ...values.capacity, runsThroughBreaks: new Set(['305']) };
    rerender(<PlanningBoardGanttView {...values} capacity={runningCapacity} />);
    expect(screen.queryByTestId('planning-gantt-break')).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(toggle);
    expect(values.onBreaksChange).toHaveBeenLastCalledWith('305', false);
    const fullDayCapacity = { ...values.capacity, dailyHoursByResource: { '305': 24 } as const };
    rerender(<PlanningBoardGanttView {...values} capacity={fullDayCapacity} />);
    expect(toggle).toBeDisabled();
    expect(toggle).toHaveClass('disabled:opacity-40');
    expect(screen.queryByTestId('planning-gantt-break')).not.toBeInTheDocument();
    const pendingCapacity = { ...values.capacity, capacityPending: true };
    rerender(<PlanningBoardGanttView {...values} capacity={pendingCapacity} />);
    expect(toggle).toBeDisabled();
  });
  it('shows the part name and 続き on later working-period segments', () => {
    render(<PlanningBoardGanttView {...forwardProps([item({ requiredMinutes: 480 })])} scale={1} />);
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveTextContent('部品26-1001');
    expect(screen.getByTestId('planning-gantt-bar-a-segment-1')).toHaveTextContent(/^部品続き$/);
    expect(screen.getByTestId('planning-gantt-bar-a-segment-1')).toHaveClass('border-dashed');
  });
  it.each([1, 2, 4, 7, 14, 28, 56])('renders only the selected resource in full-width folded rows at scale %i', (scale) => {
    const entries = [item({ requiredMinutes: 1200 }), item({ itemId: 'other', originalResourceCd: '306', fhincd: 'OTHER', requiredMinutes: 60 })];
    const values = forwardProps(entries);
    const onOpenSingleResourcePicker = vi.fn();
    render(<PlanningBoardGanttView {...values} scale={scale} singleResourceCd="305" onOpenSingleResourcePicker={onOpenSingleResourcePicker} />);
    expect(screen.queryByTestId('planning-gantt-bar-other')).toBeNull();
    const rows = document.querySelectorAll<HTMLElement>('[data-gantt-window-row]');
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(new Set([...rows].map((row) => row.dataset.ganttWindowRow)).size).toBe(rows.length);
    for (const row of rows) expect(row.querySelector('[data-gantt-track]')).toHaveStyle({ width: '1120px' });
    expect(document.querySelector('[data-gantt-lane-label]')).toBeNull();
    if (scale >= 2) expect(screen.getAllByTestId('planning-single-day-tick').length).toBeGreaterThan(0);
    else {
      expect(within(rows[0]!).getAllByTestId('planning-single-date')[0]).toHaveTextContent(/^\d+\/\d+\(.\)$/);
      expect(rows[0]!.querySelector('[data-gantt-decoration="offHourBands"]')).toBeNull();
      expect(within(rows[1]!).getAllByText(/^\d+(:\d+)?時$/).length).toBeGreaterThan(0);
      const hours = [...rows].flatMap((row) => [...row.querySelectorAll('span.border-l')]).filter((node) => !node.hasAttribute('data-testid'));
      expect(hours.length).toBeGreaterThan(0);
      for (const hour of hours) expect(hour).toHaveClass('border-transparent');
    }
    const head = screen.getByTestId('planning-single-resource-head');
    expect(head).toHaveClass('h-10');
    expect(within(head).getByRole('button', { name: '8H' })).toHaveClass('h-8');
    fireEvent.click(within(head).getByRole('button', { name: '1台の資源CDを選ぶ' }));
    expect(onOpenSingleResourcePicker).toHaveBeenCalledWith(within(head).getByRole('button', { name: '1台の資源CDを選ぶ' }));
  });
  it('keeps the single-resource scroll position on clock ticks and resets it for another scale', () => {
    const values = forwardProps();
    const later = { ...values.layout, now: values.layout.now! + 30 / (24 * 60 * 60) };
    const { rerender } = render(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305" />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    viewport.scrollTop = 200;
    rerender(<PlanningBoardGanttView {...values} layout={later} scale={1} singleResourceCd="305" />);
    expect(viewport.scrollTop).toBe(200);
    rerender(<PlanningBoardGanttView {...values} layout={later} scale={2} singleResourceCd="305" />);
    expect(viewport.scrollTop).toBe(0);
  });
  it.each([8, 10, 24] as const)('keeps every row counted from the origin at %iH, with keys that do not change as now passes the first row', (hours) => {
    const values = forwardProps();
    const capacity = { ...values.capacity, dailyHoursByResource: { '305': hours } };
    const origin = nextWorkingStart(values.layout.now!, hours, true);
    const windows = buildSingleResourceWindows(origin, values.layout.end, 1, hours);
    const { rerender } = render(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305"
      capacity={capacity} layout={{ ...values.layout, now: windows[0]!.end - 1 / 86400 }} />);
    const rowKeys = () => [...document.querySelectorAll<HTMLElement>('[data-gantt-window-row]')].map((row) => row.dataset.ganttWindowRow);
    expect(rowKeys()[0]).toContain(':single:0');
    expect(rowKeys().slice(0, 3)).toEqual(['0', '1', '2'].map((key) => `305:single:${key}`));
    rerender(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305"
      capacity={capacity} layout={{ ...values.layout, now: windows[0]!.end }} />);
    expect(rowKeys()[0]).toContain(':single:0');
    expect(rowKeys().slice(0, 3)).toEqual(['0', '1', '2'].map((key) => `305:single:${key}`));
  });
  it('keeps the same first row element on the next clock update inside the row', () => {
    vi.useFakeTimers();
    const values = forwardProps();
    const origin = nextWorkingStart(values.layout.now!, 8, true);
    vi.setSystemTime(new Date((origin + 60 / 1440 - 9 / 24) * 86400000 - 15000));
    const draw = () => <PlanningBoardGanttView {...values} scale={1} singleResourceCd="305"
      layout={{ ...values.layout, now: (Date.now() + 9 * 3600000) / 86400000 }} />;
    const { rerender } = render(draw());
    const first = document.querySelector('[data-gantt-window-row]')!;
    act(() => vi.advanceTimersByTime(30000));
    rerender(draw());
    expect(first).toBeInTheDocument();
    expect(document.querySelector('[data-gantt-window-row]')).toBe(first);
  });
  it('starts the first calendar row at the origin, never at an earlier display day', () => {
    const values = forwardProps();
    const { container } = render(<PlanningBoardGanttView {...values} scale={2} singleResourceCd="305"
      layout={{ ...values.layout, today: values.layout.today - 4, now: values.layout.today + 0.5 }} />);
    const rows = container.querySelectorAll<HTMLElement>('[data-gantt-window-row]');
    expect(rows[0]!.dataset.ganttWindowRow).toContain(':single:0');
  });
  it('skips late bars in hidden rows and jumps to the first remaining segment, then safely does nothing if all rows elapsed', () => {
    const values = forwardProps([item({ requiredMinutes: 60, originalDueDate: '2026-10-13', alternateRank: 1 }),
      item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 600, originalDueDate: '2026-10-13', alternateRank: 2 })]);
    const windows = buildSingleResourceWindows(nextWorkingStart(values.layout.now!, 8, true), values.layout.end, 1, 8);
    const ref = { current: null as import('./PlanningBoardGanttView').PlanningBoardGanttHandle | null };
    const draw = (now: number) => <PlanningBoardGanttView {...values} ref={ref} scale={1} singleResourceCd="305"
      layout={{ ...values.layout, now }} />;
    const { rerender } = render(draw(windows[0]!.end));
    expect(values.layout.lateCount).toBe(2);
    expect(screen.queryByTestId('planning-gantt-bar-a')).not.toBeInTheDocument();
    const target = screen.getAllByTestId('planning-gantt-bar-b')[0]!.closest('[data-gantt-window-row]')!;
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 300 } as DOMRect);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    act(() => ref.current!.scrollToNextLate());
    expect(viewport.scrollTop).toBeGreaterThan(0);
    rerender(draw(values.layout.end + 1));
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    viewport.scrollTop = 123;
    viewport.scrollLeft = 45;
    act(() => ref.current!.scrollToNextLate());
    expect(viewport.scrollTop).toBe(123);
    expect(viewport.scrollLeft).toBe(45);
    expect(values.layout.lateCount).toBe(2);
  });
  it.each(['forward', 'backward'] as const)('keeps all-resource and backward rows when time advances in %s mode', (mode) => {
    const values = mode === 'forward' ? forwardProps() : props();
    const draw = (now: number) => <PlanningBoardGanttView {...values} singleResourceCd={mode === 'backward' ? '305' : null}
      layout={{ ...values.layout, now }} />;
    const { rerender } = render(draw(values.layout.today));
    const rows = [...document.querySelectorAll('[data-testid^="planning-gantt-bar-"]')];
    expect(rows.length).toBeGreaterThan(0);
    rerender(draw(values.layout.end + 1));
    expect([...document.querySelectorAll('[data-testid^="planning-gantt-bar-"]')]).toEqual(rows);
    expect(screen.getByTestId('planning-gantt-bar-a')).toBeInTheDocument();
  });
  it('keeps cross-resource predecessor timing and clips a long item into distinct registered rows', () => {
    const entries = [item({ itemId: 'pre', originalResourceCd: '306', processOrder: '10', requiredMinutes: 600 }),
      item({ processOrder: '20', requiredMinutes: 1200 })];
    const values = forwardProps(entries);
    render(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305" />);
    const original = values.layout.groups.find((group) => group.resource === '305')!.rows[0]!.bars[0]!;
    expect(original.start).toBeGreaterThan(values.layout.today + 1);
    const bars = screen.getAllByTestId('planning-gantt-bar-a');
    expect(bars.length).toBeGreaterThan(1);
    for (const bar of bars) expect(bar.closest('[data-gantt-window-row]')?.getAttribute('data-gantt-window-row')).toContain(':single:');
    const firstRow = bars[0]!.closest('[data-gantt-window-row]');
    expect(firstRow).not.toBe(document.querySelector('[data-gantt-window-row]'));
    expect(screen.queryByTestId('planning-gantt-bar-pre')).toBeNull();
  });
  it.each([false, true])('keeps two-machine drag within its pane when resource movement is disallowed (cross machine=%s)', (crossMachine) => {
    vi.useFakeTimers();
    const entries = [item({ originalResourceCd: '021', requiredMinutes: 60, alternateRank: 1 }),
      item({ itemId: 'b', originalResourceCd: crossMachine ? '022' : '021', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2 }),
      item({ itemId: 'c', originalResourceCd: '022', fhincd: 'P3', requiredMinutes: 60 })];
    const values = forwardProps(entries);
    const onResourceMove = vi.fn();
    render(<PlanningBoardGanttDisplay {...values} scale={1} singleResourceCd="021+022"
      focusedSeiban={null} onFocusedSeibanChange={vi.fn()} resourceMove={{ ...values.resourceMove, onResourceMove, canMoveResource: () => false }} />);
    const source = screen.getAllByTestId('planning-gantt-bar-a')[0]!;
    const target = screen.getAllByTestId('planning-gantt-bar-b')[0]!;
    vi.mocked(document.elementsFromPoint).mockReturnValue([target]);
    fireEvent.pointerDown(source, { clientX: 0, clientY: 20, button: 0 });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerMove(source, { clientX: 900, clientY: 150 });
    if (crossMachine) expect(screen.queryByTestId('planning-gantt-insertion')).toBeNull();
    else expect(screen.getByTestId('planning-gantt-insertion')).toBeInTheDocument();
    fireEvent.pointerUp(source, { clientX: 900, clientY: 150 });
    expect(onResourceMove).not.toHaveBeenCalled();
    if (crossMachine) expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    else expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(entries[0], entries[1], 'after');
  });
  it('reorders across working-minute windows after a long press, showing insertion only on the target row', () => {
    vi.useFakeTimers();
    const entries = [item({ requiredMinutes: 360, alternateRank: 1 }), item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 240, alternateRank: 2 })];
    const values = forwardProps(entries);
    render(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305" />);
    const bar = screen.getAllByTestId('planning-gantt-bar-a')[0]!;
    const target = screen.getAllByTestId('planning-gantt-bar-b').at(-1)!;
    expect(bar.closest('[data-gantt-window-row]')).not.toBe(target.closest('[data-gantt-window-row]'));
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    fireEvent.pointerDown(bar, { clientX: 0, clientY: 20, button: 0 });
    act(() => vi.advanceTimersByTime(500));
    expect(values.onToggleItem).toHaveBeenCalledWith(entries[0], true);
    fireEvent.pointerMove(bar, { clientX: 900, clientY: 150 });
    const insertion = screen.getByTestId('planning-gantt-insertion');
    expect(insertion.closest('[data-gantt-window-row]')).toBe(target.closest('[data-gantt-window-row]'));
    fireEvent.pointerUp(bar, { clientX: 900, clientY: 150 });
    expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(entries[0], entries[1], 'after');
  });
  it('highlights the shelf tile of the tapped bar while its chain is open, without selecting it', () => {
    const values = forwardProps();
    render(<PlanningBoardGanttView {...values} scale={1} category="grinding" colorBySeiban />);
    expect(screen.getByTestId('planning-shelf-tile-b')).not.toHaveAttribute('data-highlighted');
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-b')[0]!);
    expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    expect(screen.getByTestId('planning-shelf-tile-b')).toHaveAttribute('data-highlighted');
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-b')[0]!);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-shelf-tile-b')).not.toHaveAttribute('data-highlighted');
  });
  it('tap selects the original item and opens the chain; pin mode keeps its callback', () => {
    const values = forwardProps();
    const onTogglePin = vi.fn();
    const { rerender } = render(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305" onTogglePin={onTogglePin} />);
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-a')[0]!);
    expect(values.onToggleItem).toHaveBeenCalledWith(values.layout.groups[0]!.rows[0]!.bars[0]!.item, true);
    expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    rerender(<PlanningBoardGanttView {...values} scale={1} singleResourceCd="305" onTogglePin={onTogglePin} pinMode />);
    fireEvent.click(screen.getAllByTestId('planning-gantt-bar-a')[0]!);
    expect(onTogglePin).toHaveBeenCalledOnce();
  });
  describe('returning a bar to the seiban shelf (grinding)', () => {
    const release = (entries: GrindingPlanningBoardItem[], x: number, category = 'grinding' as const, arrivalPending = false) => {
      vi.useFakeTimers();
      const onArrivalChange = vi.fn().mockResolvedValue(true);
      const onFirstProcessArrivalChange = vi.fn().mockResolvedValue(true);
      render(<PlanningBoardGanttView {...forwardProps(entries)} category={category} colorBySeiban singleResourceCd="305"
        onArrivalChange={onArrivalChange} onFirstProcessArrivalChange={onFirstProcessArrivalChange} arrivalPending={arrivalPending} />);
      vi.spyOn(screen.getByTestId('planning-seiban-shelf'), 'getBoundingClientRect').mockReturnValue({ left: 0, right: 500, top: 300, bottom: 400 } as DOMRect);
      Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => []) });
      const bar = screen.getAllByTestId('planning-gantt-bar-a')[0]!;
      fireEvent.pointerDown(bar, { clientX: 0, clientY: 20, button: 0 });
      act(() => vi.advanceTimersByTime(500));
      fireEvent.pointerMove(bar, { clientX: x, clientY: 350 });
      fireEvent.pointerUp(bar, { clientX: x, clientY: 350 });
      return { onArrivalChange, onFirstProcessArrivalChange };
    };
    const arrived = item({ requiredMinutes: 60, manualArrivalDate: '2026-10-13' });
    it('undoes the manual arrival when released over the shelf', () => {
      const { onArrivalChange, onFirstProcessArrivalChange } = release([arrived], 300);
      expect(onArrivalChange).toHaveBeenCalledExactlyOnceWith(arrived, false);
      expect(onFirstProcessArrivalChange).not.toHaveBeenCalled();
    });
    it('clears the first-process arrival when released over the shelf', () => {
      const first = item({ requiredMinutes: 60, isFirstProcess: true, firstProcessState: 'arrived' });
      const { onArrivalChange, onFirstProcessArrivalChange } = release([first], 300);
      expect(onFirstProcessArrivalChange).toHaveBeenCalledExactlyOnceWith(first, null);
      expect(onArrivalChange).not.toHaveBeenCalled();
    });
    it.each([['no manual arrival', [item({ requiredMinutes: 60 })], 300], ['released outside the shelf', [arrived], 700],
      ['first process not arrived', [item({ requiredMinutes: 60, isFirstProcess: true, firstProcessState: 'excluded' })], 300]] as const)
    ('does nothing for %s', (_name, entries, x) => {
      const { onArrivalChange, onFirstProcessArrivalChange } = release([...entries], x);
      expect(onArrivalChange).not.toHaveBeenCalled();
      expect(onFirstProcessArrivalChange).not.toHaveBeenCalled();
    });
    it('takes the release while another arrival is saving', () => {
      const { onArrivalChange } = release([arrived], 300, 'grinding', true);
      expect(onArrivalChange).toHaveBeenCalledExactlyOnceWith(arrived, false);
    });
  });
  const chainItems = () => [item({ itemId: 'b', processOrder: '20', originalResourceCd: '306', requiredMinutes: 60 }),
    item({ processOrder: '2', requiredMinutes: 480 }), item({ itemId: 'c', fhincd: 'P2', requiredMinutes: 60 })];
  const tap = (bar: HTMLElement) => {
    fireEvent.pointerDown(bar, { clientX: 100, clientY: 20, button: 0 });
    fireEvent.pointerUp(bar, { clientX: 107, clientY: 20 });
    fireEvent.click(bar);
  };
  function PieceGantt({ singleResourceCd, items, mode = 'forward', createEnabled = true, enabled = true, cutting = true, disabled = false, stripOnly = false, pieceDisabled = false, resourceView = true, completionPendingParentIds, changePieces = vi.fn() }: {
    singleResourceCd?: string; items: GrindingPlanningBoardItem[]; mode?: 'forward' | 'backward'; createEnabled?: boolean; enabled?: boolean; cutting?: boolean; disabled?: boolean;
    pieceDisabled?: boolean; resourceView?: boolean; stripOnly?: boolean; completionPendingParentIds?: ReadonlySet<string>; changePieces?: (items: GrindingPlanningBoardItem[], quantities?: number[]) => Promise<void>;
  }) {
    const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
    const actions = usePlanningBoardPieceActions({ createEnabled, enabled, resourceCategories: { '305': cutting ? 'cutting' : 'grinding' },
      selectedItems: items.filter((entry) => selected.has(entry.itemId)), changePieces, completionPendingParentIds });
    return <PlanningBoardPiecesContext.Provider value={actions}>
      {stripOnly ? <PlanningBoardChainStrip pieceDisabled={pieceDisabled} bottom={0} bars={props(items).layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars))} resourceNameMap={{}} selectedItemIds={selected} currentItemId={null} onStep={vi.fn()} onClose={vi.fn()} disabled={disabled} /> : <PlanningBoardGanttView {...(mode === 'forward' ? forwardProps(items) : props(items))} disabled={disabled}
        singleResourceCd={singleResourceCd} pieceDisabled={pieceDisabled} resourceView={resourceView} onCompleteToggle={vi.fn()} selectedItemIds={selected} onToggleItem={(entry, checked) => setSelected((previous) => {
          const next = new Set(previous); if (checked) next.add(entry.itemId); else next.delete(entry.itemId); return next;
        })} />}
    </PlanningBoardPiecesContext.Provider>;
  }
  it.each([
    ['available', {}, {}, true], ['quantity one', { plannedQuantity: 1 }, {}, false],
    ['completed', { isCompleted: true }, {}, false], ['warning', { quantityWarning: 'INVALID_PLANNED_QUANTITY' }, {}, false],
    ['unassigned', { fseiban: '********' }, {}, false], ['creation off', {}, { createEnabled: false }, false],
    ['disabled', {}, { disabled: true }, true], ['actions off', {}, { enabled: false }, false], ['grinding', {}, { cutting: false }, false], ['original or special due', {}, { pieceDisabled: true }, true]
  ] as const)('shows only operable strip quantities: %s', (_name, overrides, options, visible) => {
    render(<PieceGantt stripOnly items={[item({ plannedQuantity: 12, ...overrides })]} {...options} />);
    const strip = screen.getByTestId('planning-gantt-chain-strip');
    expect(within(strip).queryByRole('button', { name: /の数量/ }) !== null).toBe(visible);
    if (visible) expect(within(strip).getByRole('button', { name: /の数量/ })).toHaveClass('border-2', 'border-sky-400', 'bg-sky-900');
    else expect(within(strip).queryByText(/個|／/)).not.toBeInTheDocument();
  });
  it.each(['forward', 'backward'] as const)('keeps the same disabled quantity button while saving in %s mode', (mode) => {
    const items = [item({ plannedQuantity: 12 })];
    const { rerender } = render(<PieceGantt items={items} mode={mode} />);
    if (mode === 'forward') tap(screen.getByTestId('planning-gantt-bar-a'));
    else fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    const button = screen.getByRole('button', { name: /の数量/ });
    expect(button).toBeEnabled();
    rerender(<PieceGantt items={items} mode={mode} disabled />);
    expect(screen.getByRole('button', { name: /の数量/ })).toBe(button);
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    rerender(<PieceGantt items={items} mode={mode} />);
    expect(screen.getByRole('button', { name: /の数量/ })).toBe(button);
    expect(button).toBeEnabled();
  });
  it.each(['forward', 'backward'] as const)('disables quantities for the completing parent only in %s mode', (mode) => {
    const items = ['a', 'b', 'other'].map((id) => item({ itemId: `piece:${id}`, kind: 'piece',
      parentItemId: id === 'other' ? 'other-parent' : 'parent', plannedQuantity: 3, parentPlannedQuantity: 6, requiredMinutes: 60 }));
    const draw = (parents: ReadonlySet<string>) => <PieceGantt items={items} mode={mode} completionPendingParentIds={parents} />;
    const { rerender } = render(draw(new Set()));
    const focus = (id: string) => {
      const bar = screen.getByTestId(`planning-gantt-bar-piece:${id}`);
      if (mode === 'forward') tap(bar); else fireEvent.click(bar);
    };
    focus('a');
    expect(screen.getAllByRole('button', { name: /の数量/ }).every((button) => !button.hasAttribute('disabled'))).toBe(true);
    rerender(draw(new Set(['parent'])));
    for (const id of ['a', 'b', 'other']) {
      if (mode === 'backward' && id !== 'a') focus(id);
      const button = document.querySelector(`[data-planning-board-quantity-item="piece:${id}"]`);
      expect(button).toBeInTheDocument();
      if (id === 'other') expect(button).toBeEnabled(); else expect(button).toBeDisabled();
    }
    rerender(draw(new Set()));
    expect(screen.getAllByRole('button', { name: /の数量/ }).every((button) => !button.hasAttribute('disabled'))).toBe(true);
  });
  it('names the part whose minutes failed to save after the sheet closed, only while it is on that machine', () => {
    const lost = { siteKey: 'site', resourceCd: '305', fhincd: 'LOST' };
    setPlanningBoardMinutesFailure('failed', lost, true);
    const minutes = (fhincd: string, effectiveResourceCd = '305') => ({ resourceMinutes: { siteKey: 'site', ownSourceResourceCds: [], values: [] }, resourceMinutesItems: [item({ fhincd, effectiveResourceCd })] });
    try {
      const { rerender } = render(<PlanningBoardGanttView {...props([item()])} minutes={minutes('LOST')} />);
      expect(screen.getByRole('alert')).toHaveTextContent('305 LOST の所要時間を保存できませんでした。');
      rerender(<PlanningBoardGanttView {...props([item()])} minutes={minutes('LOST', '306')} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      rerender(<PlanningBoardGanttView {...props([item()])} minutes={minutes('OTHER')} />);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    } finally {
      act(() => setPlanningBoardMinutesFailure('failed', lost, false));
    }
  });
  it.each(['pending', 'error'] as const)('offers both clear actions while minutes are %s', async (state) => {
    const entry = item({ itemId: 'piece:a', kind: 'piece', pieceId: 'a', parentItemId: 'parent', plannedQuantity: 1,
      parentPlannedQuantity: 2, pieceSetVersion: 1, opRange: { fromOpNo: 1, toOpNo: 2 }, unitRequiredMinutes: 60 });
    const { result } = renderHook(() => usePlanningBoardPieceActions({ createEnabled: true, enabled: true,
      resourceCategories: { '305': 'cutting' }, selectedItems: [], changePieces: vi.fn() }));
    render(<PlanningBoardPiecesContext.Provider value={result.current}>
      <PlanningBoardGanttView {...props([entry])} onCompleteToggle={vi.fn()} minutes={{ minutesPending: state === 'pending', minutesError: state === 'error' }} />
    </PlanningBoardPiecesContext.Provider>);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-piece:a'));
    fireEvent.click(screen.getByRole('button', { name: /の数量/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'まとめる' })).toBeEnabled());
    expect(screen.getByRole('button', { name: '全部まとめる' })).toBeEnabled();
    expect(screen.queryByRole('group', { name: '工程の数' })).not.toBeInTheDocument();
  });

  it.each([
    [1, 2, '2／5'], [2, 2, '2-3／5'], [2, undefined, '2個']
  ] as const)('shows the same quantity for a piece of %i at position %s in the bar and strip', (quantity, piecePosition, label) => {
    const siblings = [1, quantity, 4 - quantity].map((size, index) => item({
      itemId: `piece:${index}`, kind: 'piece', parentItemId: 'parent', pieceId: String(index),
      piecePosition: index === 1 ? piecePosition : index + 1, plannedQuantity: size, parentPlannedQuantity: 5,
      requiredMinutes: 480
    }));
    const values = forwardProps(siblings);
    const { result } = renderHook(() => usePlanningBoardPieceActions({ createEnabled: true, enabled: true,
      resourceCategories: { '305': 'cutting' }, selectedItems: siblings, changePieces: vi.fn() }));
    render(<PlanningBoardPiecesContext.Provider value={result.current}>
      <PlanningBoardGanttView {...values} scale={1} chainItems={[...siblings].reverse()} selectedItemIds={new Set(siblings.map(({ itemId }) => itemId))} />
    </PlanningBoardPiecesContext.Provider>);
    const bar = screen.getByTestId('planning-gantt-bar-piece:1');
    expect(bar).toHaveTextContent(label);
    if (piecePosition !== undefined) expect(within(bar).getByText(label)).toHaveClass('font-bold');
    tap(bar);
    const strip = screen.getByTestId('planning-gantt-chain-strip');
    expect(strip.querySelector('[data-planning-board-quantity-item="piece:1"]')).toHaveTextContent(`${label} ▾`);
    expect(strip.querySelector('[aria-current="step"]')).toHaveAccessibleName(`工順10 ${label} 305`);
  });

  it('opens the split popover from a clipped bar in single-resource mode and keeps the original item', async () => {
    const entry = item({ plannedQuantity: 6, requiredMinutes: 1200 });
    const changePieces = vi.fn().mockResolvedValue(undefined);
    render(<PieceGantt items={[entry]} singleResourceCd="305" changePieces={changePieces} />);
    const bars = screen.getAllByTestId('planning-gantt-bar-a');
    expect(bars.length).toBeGreaterThan(1);
    tap(bars[bars.length - 1]!);
    fireEvent.click(within(screen.getByTestId('planning-gantt-chain-strip')).getByRole('button', { name: /の数量/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: /^[2-6]つに分ける$/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^[2-6]つに分ける$/ }));
    await waitFor(() => expect(changePieces).toHaveBeenCalledExactlyOnceWith([entry], [3, 3]));
  });
  it('splits from the chain strip into adjusted quantities [5,4,3]', async () => {
    const entry = item({ plannedQuantity: 12 }); const changePieces = vi.fn().mockResolvedValue(undefined);
    render(<PieceGantt items={[entry]} changePieces={changePieces} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    fireEvent.click(within(screen.getByTestId('planning-gantt-chain-strip')).getByRole('button', { name: /の数量/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: '3つに分ける数' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '3つに分ける数' }));
    fireEvent.click(screen.getByRole('button', { name: '1片目の数量を増やす' }));
    expect(screen.getByLabelText('3片目の数量')).toHaveTextContent('3');
    await waitFor(() => expect(screen.getByRole('button', { name: /^[2-6]つに分ける$/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^[2-6]つに分ける$/ }));
    await waitFor(() => expect(changePieces).toHaveBeenCalledExactlyOnceWith([entry], [5, 4, 3]));
  });
  it('retains three parts in an open chain dialog across quantity refreshes and submits the latest item', async () => {
    const entry = item({ plannedQuantity: 5 }); const changePieces = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<PieceGantt items={[entry]} changePieces={changePieces} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    fireEvent.click(within(screen.getByTestId('planning-gantt-chain-strip')).getByRole('button', { name: /の数量/ }));
    fireEvent.click(screen.getByRole('button', { name: '3つに分ける数' }));
    rerender(<PieceGantt items={[{ ...entry, plannedQuantity: 6 }]} changePieces={changePieces} />);
    expect(screen.getByRole('button', { name: '3つに分ける数' })).toHaveAttribute('aria-pressed', 'true');
    const updated = { ...entry, itemRevision: 'r3' };
    rerender(<PieceGantt items={[updated]} changePieces={changePieces} />);
    expect(screen.getByRole('button', { name: '3つに分ける数' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByRole('button', { name: /^[2-6]つに分ける$/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^[2-6]つに分ける$/ }));
    await waitFor(() => expect(changePieces).toHaveBeenCalledExactlyOnceWith([updated], [1, 2, 2]));
  });
  it('splits from a reused chain bar with the latest item revision', async () => {
    const entry = item({ plannedQuantity: 5 });
    const changePieces = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<PieceGantt items={[entry]} changePieces={changePieces} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    const updated = { ...entry, itemRevision: 'r2' };
    rerender(<PieceGantt items={[updated]} changePieces={changePieces} />);
    fireEvent.click(within(screen.getByTestId('planning-gantt-chain-strip')).getByRole('button', { name: /の数量/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /^[2-6]つに分ける$/ })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /^[2-6]つに分ける$/ }));
    await waitFor(() => expect(changePieces).toHaveBeenCalledExactlyOnceWith([updated], [2, 3]));
  });
  it.each([true, false])('shows forward quantities only in the strip (resourceView=%s)', (resourceView) => {
    render(<PieceGantt items={[item({ plannedQuantity: 5 })]} resourceView={resourceView} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    const buttons = screen.getAllByRole('button', { name: /の数量/ });
    expect(buttons).toHaveLength(1);
    expect(screen.getByTestId('planning-gantt-chain-strip')).toContainElement(buttons[0]!);
  });
  it('renders operation bars without stage text, with unit underlines and a gap only after the unit', () => {
    const entries = [1, 2].flatMap((position) => [1, 2, 3].map((opNo) => item({ kind: 'piece',
      itemId: opNo === 1 ? `piece:${position}` : `pieceops:${position}:${opNo}`, parentItemId: 'parent',
      pieceId: String(position), piecePosition: position, processOrder: '10', plannedQuantity: 1,
      opRange: { fromOpNo: opNo, toOpNo: opNo }, unitRequiredMinutes: 120, setupMinutes: 0 })));
    const display = forwardProps(entries);
    display.layout = buildPlanningBoardGanttLayout({ items: entries, mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: { '305': 24 }, today: '2026-10-14',
      now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 });
    const { container } = render(<PlanningBoardGanttView {...display} colorBySeiban seibanOrder={['26-1001']} />);
    const first = screen.getByTestId('planning-gantt-bar-piece:1');
    const second = screen.getByTestId('planning-gantt-bar-pieceops:1:2');
    const third = screen.getByTestId('planning-gantt-bar-pieceops:1:3');
    const nextUnit = screen.getByTestId('planning-gantt-bar-piece:2');
    expect(parseFloat(first.style.left) + parseFloat(first.style.width)).toBeCloseTo(parseFloat(second.style.left));
    expect(parseFloat(second.style.left) + parseFloat(second.style.width)).toBeCloseTo(parseFloat(third.style.left));
    expect(parseFloat(nextUnit.style.left) - parseFloat(third.style.left) - parseFloat(third.style.width)).toBeCloseTo(8);
    expect(second).toHaveTextContent(''); expect(third).toHaveTextContent('');
    expect(second.style.clipPath).toBe('');
    expect(container.querySelectorAll('[data-gantt-unit-underline]')).toHaveLength(6);
    expect(second.style.background).toContain('78%'); expect(third.style.background).toContain('56%');
  });
  it.each(['backward', 'forward'] as const)('rounds only the head operation bar in %s mode', (mode) => {
    const entries = [3, 7].map((opNo, index) => item({ kind: 'piece',
      itemId: index === 0 ? 'piece:unit' : 'pieceops:unit:7', parentItemId: 'parent', pieceId: 'unit', piecePosition: 1,
      plannedQuantity: 1, opRange: { fromOpNo: opNo, toOpNo: opNo }, unitRequiredMinutes: 120, setupMinutes: 0 }));
    const display = forwardProps(entries);
    display.layout = buildPlanningBoardGanttLayout({ items: entries, mode, allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: { '305': 24 }, today: '2026-10-14',
      now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 });
    render(<PlanningBoardGanttView {...display} />);
    const headButton = screen.getByTestId('planning-gantt-bar-piece:unit');
    const suffixButton = screen.getByTestId('planning-gantt-bar-pieceops:unit:7');
    const head = mode === 'backward' ? headButton.firstElementChild as HTMLElement : headButton;
    const suffix = mode === 'backward' ? suffixButton.firstElementChild as HTMLElement : suffixButton;
    expect(head).toHaveClass('rounded');
    expect(head.style.borderRadius).toBe('');
    expect(suffix.style.borderRadius).toBe('0');
  });
  it('connects same-piece intervals by operation number and uses the final source interval for later processing', () => {
    const entry = item({ kind: 'piece', pieceId: 'p', parentItemId: 'parent', piecePosition: 1, processOrder: '10', unitRequiredMinutes: 30, setupMinutes: 0 });
    const entries = [item({ ...entry, itemId: 'pieceops:p:30', opRange: { fromOpNo: 30, toOpNo: 30 } }),
      item({ ...entry, itemId: 'piece:p', opRange: { fromOpNo: 10, toOpNo: 19 } }),
      item({ ...entry, itemId: 'pieceops:p:20', opRange: { fromOpNo: 20, toOpNo: 29 } }),
      item({ kind: 'piece', itemId: 'piece:later', pieceId: 'later', parentItemId: 'later-parent', processOrder: '20', sourcePieceId: 'p', sourceItemId: 'pieceops:p:30', requiredMinutes: 30 })];
    render(<PlanningBoardGanttView {...forwardProps(entries)} />);
    tap(screen.getAllByTestId('planning-gantt-bar-piece:p')[0]!);
    expect(screen.getAllByTestId('planning-gantt-piece-link').map(link => link.getAttribute('data-from-to'))).toEqual(['piece:p->pieceops:p:20', 'pieceops:p:20->pieceops:p:30']);
    fireEvent.click(screen.getByRole('button', { name: '線の表示を切り替える(今は分割)' }));
    expect(screen.getAllByTestId('planning-gantt-chain-link').map(link => link.getAttribute('data-from-to'))).toEqual(['pieceops:p:30->piece:later']);
  });
  it('defaults to ordered piece arcs and toggles exclusively to persisted process links', () => {
    const entries = [3, 1, 2].map((position) => item({ itemId: `piece:${position}`, kind: 'piece', parentItemId: 'parent',
      piecePosition: position, processOrder: '10', requiredMinutes: 480 }));
    entries.push(item({ itemId: 'next', processOrder: '20', requiredMinutes: 60 }));
    render(<PlanningBoardGanttView {...forwardProps(entries)} />);
    tap(screen.getAllByTestId('planning-gantt-bar-piece:1')[0]!);
    const links = screen.getAllByTestId('planning-gantt-piece-link');
    expect(links.map((link) => link.getAttribute('data-from-to'))).toEqual(['piece:1->piece:2', 'piece:2->piece:3']);
    expect(screen.queryAllByTestId('planning-gantt-chain-link')).toHaveLength(0);
    expect(screen.getByTestId('planning-gantt-chain-links').querySelector('circle')).toBeNull();
    for (const [index, link] of links.entries()) {
      const previous = screen.getAllByTestId(new RegExp(`^planning-gantt-bar-piece:${index + 1}(?:-segment-|$)`)).at(-1)!;
      const next = screen.getAllByTestId(`planning-gantt-bar-piece:${index + 2}`)[0]!;
      const x1 = 168 + parseFloat(previous.style.left) + parseFloat(previous.style.width) - 2;
      const x2 = 168 + parseFloat(next.style.left) + 2;
      expect(link).toHaveAttribute('d', `M ${x1} 11 C ${x1} -5, ${x2} -5, ${x2} 11`);
      expect(link).toHaveAttribute('stroke', 'white');
      expect(link).toHaveAttribute('stroke-width', '2');
      expect(link).toHaveAttribute('stroke-linecap', 'round');
      expect(link).not.toHaveAttribute('stroke-dasharray');
    }
    const toggle = screen.getByRole('button', { name: '線の表示を切り替える(今は分割)' });
    expect(toggle).toHaveTextContent('分割');
    expect(toggle).not.toHaveAttribute('aria-pressed');
    expect(toggle.nextElementSibling).toHaveTextContent('× 閉じる');
    fireEvent.click(toggle);
    expect(screen.getAllByTestId('planning-gantt-chain-link')).toHaveLength(3);
    expect(screen.queryAllByTestId('planning-gantt-piece-link')).toHaveLength(0);
    expect(screen.getByRole('button', { name: '線の表示を切り替える(今は工順)' })).toHaveTextContent('工順');
    expect(JSON.parse(localStorage.getItem(CHAIN_VIEW_STORAGE_KEY)!)).toEqual({ schemaVersion: 1, view: 'process' });
    fireEvent.click(toggle);
    expect(screen.getAllByTestId('planning-gantt-piece-link')).toHaveLength(2);
    expect(screen.queryAllByTestId('planning-gantt-chain-link')).toHaveLength(0);
    expect(toggle).toHaveTextContent('分割');
  });
  it.each(['pieces', 'process'])('shows process links without a toggle for an unsplit chain (saved=%s)', (view) => {
    localStorage.setItem(CHAIN_VIEW_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, view }));
    render(<PlanningBoardGanttView {...forwardProps(chainItems())} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    expect(screen.queryByRole('button', { name: /線の表示を切り替える/ })).toBeNull();
    expect(screen.getAllByTestId('planning-gantt-chain-link')).toHaveLength(1);
    expect(screen.queryAllByTestId('planning-gantt-piece-link')).toHaveLength(0);
  });
  it('connects adjacent processes across all sibling pieces without linking the siblings', () => {
    localStorage.setItem(CHAIN_VIEW_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, view: 'process' }));
    const entries = [item({ itemId: 'P', processOrder: '10', requiredMinutes: 60 }),
      ...['A', 'B'].map((id) => item({ itemId: id, kind: 'piece', parentItemId: 'parent', processOrder: '20', requiredMinutes: 60 })),
      item({ itemId: 'N', processOrder: '30', requiredMinutes: 60 })];
    render(<PlanningBoardGanttView {...forwardProps(entries)} />);
    tap(screen.getByTestId('planning-gantt-bar-P'));
    const links = screen.getAllByTestId('planning-gantt-chain-link');
    expect(links).toHaveLength(4);
    expect(links.map((link) => link.getAttribute('data-from-to'))).toEqual(['P->A', 'P->B', 'A->N', 'B->N']);
  });
  it('measures each piece once while keeping all nine adjacent-process links', () => {
    const entries = ['P', 'N'].flatMap((parent, index) => [1, 2, 3].map((piece) => item({
      itemId: `${parent}${piece}`, kind: 'piece', parentItemId: parent, processOrder: index ? '20' : '10', requiredMinutes: 60
    })));
    const layout = forwardProps(entries).layout;
    const bars = layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars));
    const content = document.createElement('div');
    const contentRect = vi.spyOn(content, 'getBoundingClientRect');
    const rows = bars.map(() => document.createElement('div'));
    const measurements = rows.map((row) => vi.spyOn(row, 'getBoundingClientRect'));
    render(<PlanningBoardChainLinks bars={bars} layout={layout} content={{ current: content }}
      rowElements={{ current: new Map(rows.map((row, index) => [String(index), row])) }}
      barRows={new Map(bars.map((bar, index) => [bar.item.itemId, String(index)]))}
      labelWidth={168} dayWidth={100} viewportWidth={1000} viewportHeight={500} />);
    expect(screen.getAllByTestId('planning-gantt-chain-link')).toHaveLength(9);
    expect(contentRect).toHaveBeenCalledTimes(1);
    for (const measurement of measurements) expect(measurement).toHaveBeenCalledTimes(1);
  });
  it('anchors backward completion alone at the bar end', () => {
    render(<PlanningBoardGanttView {...props()} onCompleteToggle={vi.fn()} />);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    const completion = screen.getByRole('button', { name: '完了にする' });
    const wrapper = completion.parentElement!;
    expect(wrapper.children).toHaveLength(1);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const end = parseFloat(bar.style.left) + parseFloat(bar.style.width);
    expect(wrapper.style.left).toBe(`${end}px`);
    expect(wrapper.style.transform).toBe(`translateX(max(-100%, ${-end}px))`);
  });
  it('offers merging after two gantt long presses use the shared piece selection', async () => {
    vi.useFakeTimers();
    const entries = ['a', 'b'].map((id) => item({ itemId: `piece:${id}`, kind: 'piece', pieceId: id, parentItemId: 'parent', plannedQuantity: 1, parentPlannedQuantity: 2, requiredMinutes: 60 }));
    const changePieces = vi.fn().mockResolvedValue(undefined);
    const { rerender } = render(<PieceGantt items={entries} changePieces={changePieces} createEnabled={false} />);
    for (const entry of entries) {
      const bar = screen.getByTestId(`planning-gantt-bar-${entry.itemId}`);
      fireEvent.pointerDown(bar, { clientX: 100, button: 0 }); act(() => vi.advanceTimersByTime(500));
      fireEvent.pointerUp(bar, { clientX: 100 }); fireEvent.click(bar);
      expect(bar).toHaveAttribute('aria-pressed', 'true');
    }
    const updated = entries.map((entry) => ({ ...entry, itemRevision: 'r2' }));
    rerender(<PieceGantt items={updated} changePieces={changePieces} createEnabled={false} />);
    tap(screen.getByTestId('planning-gantt-bar-piece:a'));
    fireEvent.click(within(screen.getByTestId('planning-gantt-chain-strip')).getAllByRole('button', { name: /の数量/ })[0]!);
    act(() => vi.advanceTimersByTime(350));
    expect(screen.queryByRole('button', { name: /^[2-6]つに分ける$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
    await act(async () => {});
    expect(changePieces).toHaveBeenCalledExactlyOnceWith(updated);
  });
  it('keeps the chain open while tapping two pieces in single-resource mode so they can be merged', async () => {
    vi.useFakeTimers();
    const entries = [['a', 1], ['b', 4]].map(([id, quantity]) => item({ itemId: `piece:${id}`, kind: 'piece', pieceId: String(id), parentItemId: 'parent',
      plannedQuantity: Number(quantity), parentPlannedQuantity: 5, requiredMinutes: 60 }));
    const changePieces = vi.fn().mockResolvedValue(undefined);
    render(<PieceGantt items={entries} singleResourceCd="305" changePieces={changePieces} />);
    for (const entry of entries) {
      const bar = screen.getAllByTestId(`planning-gantt-bar-${entry.itemId}`)[0]!;
      tap(bar);
      expect(bar).toHaveAttribute('aria-pressed', 'true');
      expect(bar).toHaveClass('outline-emerald-300');
      expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    }
    fireEvent.click(within(screen.getByTestId('planning-gantt-chain-strip')).getAllByRole('button', { name: /の数量/ })[0]!);
    act(() => vi.advanceTimersByTime(350));
    fireEvent.click(screen.getByRole('button', { name: 'まとめる' }));
    await act(async () => {});
    expect(changePieces).toHaveBeenCalledExactlyOnceWith(entries);
  });
  it.each([false, true])('places the backward quantity control immediately before completion (resourceView=%s)', (resourceView) => {
    render(<PieceGantt resourceView={resourceView} items={[item({ kind: 'piece', parentItemId: 'parent', quantity: 1000, plannedQuantity: 1000, parentPlannedQuantity: 2000 })]} mode="backward" />);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    const quantity = screen.getByRole('button', { name: /の数量/ });
    const wrapper = quantity.parentElement!.parentElement!;
    const completion = screen.getByRole('button', { name: '完了にする' });
    expect(wrapper).toHaveClass('absolute', 'flex', 'w-max');
    expect(quantity.parentElement!.nextElementSibling).toBe(completion);
    expect(completion.parentElement).toBe(wrapper);
    expect(quantity).toHaveTextContent('1000／2000 ▾');
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const end = parseFloat(bar.style.left) + parseFloat(bar.style.width);
    expect(wrapper.style.left).toBe(`${end}px`);
    expect(wrapper.style.transform).toBe(`translateX(max(-100%, ${-end}px))`);
  });
  it('clamps a backward quantity control at the left edge of the row', () => {
    const entry = item({ plannedQuantity: 5 });
    const values = props([entry]);
    for (const group of values.layout.groups) for (const row of group.rows) for (const bar of row.bars) {
      bar.start = values.layout.start - 2;
      bar.end = values.layout.start;
    }
    const { result } = renderHook(() => usePlanningBoardPieceActions({ createEnabled: true, enabled: true,
      resourceCategories: { '305': 'cutting' }, selectedItems: [], changePieces: vi.fn() }));
    render(<PlanningBoardPiecesContext.Provider value={result.current}><PlanningBoardGanttView {...values} onCompleteToggle={vi.fn()} /></PlanningBoardPiecesContext.Provider>);
    fireEvent.click(screen.getByTestId('planning-gantt-bar-a'));
    const position = screen.getByRole('button', { name: /の数量/ }).parentElement!.parentElement!;
    expect(position.style.left).toBe('0px');
    expect(position.style.transform).toBe('translateX(max(-100%, 0px))');
  });
  it.each(['reorder', 'move'] as const)('drags a piece bar to %s with its piece ID intact', (operation) => {
    const entries = [item({ itemId: 'piece:a', kind: 'piece', pieceId: 'a', parentItemId: 'parent', requiredMinutes: 60 }),
      item({ itemId: 'piece:b', kind: 'piece', pieceId: 'b', parentItemId: 'parent', originalResourceCd: operation === 'move' ? '306' : '305', requiredMinutes: 60 })];
    const values = forwardProps(entries); const onResourceMove = vi.fn();
    render(<PlanningBoardGanttView {...values} resourceMove={{ ...values.resourceMove, onResourceMove, canMoveResource: () => true }} />);
    const bar = screen.getByTestId('planning-gantt-bar-piece:a'); const target = screen.getByTestId('planning-gantt-bar-piece:b');
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    const x = parseFloat(target.style.left);
    fireEvent.pointerDown(bar, { clientX: 0, clientY: 0, button: 0 });
    fireEvent.pointerMove(bar, { clientX: x + 1, clientY: operation === 'move' ? 120 : 0 });
    fireEvent.pointerUp(bar, { clientX: x + 1, clientY: operation === 'move' ? 120 : 0 });
    if (operation === 'move') expect(onResourceMove).toHaveBeenCalledWith(entries[0], '306', entries[1], 'before', undefined, expect.anything());
    else expect(values.resourceMove.onResourceReorder).toHaveBeenCalledWith(entries[0], entries[1], 'before');
  });
  it('includes completed pieces only in the forward strip and restores them to the gantt', () => {
    const piece = { kind: 'piece', parentItemId: 'first', processOrder: '10', parentPlannedQuantity: 5 } as const;
    const completed = item({ ...piece, itemId: 'done', piecePosition: 1, plannedQuantity: 1, isCompleted: true });
    const hidden = item({ ...piece, itemId: 'hidden', piecePosition: 2, plannedQuantity: 1, standardHoursMissing: true });
    const pending = item({ ...piece, itemId: 'pending', piecePosition: 3, plannedQuantity: 2, requiredMinutes: 480 });
    const elsewhere = item({ ...piece, itemId: 'elsewhere', piecePosition: 4, plannedQuantity: 1, originalResourceCd: '306' });
    const last = item({ itemId: 'last', processOrder: '20', requiredMinutes: 60 });
    const imported = item({ itemId: 'imported', processOrder: '30', isCompleted: true, completionSource: 'import' });
    const other = item({ itemId: 'other', fhincd: 'OTHER', isCompleted: true });
    const onCompleteToggle = vi.fn();
    const source = [last, other, pending, imported, completed, hidden, elsewhere];
    const draw = (restored = false) => <PlanningBoardGanttView {...forwardProps(restored ? [{ ...completed, isCompleted: false }, pending, last] : [pending, last])}
      chainItems={source} onCompleteToggle={onCompleteToggle} />;
    const view = render(draw());
    const pendingBar = screen.getByTestId('planning-gantt-bar-pending');
    tap(pendingBar);
    const strip = within(screen.getByTestId('planning-gantt-chain-strip'));
    expect(strip.getAllByText(/^工順\d+$/).map((heading) => heading.parentElement!.textContent)).toEqual(['1工順10', '2工順20', '3工順30']);
    expect(strip.getByText(/3工程/)).toBeInTheDocument();
    expect(strip.getByText('1／5')).toBeInTheDocument();
    expect(strip.getByText('3-4／5')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-gantt-bar-done')).toBeNull();
    expect(screen.queryByTestId('planning-gantt-bar-imported')).toBeNull();
    expect(screen.getByTestId('planning-gantt-chain-badge-last')).toHaveTextContent(/^2$/);
    const completedStep = strip.getByRole('button', { name: '工順10 1／5 305' });
    expect(completedStep).toHaveClass('text-slate-400');
    expect(strip.queryByRole('button', { name: '戻す' })).not.toBeInTheDocument();
    fireEvent.click(completedStep);
    expect(completedStep).not.toHaveAttribute('aria-current');
    expect(strip.getByText('取込')).toHaveAttribute('title', '取込で完了');
    fireEvent.click(strip.getByRole('button', { name: '戻す' }));
    expect(onCompleteToggle).toHaveBeenCalledExactlyOnceWith(completed, 'incomplete');
    view.rerender(draw(true));
    expect(screen.getByTestId('planning-gantt-bar-done')).toBeInTheDocument();
    expect(strip.getByRole('button', { name: '工順10 1／5 305' })).toHaveClass('text-slate-700');
  });
  it('does not call onStep for a completed strip entry', () => {
    const completed = item({ kind: 'piece', isCompleted: true });
    const onStep = vi.fn();
    render(<PlanningBoardChainStrip bottom={0} bars={[{ item: completed, resource: '305' }]} selectedItemIds={new Set()}
      resourceNameMap={{}} currentItemId={null} onStep={onStep} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText('305'));
    expect(onStep).not.toHaveBeenCalled();
    expect(document.querySelector('[data-planning-board-quantity-item]')).toBeNull();
  });
  it('keeps the raised strip step interactive while letting the transparent padding pass pointer events through', () => {
    const onStep = vi.fn();
    const bar = { item: item(), resource: '305' };
    render(<PlanningBoardChainStrip bottom={0} bars={[bar]} selectedItemIds={new Set()}
      resourceNameMap={{}} currentItemId={bar.item.itemId} onStep={onStep} onClose={vi.fn()} />);
    const strip = screen.getByTestId('planning-gantt-chain-strip');
    const scroller = strip.firstElementChild;
    expect(scroller).toHaveClass('pointer-events-none', 'overflow-x-auto');
    expect(scroller?.firstElementChild).toHaveClass('pointer-events-auto');
    fireEvent.click(within(strip).getByRole('button', { name: /工順/ }));
    expect(onStep).toHaveBeenCalledExactlyOnceWith(bar);
  });
  it('focuses a part across resource rows in process order, switches parts and toggles closed', () => {
    const values = forwardProps(chainItems());
    render(<PlanningBoardGanttView {...values} resourceNameMap={{ '306': ['306 ＮＣ研削盤'] }} selectedItemIds={new Set(['a', 'c'])} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    const section = screen.getByRole('region', { name: '製番ボード ガント' });
    const body = section.firstElementChild;
    expect(body?.firstElementChild).toBe(viewport);
    expect(viewport.previousElementSibling).toBeNull();
    const a = screen.getByTestId('planning-gantt-bar-a');
    const b = screen.getByTestId('planning-gantt-bar-b');
    expect(a).toHaveClass('outline-emerald-300');
    expect(screen.getByTestId('planning-gantt-due-a')).toHaveTextContent('▲');
    tap(b);
    const strip = screen.getByRole('region', { name: '工程のつながり' });
    expect(strip.parentElement).toBe(body);
    expect(viewport).not.toContainElement(strip);
    expect(strip).toHaveClass('absolute', 'inset-x-0', 'z-50', 'border-t');
    fireEvent.pointerDown(strip, { button: 1 });
    expect(document.querySelector('[data-planning-gantt-pan-cover]')).toBeNull();
    expect(strip).toHaveTextContent('26-1001 · P1 · 2工程');
    const steps = within(strip).getAllByRole('button');
    expect(steps[0]).toHaveTextContent('305');
    expect(steps[1]).toHaveTextContent('306 NC研削盤');
    expect(a).toHaveClass('outline-emerald-300');
    expect(a).not.toHaveClass('outline-white');
    expect(a).toHaveAttribute('aria-pressed', 'true');
    expect(b).toHaveClass('outline-white');
    expect(screen.getByTestId('planning-gantt-chain-badge-a')).toHaveTextContent(/^1$/);
    expect(screen.getByTestId('planning-gantt-chain-badge-b')).toHaveTextContent(/^2$/);
    expect(screen.getByTestId('planning-gantt-bar-a-segment-1')).toHaveClass('outline-emerald-300');
    expect(within(screen.getByTestId('planning-gantt-bar-a-segment-1')).queryByText(/^1$/)).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-gantt-bar-c')).toHaveClass('opacity-30', 'outline-emerald-300');
    expect(values.onToggleItem).not.toHaveBeenCalled();
    tap(b);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    tap(a);
    tap(screen.getByTestId('planning-gantt-bar-c'));
    expect(screen.getByTestId('planning-gantt-chain-strip')).toHaveTextContent('P2 · 1工程');
    expect(screen.queryByTestId('planning-gantt-chain-link')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
  });
  it.each(['horizontal', 'vertical', 'diagonal', 'cancel', 'capture', 'unmount'] as const)('cancels long press on %s', (reason) => {
    vi.useFakeTimers();
    const values = forwardProps();
    const { unmount } = render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, clientY: 20, button: 0 });
    act(() => vi.advanceTimersByTime(499));
    if (reason === 'cancel') fireEvent.pointerCancel(bar);
    else if (reason === 'capture') fireEvent.lostPointerCapture(bar);
    else if (reason === 'unmount') unmount();
    else fireEvent.pointerMove(bar, { clientX: reason === 'vertical' ? 100 : reason === 'diagonal' ? 106 : 110, clientY: reason === 'horizontal' ? 20 : reason === 'diagonal' ? 26 : 30 });
    act(() => vi.advanceTimersByTime(501));
    fireEvent.pointerUp(bar, { clientX: 100, clientY: 20 });
    fireEvent.click(bar);
    expect(values.onToggleItem).not.toHaveBeenCalled();
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
  });
  it('selects exactly at 500ms only once and preserves chain focus on long press', () => {
    vi.useFakeTimers();
    const values = forwardProps();
    render(<PlanningBoardGanttView {...values} selectedItemIds={new Set(['b'])} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    const b = screen.getByTestId('planning-gantt-bar-b');
    fireEvent.pointerDown(b, { clientX: 100, button: 0 });
    act(() => vi.advanceTimersByTime(499));
    expect(values.onToggleItem).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(values.onToggleItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'b' }), false);
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.pointerUp(b, { clientX: 100 });
    fireEvent.click(b);
    expect(values.onToggleItem).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('planning-gantt-chain-strip')).toHaveTextContent('P1 · 1工程');
  });
  it('clears focus when the part disappears or the mode changes', () => {
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    rerender(<PlanningBoardGanttView {...forwardProps([item({ fhincd: 'P2' })])} />);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    rerender(<PlanningBoardGanttView {...values} />);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    tap(screen.getByTestId('planning-gantt-bar-a'));
    rerender(<PlanningBoardGanttView {...props()} />);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
  });
  it('measures segment endpoints, keeps the viewport height when the chain opens or closes and scrolls to the current step', () => {
    const values = forwardProps(chainItems());
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    const content = viewport.firstElementChild as HTMLElement;
    const rect = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height } as DOMRect);
    vi.spyOn(content, 'getBoundingClientRect').mockImplementation(() => rect(10, 50 - viewport.scrollTop, 3000, 500));
    const viewportBounds = rect(10, 120, 1120, 500);
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(viewportBounds);
    const bottomGap = 10; // GANTT_BOTTOM_GAP
    const expectedHeight = `${Math.max(192, Math.floor(window.innerHeight - viewportBounds.top - bottomGap))}px`;
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(viewport).toHaveStyle({ height: expectedHeight });
    const segments = values.layout.groups.flatMap(group => group.rows.flatMap(row => row.bars)).find(bar => bar.item.itemId === 'a')!.segments!;
    const dayWidth = (1120 - 168) / 2;
    segments[segments.length - 1] = { start: values.layout.start + 322 / dayWidth, end: values.layout.start + 404 / dayWidth };
    const nextBar = values.layout.groups.flatMap(group => group.rows.flatMap(row => row.bars)).find(bar => bar.item.itemId === 'b')!;
    nextBar.segments = [{ start: values.layout.start + 522 / dayWidth, end: values.layout.start + 564 / dayWidth }];
    vi.spyOn(screen.getByTestId('planning-gantt-bar-a').closest('[data-gantt-track]')!.parentElement!, 'getBoundingClientRect')
      .mockImplementation(() => rect(0, 97 - viewport.scrollTop, 1000, 100));
    vi.spyOn(screen.getByTestId('planning-gantt-bar-b').closest('[data-gantt-track]')!.parentElement!, 'getBoundingClientRect')
      .mockImplementation(() => rect(0, 297 - viewport.scrollTop, 1000, 100));
    tap(screen.getByTestId('planning-gantt-bar-a'));
    expect(viewport).toHaveStyle({ height: expectedHeight });
    const tappedStep = within(screen.getByTestId('planning-gantt-chain-strip')).getAllByRole('button').find((button) => button.getAttribute('aria-current') === 'step');
    expect(tappedStep).toHaveAccessibleName(/工順/);
    expect(tappedStep?.parentElement).toHaveClass('-translate-y-[14px]');
    const path = screen.getByTestId('planning-gantt-chain-link');
    const expectPath = (pixelsPerDay: number) => {
      const x1 = 168 + (segments.at(-1)!.end - values.layout.start) * pixelsPerDay - 2;
      const x2 = 168 + (nextBar.segments![0]!.start - values.layout.start) * pixelsPerDay;
      const bend = Math.max(24, Math.abs(x2 - x1) / 2);
      expect(path).toHaveAttribute('d', `M ${x1} 93 C ${x1 + bend} 93, ${x2 - bend} 293, ${x2} 293`);
      expect(screen.getByTestId('planning-gantt-chain-links').querySelector('circle')).toHaveAttribute('cx', String(x2));
    };
    expectPath(dayWidth);
    expect(path).toHaveAttribute('stroke-dasharray', '6 4');
    expect(path).toHaveAttribute('stroke-width', '2.5');

    const step = within(screen.getByTestId('planning-gantt-chain-strip')).getByRole('button', { name: /工順20/ });
    fireEvent.click(step);
    expect(step).toHaveAttribute('aria-current', 'step');
    expect(step.parentElement).toHaveClass('h-[42px]', 'rounded-md');
    expect(viewport.scrollLeft).toBeCloseTo(66);
    expect(viewport.scrollTop).toBe(164);
    const scrollTo = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollTo });
    fireEvent.click(step);
    expect(scrollTo).toHaveBeenCalledWith({ left: expect.closeTo(66), top: 164, behavior: 'smooth' });
    rerender(<PlanningBoardGanttView {...values} scale={4} />);
    expectPath((1120 - 168) / 4);
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 1000 });
    fireEvent(window, new Event('resize'));
    expectPath((1000 - 168) / 4);
    fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
    expect(viewport).toHaveStyle({ height: expectedHeight });
  });
  it.each([false, true])('overlays the viewport bottom and reserves only the measured strip height (legend=%s)', (colorBySeiban) => {
    const observers = new Map<Element, () => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(element: Element) { observers.set(element, this.callback); }
      disconnect() {}
    });
    render(<PlanningBoardGanttView {...forwardProps(chainItems())} colorBySeiban={colorBySeiban} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    const content = viewport.firstElementChild as HTMLElement;
    const body = screen.getByRole('region', { name: '製番ボード ガント' }).firstElementChild;
    const legend = screen.queryByRole('group', { name: '製番の色分け凡例' });
    if (legend) Object.defineProperty(legend, 'offsetHeight', { configurable: true, value: 52 });
    fireEvent(window, new Event('resize'));
    const height = viewport.style.height;
    expect(body?.firstElementChild).toBe(viewport);
    expect(content).toHaveStyle({ paddingBottom: '0px' });
    tap(screen.getByTestId('planning-gantt-bar-a'));
    const strip = screen.getByTestId('planning-gantt-chain-strip');
    expect(strip.parentElement).toBe(body);
    expect(strip).toHaveStyle({ bottom: colorBySeiban ? '52px' : '0px' });
    expect(observers.has(strip)).toBe(true);
    for (const stripHeight of [80, 96]) {
      Object.defineProperty(strip, 'offsetHeight', { configurable: true, value: stripHeight });
      act(() => observers.get(strip)!());
      expect(content).toHaveStyle({ paddingBottom: `${stripHeight}px` });
      expect(viewport).toHaveStyle({ scrollPaddingBottom: `${stripHeight}px`, overflowAnchor: 'none' });
      expect(viewport.style.height).toBe(height);
      expect(body?.firstElementChild).toBe(viewport);
    }
    if (legend) {
      Object.defineProperty(legend, 'offsetHeight', { configurable: true, value: 104 });
      act(() => observers.get(legend)!());
      expect(strip).toHaveStyle({ bottom: '104px' });
    }
    // In a short viewport the usual 24px top offset would leave the bar under the strip.
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 180 });
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ top: 100, left: 0 } as DOMRect);
    vi.spyOn(screen.getByTestId('planning-gantt-bar-b').closest('[data-gantt-track]')!.parentElement!, 'getBoundingClientRect')
      .mockReturnValue({ top: 397 } as DOMRect);
    const scrollTo = vi.fn();
    Object.defineProperty(viewport, 'scrollTo', { configurable: true, value: scrollTo });
    fireEvent.click(within(strip).getByRole('button', { name: /工順20/ }));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: 478 - 100 - 180 + 96, behavior: 'smooth' }));
    const heightBeforeClose = viewport.style.height;
    fireEvent.click(within(strip).getByRole('button', { name: '工程のつながりを閉じる' }));
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    expect(content).toHaveStyle({ paddingBottom: '0px' });
    expect(viewport).toHaveStyle({ scrollPaddingBottom: '0px', overflowAnchor: 'none' });
    expect(viewport.style.height).toBe(heightBeforeClose);
    expect(body?.firstElementChild).toBe(viewport);
  });
  it.each(['backward', 'forward'] as const)('disables piece completion in the %s gantt and chain strip using the shared disabled IDs', (mode) => {
    const items = [item({ itemId: 'piece:a', kind: 'piece', parentItemId: 'parent', requiredMinutes: 40 }),
      item({ itemId: 'piece:b', kind: 'piece', parentItemId: 'parent', requiredMinutes: 60 })];
    const values = mode === 'forward' ? forwardProps(items) : props(items);
    const onCompleteToggle = vi.fn();
    const draw = (disabledIds: ReadonlySet<string>) => <PlanningBoardCompletionBlockedContext.Provider value={disabledIds}>
      <PlanningBoardGanttView {...values} onCompleteToggle={onCompleteToggle} completionPendingItemIds={disabledIds} />
    </PlanningBoardCompletionBlockedContext.Provider>;
    const view = render(draw(new Set(items.map((entry) => entry.itemId))));
    if (mode === 'forward') tap(screen.getAllByTestId('planning-gantt-bar-piece:a')[0]!);
    else fireEvent.click(screen.getByTestId('planning-gantt-bar-piece:a'));
    if (mode === 'forward') {
      const strip = screen.getByTestId('planning-gantt-chain-strip');
      expect(within(strip).getAllByRole('button', { name: '完了にする' })).toHaveLength(2);
    }
    expect(screen.getAllByRole('button', { name: '完了にする' }).every((button) => button.hasAttribute('disabled'))).toBe(true);
    view.rerender(draw(new Set()));
    expect(screen.getAllByRole('button', { name: '完了にする' }).every((button) => !button.hasAttribute('disabled'))).toBe(true);
  });
  it('counts sibling pieces as one process in the chain strip while keeping ordinary rows distinct', () => {
    const items = [item(), item({ itemId: 'b', processOrder: '10' })];
    const values = forwardProps(items);
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    expect(within(screen.getByTestId('planning-gantt-chain-strip')).getByText(/· 2工程$/)).toBeInTheDocument();
    expect(items.map(({ itemId }) => screen.getByTestId(`planning-gantt-chain-badge-${itemId}`).textContent)).toEqual(['1', '2']);
    expect(within(screen.getByTestId('planning-gantt-chain-strip')).getAllByText('→')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '工程のつながりを閉じる' }));
    const pieces = items.map((value) => ({ ...value, kind: 'piece' as const, parentItemId: 'parent' }));
    rerender(<PlanningBoardGanttView {...forwardProps(pieces)} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    expect(within(screen.getByTestId('planning-gantt-chain-strip')).getByText(/· 1工程$/)).toBeInTheDocument();
    expect(within(screen.getByTestId('planning-gantt-chain-strip')).queryByText('→')).not.toBeInTheDocument();
  });
  it('orders sibling pieces by position and renders only one strip heading per process', () => {
    const pieces = [
      { itemId: 'piece:a', piecePosition: 3 },
      { itemId: 'piece:z', piecePosition: 1 },
      { itemId: 'piece:m', piecePosition: 2 }
    ].map((piece) => item({ ...piece, kind: 'piece', parentItemId: 'parent', processOrder: '20', plannedQuantity: 3, requiredMinutes: 60 }));
    const entries = [pieces[0]!, item({ plannedQuantity: 3, requiredMinutes: 60 }), pieces[1]!, pieces[2]!];
    render(<PieceGantt items={entries} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    const headings = within(screen.getByTestId('planning-gantt-chain-strip')).getAllByText(/^工順\d+$/);
    expect(headings.map((heading) => heading.parentElement!.textContent)).toEqual(['1工順10', '2工順20']);
    const orderedIds = ['a', 'piece:z', 'piece:m', 'piece:a'];
    expect(within(screen.getByTestId('planning-gantt-chain-strip')).getAllByRole('button', { name: /の数量/ })
      .map((button) => button.getAttribute('data-planning-board-quantity-item'))).toEqual(orderedIds);
    for (const [index, id] of orderedIds.entries()) {
      expect(screen.getByTestId(`planning-gantt-chain-badge-${id}`)).toHaveTextContent(index === 0 ? '1' : '2');
    }
  });
  it('shows only the process order and machine in each strip step, without times', () => {
    const values = forwardProps([item({ requiredMinutes: 480, originalDueDate: '2026-10-13' }), item({ itemId: 'b', processOrder: '20', requiredMinutesKnown: false })]);
    render(<PlanningBoardGanttView {...values} />);
    tap(screen.getByTestId('planning-gantt-bar-a'));
    const strip = screen.getByTestId('planning-gantt-chain-strip');
    expect(within(strip).getByText('工順10').parentElement).toHaveTextContent(/^1工順10$/);
    expect(within(strip).getByRole('button', { name: /工順10/ })).toHaveTextContent(/^305$/);
    expect(within(strip).getByRole('button', { name: /工順20/ })).not.toHaveTextContent(/所要不明|遅れ見込み|予定|〜/);
  });
  it.each([['a', 'b', 300, 'after'], ['b', 'a', 0, 'before']] as const)('drags %s %s %i %s with a green insertion marker', (source, target, destination, placement) => {
    const values = forwardProps();
    render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId(`planning-gantt-bar-${source}`);
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    fireEvent.pointerMove(bar, { clientX: destination });
    expect(screen.getByTestId('planning-gantt-insertion')).toHaveClass('bg-emerald-300');
    fireEvent.pointerUp(bar, { clientX: destination });
    expect(values.resourceMove.onResourceReorder).toHaveBeenCalledWith(expect.objectContaining({ itemId: source }), expect.objectContaining({ itemId: target }), placement);
    expect(values.onDueDrop).not.toHaveBeenCalled();
    fireEvent.click(bar);
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });
  it.each([120, -120])('moves vertically into another allowed lane at y=%i with a ghost and insertion marker', (y) => {
    const items = [item({ fhinmei: '移動する部品', requiredMinutes: 60 }),
      item({ itemId: 'b', originalResourceCd: '306', fhincd: 'P2', requiredMinutes: 60 }),
      item({ itemId: 'c', originalResourceCd: '306', fhincd: 'P3', requiredMinutes: 60 })];
    const values = forwardProps(items);
    const layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305', '306', '100'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    const onResourceMove = vi.fn();
    const canMoveResource = vi.fn((_item, resource) => resource === '306');
    render(<PlanningBoardGanttView {...values} layout={layout} resourceMove={{ ...values.resourceMove, onResourceMove, canMoveResource }} colorBySeiban />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    const target = screen.getByTestId('planning-gantt-bar-c');
    const lane = target.closest<HTMLElement>('[data-gantt-lane]')!;
    const forbidden = screen.getByTestId('planning-forward-lane-100').closest<HTMLElement>('[data-gantt-lane]')!;
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    const x = parseFloat(target.style.left);
    fireEvent.pointerDown(bar, { clientX: x, clientY: 0, button: 0 });
    fireEvent.pointerMove(bar, { clientX: x, clientY: y });
    expect(lane.querySelector(':scope > [data-gantt-lane-outline]')).toHaveStyle({ opacity: '1' });
    expect(forbidden.querySelector(':scope > [data-gantt-lane-dim]')).toHaveStyle({ opacity: '0.7' });
    expect(bar).toHaveStyle({ outline: '3px dashed rgb(251 191 36)', backgroundColor: 'rgb(15 23 42)' });
    expect(bar.style.transform).toBe('');
    expect(bar).toHaveClass('touch-pan-y');
    expect(screen.getByTestId('planning-gantt-drag-ghost')).toHaveTextContent('305 移動する部品');
    expect(within(lane).getByTestId('planning-gantt-insertion')).toHaveStyle({ transform: `translate3d(${target.style.left}, 0, 0)` });
    expect(screen.getAllByTestId('planning-gantt-insertion')).toHaveLength(1);
    expect(bar.closest('[data-gantt-lane]')).not.toContainElement(screen.getByTestId('planning-gantt-insertion'));
    fireEvent.pointerMove(bar, { clientX: x, clientY: y + 1 });
    expect(canMoveResource).toHaveBeenCalledTimes(2);
    fireEvent.pointerUp(bar, { clientX: x, clientY: y });
    expect(onResourceMove).toHaveBeenCalledExactlyOnceWith(items[0], '306', items[2], 'before', undefined, expect.anything());
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    expect(screen.queryByTestId('planning-gantt-drag-ghost')).not.toBeInTheDocument();
    expect(forbidden.querySelector(':scope > [data-gantt-lane-dim]')).toBeNull();
    expect(lane.querySelector(':scope > [data-gantt-lane-outline]')).toBeNull();
  });
  it.each(['forbidden', 'outside', 'empty', 'cancel', 'blur'] as const)('handles a cross-lane drop on %s', (destination) => {
    const values = forwardProps();
    const onResourceMove = vi.fn();
    const layout = buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305', '306', '100'], dailyHoursByResource: {}, today: '2026-10-14', scale: 2 });
    render(<PlanningBoardGanttView {...values} layout={layout} resourceMove={{ ...values.resourceMove, onResourceMove, canMoveResource: (_item, resource) => resource === '306' }} />);
    const target = screen.getByTestId(`planning-forward-lane-${destination === 'forbidden' ? '100' : '306'}`);
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => destination === 'outside' ? [] : [target]) });
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, clientY: 20, button: 0 });
    fireEvent.pointerMove(bar, { clientX: 100, clientY: 120 });
    if (destination === 'cancel') fireEvent.pointerCancel(bar);
    else if (destination === 'blur') fireEvent.blur(window);
    if (destination !== 'empty') expect(screen.queryByTestId('planning-gantt-insertion')).not.toBeInTheDocument();
    else expect(screen.getByTestId('planning-gantt-insertion')).toHaveStyle({ transform: 'translate3d(0px, 0, 0)' });
    fireEvent.pointerUp(bar, { clientX: 100, clientY: 120 });
    if (destination === 'empty') expect(onResourceMove).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'a' }), '306', null, 'after', undefined, expect.anything());
    else expect(onResourceMove).not.toHaveBeenCalled();
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    expect(screen.queryByTestId('planning-gantt-drag-ghost')).not.toBeInTheDocument();
  });
  it('selects on long press with movement under 8px without a chain strip', () => {
    vi.useFakeTimers();
    const values = forwardProps();
    render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.pointerUp(bar, { clientX: 107 });
    fireEvent.click(bar);
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    expect(values.onToggleItem).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'a' }), true);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    expect(screen.queryByText(/着手見込み/)).not.toBeInTheDocument();
    expect(screen.queryByText(/件 · 今日/)).not.toBeInTheDocument();
  });
  it.each([false, true])('restores previous selection %s once when a held bar becomes a drag', (selected) => {
    vi.useFakeTimers();
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} selectedItemIds={new Set(selected ? ['a'] : [])} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, clientY: 20, button: 0 });
    act(() => vi.advanceTimersByTime(500));
    expect(values.onToggleItem).toHaveBeenNthCalledWith(1, expect.objectContaining({ itemId: 'a' }), !selected);
    rerender(<PlanningBoardGanttView {...values} selectedItemIds={new Set(selected ? [] : ['a'])} />);
    fireEvent.pointerMove(bar, { clientX: 107, clientY: 40 });
    expect(values.onToggleItem).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('planning-gantt-drag-ghost')).toBeInTheDocument();
    fireEvent.pointerMove(bar, { clientX: 108, clientY: 20 });
    expect(values.onToggleItem).toHaveBeenNthCalledWith(2, expect.objectContaining({ itemId: 'a' }), selected);
    fireEvent.pointerMove(bar, { clientX: 300, clientY: 20 });
    expect(screen.getByTestId('planning-gantt-insertion')).toBeInTheDocument();
    fireEvent.pointerUp(bar, { clientX: 300, clientY: 20 });
    fireEvent.click(bar);
    expect(values.onToggleItem).toHaveBeenCalledTimes(2);
    expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: 'a' }), expect.objectContaining({ itemId: 'b' }), 'after');
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
  });
  it('blocks reorder when disabled or across special-due bands', () => {
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} dragDisabled />);
    const dragBar = () => {
      const bar = screen.getByTestId('planning-gantt-bar-a');
      fireEvent.pointerDown(bar, { clientX: 100, button: 0 }); fireEvent.pointerUp(bar, { clientX: 300 });
    };
    dragBar();
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    const special = forwardProps([item({ specialDue: { kind: 'today', expiresAt: '2026-10-14T15:00:00Z' }, requiredMinutes: 60 }), item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60 })]);
    rerender(<PlanningBoardGanttView {...special} />);
    dragBar();
    expect(special.resourceMove.onResourceReorder).not.toHaveBeenCalled();
  });
  it('fits six hours at the one-day scale, ticks every hour, and opens just before now but not before 7:50', () => {
    const sixHourDay = (1120 - 168) / (6 / 24);
    const at = (time: string) => ({ ...forwardProps(), scale: 1, layout: buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date(`2026-10-14T${time}:00+09:00`), scale: 1 }) });
    const { unmount } = render(<PlanningBoardGanttView {...at('13:20')} />);
    expect(screen.getByLabelText('ガントの日付と工程').scrollLeft).toBeCloseTo(sixHourDay * (13 + 10 / 60) / 24);
    expect(screen.getAllByText('13時').length).toBeGreaterThan(0);
    unmount();
    render(<PlanningBoardGanttView {...at('07:30')} />);
    expect(screen.getByLabelText('ガントの日付と工程').scrollLeft).toBeCloseTo(sixHourDay * (7 + 50 / 60) / 24);
  });
  it('keeps the backward chart opening an hour before now on the hour', () => {
    // The backward layout carries no clock of its own, so the chart reads the system time.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-14T13:20:00+09:00'));
    try {
      const layout = buildPlanningBoardGanttLayout({ items: [item()], mode: 'backward', allocation: 'alternate', view: 'resource',
        seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 1 });
      render(<PlanningBoardGanttView {...forwardProps()} scale={1} layout={layout} />);
      const viewport = screen.getByLabelText('ガントの日付と工程');
      const dayWidth = Number.parseFloat(screen.getAllByText('13時')[0]!.parentElement!.style.width);
      expect(viewport.scrollLeft).toBeCloseTo((layout.today + 12 / 24 - layout.start) * dayWidth);
    } finally {
      vi.useRealTimers();
    }
  });
  it('returns to the home position every ten minutes', () => {
    const sixHourDay = (1120 - 168) / (6 / 24);
    const at = (time: string) => ({ ...forwardProps(), scale: 1, layout: buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date(`2026-10-14T${time}:00+09:00`), scale: 1 }) });
    const { rerender } = render(<PlanningBoardGanttView {...at('13:20')} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    fireEvent.click(screen.getByRole('button', { name: '2時間進む' }));
    expect(viewport.scrollLeft).toBeCloseTo(sixHourDay * (15 + 10 / 60) / 24);
    rerender(<PlanningBoardGanttView {...at('13:29')} />);
    expect(viewport.scrollLeft).toBeCloseTo(sixHourDay * (15 + 10 / 60) / 24);
    rerender(<PlanningBoardGanttView {...at('13:30')} />);
    expect(viewport.scrollLeft).toBeCloseTo(sixHourDay * (13 + 20 / 60) / 24);
    rerender(<PlanningBoardGanttView {...at('14:00')} />);
    expect(viewport.scrollLeft).toBeCloseTo(sixHourDay * (13 + 50 / 60) / 24);
  });
  it('moves two hours with the arrow buttons and returns to today on each scale press', () => {
    const values = forwardProps([item()]);
    const { rerender } = render(<PlanningBoardGanttView {...values} homeKey={0} />);
    const viewport = screen.getByLabelText('ガントの日付と工程');
    const twoHours = (1120 - 168) / 2 / 12;
    fireEvent.click(screen.getByRole('button', { name: '2時間進む' }));
    fireEvent.click(screen.getByRole('button', { name: '2時間進む' }));
    expect(viewport.scrollLeft).toBeCloseTo(twoHours * 2);
    fireEvent.click(screen.getByRole('button', { name: '2時間戻る' }));
    expect(viewport.scrollLeft).toBeCloseTo(twoHours);
    rerender(<PlanningBoardGanttView {...values} homeKey={0} />);
    expect(viewport.scrollLeft).toBeCloseTo(twoHours);
    rerender(<PlanningBoardGanttView {...values} homeKey={1} />);
    expect(viewport.scrollLeft).toBe(0);
  });
  it('reorders machine lanes immediately on movement, and remembers the order on this kiosk', () => {
    localStorage.clear();
    const values = { ...forwardProps(chainItems()), preferenceScope: 'site:grinding' };
    const { unmount } = render(<PlanningBoardGanttView {...values} />);
    const lanes = () => [...document.querySelectorAll<HTMLElement>('[data-gantt-lane]')].map((lane) => lane.dataset.resourceCode);
    expect(lanes()).toEqual(['305', '306']);
    const target = document.querySelector('[data-resource-code="306"]')!;
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    const handle = screen.getByRole('button', { name: '資源CD 305の行を並べ替え' });
    const source = handle.closest<HTMLElement>('[data-gantt-lane-label]')!;
    expect(source.closest('[data-gantt-lane]')).toHaveAttribute('data-resource-code', '305');
    source.style.outline = '1px solid blue';
    source.style.outlineOffset = '-1px';
    source.style.backgroundColor = 'red';
    expect(handle).toHaveClass('touch-none');
    fireEvent.pointerDown(handle, { pointerId: 3, button: 0, clientX: 40, clientY: 60 });
    expect(document.querySelector('[data-planning-board-pane-ghost]')).toBeNull();
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 40, clientY: 69 });
    expect(document.querySelector('[data-planning-board-pane-ghost]')).toBeNull();
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 40, clientY: 140 });
    expect(source).toHaveAttribute('data-planning-board-drag-source', 'true');
    expect([source.style.outline, source.style.outlineOffset, source.style.backgroundColor]).toEqual(['3px solid rgb(251 191 36)', '-3px', 'red']);
    expect(source.closest('[data-gantt-lane]')).not.toHaveAttribute('data-planning-board-drag-source');
    expect((target as HTMLElement).style.outline).toBe('');
    expect(document.querySelector('[data-planning-board-pane-line]')).not.toHaveClass('hidden');
    expect(document.querySelector('[data-planning-board-pane-ghost]')).toHaveClass('border-2', 'border-amber-400');
    fireEvent.pointerUp(handle, { pointerId: 3, clientX: 40, clientY: 140 });
    expect(document.querySelector('[data-planning-board-pane-line]')).toBeNull();
    expect(source).not.toHaveAttribute('data-planning-board-drag-source');
    expect(source.style.outline).toBe('1px solid blue');
    expect(source.style.outlineOffset).toBe('-1px');
    expect(source.style.backgroundColor).toBe('red');
    expect(document.querySelector('[data-planning-board-pane-ghost]')).toBeNull();
    expect(lanes()).toEqual(['306', '305']);
    expect(JSON.parse(localStorage.getItem('kiosk.planning-board.resource-panes:site:grinding') ?? '[]')).toEqual(['306', '305']);
    expect(values.onToggleItem).not.toHaveBeenCalled();
    unmount();
    render(<PlanningBoardGanttView {...values} />);
    expect(lanes()).toEqual(['306', '305']);
    fireEvent.keyDown(screen.getByRole('button', { name: '資源CD 305の行を並べ替え' }), { key: 'ArrowUp', altKey: true });
    expect(lanes()).toEqual(['305', '306']);
    Reflect.deleteProperty(document, 'elementsFromPoint');
    localStorage.clear();
  });
  it('frames the machine name as soon as it is held, without moving', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps(chainItems())} />);
    const handle = screen.getByRole('button', { name: '資源CD 305の行を並べ替え' });
    fireEvent.pointerDown(handle, { pointerId: 4, button: 0, clientX: 40, clientY: 60 });
    expect(document.querySelector('[data-planning-board-pane-ghost]')).toBeNull();
    act(() => { vi.advanceTimersByTime(450); });
    expect(handle.closest('[data-gantt-lane-label]')).toHaveAttribute('data-planning-board-drag-source', 'true');
    expect(document.querySelector('[data-planning-board-pane-ghost]')).not.toBeNull();
    fireEvent.pointerUp(handle, { pointerId: 4, clientX: 40, clientY: 60 });
    expect(document.querySelector('[data-planning-board-pane-ghost]')).toBeNull();
    expect(handle.closest('[data-gantt-lane-label]')).not.toHaveAttribute('data-planning-board-drag-source');
  });
  it('keeps 研削 lanes above 切削 lanes even when the saved order puts a 切削 lane first', () => {
    localStorage.setItem('kiosk.planning-board.resource-panes:site:all', JSON.stringify(['306', '305']));
    const items = chainItems();
    const values = { ...forwardProps(items), preferenceScope: 'site:all',
      layout: buildPlanningBoardGanttLayout({ items, mode: 'forward', allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305', '306'],
        dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T09:00:00+09:00'), scale: 2,
        category: 'all', resourceCategories: { 305: 'grinding', 306: 'cutting' } }) };
    render(<PlanningBoardGanttView {...values} />);
    expect([...document.querySelectorAll<HTMLElement>('[data-gantt-lane]')].map((lane) => lane.dataset.resourceCode)).toEqual(['305', '306']);
    expect(screen.getAllByTestId('planning-gantt-category-header').map((header) => header.textContent)).toEqual(['研削', '切削']);
    localStorage.clear();
  });
  it('does not start a lane drag from the 8H/10H/24H buttons or a short press', () => {
    localStorage.clear();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const values = { ...forwardProps(chainItems()), preferenceScope: 'site:grinding' };
    render(<PlanningBoardGanttView {...values} />);
    const lanes = () => [...document.querySelectorAll<HTMLElement>('[data-gantt-lane]')].map((lane) => lane.dataset.resourceCode);
    const target = document.querySelector('[data-resource-code="306"]')!;
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: vi.fn(() => [target]) });
    const handle = screen.getByRole('button', { name: '資源CD 305の行を並べ替え' });
    fireEvent.pointerDown(handle, { pointerId: 4, button: 0, clientX: 40, clientY: 60 });
    act(() => vi.advanceTimersByTime(200));
    fireEvent.pointerUp(handle, { pointerId: 4, clientX: 40, clientY: 60 });
    const hours = within(screen.getByRole('group', { name: '305の1日の稼働時間' })).getByRole('button', { name: '10H' });
    fireEvent.pointerDown(hours, { pointerId: 5, button: 0, clientX: 40, clientY: 60 });
    act(() => vi.advanceTimersByTime(450));
    fireEvent.pointerUp(hours, { pointerId: 5, clientX: 40, clientY: 140 });
    fireEvent.click(hours);
    expect(lanes()).toEqual(['305', '306']);
    expect(values.onCapacityChange).toHaveBeenCalledWith('305', 10);
    expect(localStorage.getItem('kiosk.planning-board.resource-panes:site:grinding')).toBeNull();
    Reflect.deleteProperty(document, 'elementsFromPoint');
  });
  it('shows completed-only guidance and starts the viewport at today', () => {
    const values = forwardProps([item({ isCompleted: true })]);
    render(<PlanningBoardGanttView {...values} />);
    expect(screen.getByText('完了は「納期から」で表示')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-gantt-bar-a')).not.toBeInTheDocument();
    expect(screen.getByLabelText('ガントの日付と工程').scrollLeft).toBe(0);
  });
  it.each([8, 10, 24].flatMap(hours => [true, false].flatMap(pauses => [1, 2, 4, 14, 56].map(scale => ({ hours, pauses, scale })))))
    ('keeps every repeated band at the former daily left/width/top ($hours H, pauses=$pauses, scale=$scale)', ({ hours, pauses, scale }) => {
      const values = forwardProps();
      const capacity = { ...values.capacity, dailyHoursByResource: { '305': hours as 8 | 10 | 24 }, runsThroughBreaks: new Set(pauses ? [] : ['305']) };
      const { container } = render(<PlanningBoardGanttView {...values} scale={scale} capacity={capacity} />);
      const shades = [...container.querySelectorAll<HTMLElement>('[data-gantt-decoration="offHourBands"]')];
      const breaks = screen.queryAllByTestId('planning-gantt-break');
      if (hours === 24) { expect(shades).toHaveLength(0); expect(breaks).toHaveLength(0); return; }
      const periods = workingPeriods(hours);
      const gaps = [{ start: 0, end: periods[0]!.start }, { start: periods[periods.length - 1]!.end, end: 1 },
        ...(pauses ? periods.slice(1).map((period, index) => ({ start: periods[index]!.end, end: period.start })) : [])];
      const dayWidth = (1120 - 168) / (scale === 1 ? 0.25 : scale);
      const days = values.layout.end - values.layout.start;
      const bands = [...shades, ...breaks];
      expect(bands).toHaveLength(gaps.length);
      bands.forEach((band, index) => {
        const gap = gaps[index]!;
        const gradient = index < 2 ? band.style.backgroundImage : band.style.maskImage;
        const stops = [...gradient.matchAll(/([\d.]+)px/g)].map(match => Number(match[1]));
        expect(stops).toHaveLength(3);
        expect(stops[0]).toBeCloseTo((gap.end - gap.start) * dayWidth, 7);
        expect(stops[1]).toBeCloseTo(stops[0]!, 7);
        expect(stops[2]).toBeCloseTo(dayWidth, 7);
        expect(band).toHaveClass('absolute', 'inset-y-0', 'pointer-events-none');
        expect(parseFloat(band.style.width) + parseFloat(band.style.left)).toBeCloseTo(days * dayWidth, 7);
        for (let day = 0; day < days; day++) {
          // The previous implementation positioned each span independently with these expressions.
          expect(parseFloat(band.style.left) + day * stops[2]!).toBeCloseTo((day + gap.start) * dayWidth, 7);
          expect(stops[0]).toBeCloseTo((gap.end - gap.start) * dayWidth, 7);
        }
        if (index >= 2) {
          expect(band.style.backgroundSize).toBe(`${dayWidth}px 100%`);
          expect(band).toHaveClass('opacity-80');
        } else expect(gradient).toContain('rgb(2 6 23 / 0.55)');
      });
    });
  it('preserves off-hours shading and wraps the name to two lines and details to three', () => {
    render(<PlanningBoardGanttView {...forwardProps([item({ requiredMinutes: 480 })])} scale={1} />);
    const shades = Array.from(screen.getByTestId('planning-forward-lane-305').querySelectorAll('[data-gantt-decoration="offHourBands"]'));
    const days = new Set(shades.map(shade => shade.parentElement));
    expect(days.size).toBeGreaterThan(0);
    expect(shades).toHaveLength(days.size * 2);
    expect(shades.every(shade => !shade.className.includes('z-['))).toBe(true);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar).toHaveClass('h-[70px]');
    expect(bar).toHaveStyle({ top: '11px' });
    expect(screen.getByTestId('planning-forward-lane-305')).toHaveClass('border-slate-600');
    expect(screen.getByTestId('planning-board-gantt').querySelector('.top-9.border-l')).toBeNull();
    expect(bar.querySelector('b')).toHaveClass('line-clamp-2');
    expect(bar.querySelector('span.whitespace-nowrap')).toHaveClass('font-normal');
  });
  it('sizes bar text with the step saved on this terminal', () => {
    localStorage.setItem('kiosk-planning-board-gantt-font', JSON.stringify({ schemaVersion: 1, step: 16 }));
    try {
      render(<PlanningBoardGanttView {...forwardProps([item()])} />);
      expect(screen.getByTestId('planning-gantt-bar-a').style.fontSize).toBe('16px');
    } finally { localStorage.removeItem('kiosk-planning-board-gantt-font'); }
  });
  it('uses two lines at scale 1 and 2 and minutes at other scales, keeping process order only in the accessible label', () => {
    const values = forwardProps([item({ requiredMinutes: 480, processOrder: '987' })]);
    values.layout = buildPlanningBoardGanttLayout({ items: [item({ requiredMinutes: 480, processOrder: '987' })], mode: 'forward',
      allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, runsThroughBreaks: new Set(['305']),
      today: '2026-10-14', now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 });
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(bar).toHaveTextContent('部品26-1001 · P1 · 1個機種');
    expect(bar).not.toHaveTextContent('987');
    expect(bar).toHaveAccessibleName(/工順987/);
    rerender(<PlanningBoardGanttView {...values} scale={1} />);
    expect(bar).toHaveTextContent('部品26-1001 · P1 · 1個 · 機種');
    rerender(<PlanningBoardGanttView {...values} scale={4} />);
    expect(bar).toHaveTextContent('部品480分');
    expect(bar).not.toHaveTextContent('P1');
    rerender(<PlanningBoardGanttView {...values} scale={56} />);
    expect(bar).toBeEmptyDOMElement();
  });
  it('omits missing details and keeps the dashed unknown marker without process order', () => {
    const values = forwardProps([item({ requiredMinutes: 480, plannedQuantity: null, machineName: null }),
      item({ itemId: 'b', fhincd: 'P2', requiredMinutesKnown: false })]);
    render(<PlanningBoardGanttView {...values} scale={1} />);
    expect(screen.getByTestId('planning-gantt-bar-a')).toHaveTextContent('部品26-1001 · P1');
    expect(screen.getByTestId('planning-gantt-bar-a')).not.toHaveTextContent('個');
    expect(screen.getByTestId('planning-gantt-bar-b')).toHaveTextContent(/^所要不明$/);
    expect(screen.getByTestId('planning-gantt-bar-b')).toHaveClass('border-dashed');
  });
  it('subtracts 2px from every segment without changing time positions and keeps tiny bars visible', () => {
    const values = forwardProps([item({ requiredMinutes: 600 }), item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 1 })]);
    render(<PlanningBoardGanttView {...values} />);
    const bars = values.layout.groups[0]!.rows[0]!.bars;
    const dayWidth = (1120 - 168) / 2;
    bars[0]!.segments!.forEach((segment, index) => {
      const element = screen.getByTestId(`planning-gantt-bar-a${index ? `-segment-${index}` : ''}`);
      expect(parseFloat(element.style.width)).toBeCloseTo(Math.max(2, (segment.end - segment.start) * dayWidth - 2));
      expect(parseFloat(element.style.left)).toBeCloseTo((segment.start - values.layout.start) * dayWidth);
    });
    expect(screen.getByTestId('planning-gantt-bar-b')).toHaveStyle({ width: '2px' });
  });
  it('opens the full lane for the hovered job with queue positions and amber highlight', () => {
    const values = forwardProps(Array.from({ length: 12 }, (_, i) => item({ itemId: `job-${i}`, fhincd: `P${i}`,
      fhinmei: `部品${i}`, requiredMinutes: 10, alternateRank: i + 1, originalDueDate: '2026-10-13' })));
    render(<PlanningBoardGanttView {...values} resourceNameMap={{ '305': ['研削盤'] }} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-job-5'));
    const popover = screen.getByRole('region', { name: '305 研削盤 の次にやる順' });
    const cards = within(popover).getAllByTestId(/planning-forward-queue-card-/);
    expect(cards).toHaveLength(12);
    expect(cards[0]).toHaveTextContent('26-1001 · 10分');
    expect(cards[0]).not.toHaveTextContent('10分 · 1個');
    expect(within(cards[0]!).getByText('P0 · 1個')).toBeInTheDocument();
    expect(within(cards[7]!).getByText('P7 · 1個')).toBeInTheDocument();
    expect(cards[5]).toHaveClass('outline-amber-400', 'border-slate-950');
    expect(cards[5]).not.toHaveClass('border-rose-400');
    expect(cards[0]).not.toHaveClass('outline-amber-400');
    expect(cards[5]).toHaveTextContent('P5');
    expect(cards[0]).not.toHaveTextContent('4.');
    expect(cards[5]).not.toHaveTextContent('〜');
    expect(cards[5]).toHaveTextContent('機種');
    expect(cards[5]).toHaveTextContent(/開始 \d{2}\/\d{2}\(.\) \d{2}:\d{2}/);
    expect(within(cards[5]!).getByText('納期 10/13(火)')).toHaveClass('text-rose-300');
    expect(popover).not.toHaveTextContent('遅れ見込み');
    expect(popover.parentElement).toBe(document.body);
  });
  it('shows quantity ratios for piece queue cards and preserves ordinary row quantities', () => {
    const values = forwardProps([
      item({ itemId: 'piece:a', kind: 'piece', parentItemId: 'parent', quantity: 2, parentPlannedQuantity: 5, plannedQuantity: 2, requiredMinutes: 10 }),
      item({ itemId: 'row', fhincd: 'P2', plannedQuantity: 7, requiredMinutes: 10 })
    ]);
    render(<PlanningBoardGanttView {...values} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-piece:a'));
    expect(screen.getByTestId('planning-forward-queue-card-piece:a')).toHaveTextContent('P1 · 2／5');
    expect(screen.getByTestId('planning-forward-queue-card-piece:a')).not.toHaveTextContent('2個');
    expect(screen.getByTestId('planning-forward-queue-card-row')).toHaveTextContent('P2 · 7個');
  });
  it('scrolls the focused card to 160px from the left on opening', () => {
    const offset = vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'planning-forward-queue-card-job-5' ? 784 : 0;
    });
    try {
      const values = forwardProps(Array.from({ length: 12 }, (_, index) => item({ itemId: `job-${index}`, fhincd: `P${index}`, requiredMinutes: 10, alternateRank: index + 1 })));
      render(<PlanningBoardGanttView {...values} />);
      hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-job-5'));
      expect(screen.getByRole('region', { name: /の次にやる順/ }).firstElementChild!.scrollLeft).toBe(624);
    } finally { offset.mockRestore(); }
  });
  it('shows grey unarrived cards without start time, prevents dragging, and calls arrival controls', () => {
    const items = [item({ requiredMinutes: 60, alternateRank: 1 }),
      item({ itemId: 'b', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2, arrived: false }),
      item({ itemId: 'c', fhincd: 'P3', requiredMinutes: 60, alternateRank: 3, manualArrivalDate: '2026-10-14' })];
    const values = forwardProps(items);
    values.layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', arrivalFilterEnabled: true,
      allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'], dailyHoursByResource: {},
      today: '2026-10-14', now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 });
    const onArrivalChange = vi.fn();
    render(<PlanningBoardGanttView {...values} onArrivalChange={onArrivalChange} />);
    expect(screen.queryByTestId('planning-gantt-bar-b')).not.toBeInTheDocument();
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const hidden = screen.getByTestId('planning-forward-queue-card-b');
    expect(hidden).toHaveClass('border-slate-950', 'text-slate-500');
    expect(hidden).not.toHaveTextContent('10/14(水)');
    fireEvent.pointerDown(hidden, { button: 0, pointerId: 1, clientX: 100 });
    fireEvent.pointerMove(hidden, { pointerId: 1, clientX: 400 });
    fireEvent.pointerUp(hidden, { pointerId: 1, clientX: 400 });
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
    const arrive = within(hidden).getByRole('button', { name: '着', exact: true });
    expect(arrive).toHaveClass('h-5');
    fireEvent.click(arrive);
    expect(onArrivalChange).toHaveBeenCalledWith(items[1], true);
    const arrived = screen.getByTestId('planning-forward-queue-card-c');
    expect(arrived).toHaveTextContent('10/14(水)');
    fireEvent.click(within(arrived).getByRole('button', { name: '取消・手押1014' }));
    expect(onArrivalChange).toHaveBeenLastCalledWith(items[2], false);
  });

  it.each([true, false])('cancels a manual arrival while its pair partner has not arrived (arrival filter %s)', (arrivalFilterEnabled) => {
    const items = [item({ requiredMinutes: 60, alternateRank: 1 }),
      item({ itemId: 'manual', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2, arrived: true, waitingForPair: true, manualArrivalDate: '2026-10-14' }),
      item({ itemId: 'automatic', fhincd: 'P3', requiredMinutes: 60, alternateRank: 3, arrived: true, waitingForPair: true, manualArrivalDate: null })];
    const values = forwardProps(items);
    values.layout = buildPlanningBoardGanttLayout({ items, mode: 'forward', arrivalFilterEnabled,
      allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'], dailyHoursByResource: {},
      today: '2026-10-14', now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 });
    const onArrivalChange = vi.fn();
    render(<PlanningBoardGanttView {...values} onArrivalChange={onArrivalChange} />);
    expect(screen.queryAllByTestId('planning-gantt-bar-manual')).toHaveLength(arrivalFilterEnabled ? 0 : 1);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const manual = within(screen.getByTestId('planning-forward-queue-card-manual'));
    expect(manual.queryByRole('button', { name: '着', exact: true })).not.toBeInTheDocument();
    fireEvent.click(manual.getByRole('button', { name: '取消・手押1014' }));
    expect(onArrivalChange).toHaveBeenCalledWith(items[1], false);
    expect(within(screen.getByTestId('planning-forward-queue-card-automatic')).queryAllByRole('button', { name: '着', exact: true }))
      .toHaveLength(arrivalFilterEnabled ? 1 : 0);
  });

  it('shows first-process 着/外 on both waiting and arrived cards and toggles the selected state', () => {
    const onFirstProcessArrivalChange = vi.fn();
    const items = [item({ requiredMinutes: 60, alternateRank: 1 }),
      item({ itemId: 'first', fhincd: 'P2', requiredMinutes: 60, alternateRank: 2, arrived: false, isFirstProcess: true, firstProcessState: null }),
      item({ itemId: 'arrived-first', fhincd: 'P3', requiredMinutes: 60, alternateRank: 3, arrived: true, isFirstProcess: true, firstProcessState: 'arrived' })];
    const makeProps = () => ({ ...forwardProps(items), layout: buildPlanningBoardGanttLayout({ items, mode: 'forward', arrivalFilterEnabled: true,
      allocation: 'alternate', view: 'resource', seibanOrder: [], resources: ['305'], dailyHoursByResource: {},
      today: '2026-10-14', now: new Date('2026-10-14T09:00:00+09:00'), scale: 2 }), onFirstProcessArrivalChange });
    const view = render(<PlanningBoardGanttView {...makeProps()} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const buttons = (id = 'first') => {
      const card = within(screen.getByTestId(`planning-forward-queue-card-${id}`));
      expect(card.queryByRole('button', { name: /^取消/ })).not.toBeInTheDocument();
      return [card.getByRole('button', { name: '着', exact: true }), card.getByRole('button', { name: '外', exact: true })];
    };
    expect(buttons()[0].parentElement).toHaveClass('grid', 'grid-cols-2');
    expect(buttons()[0]).toHaveAttribute('aria-pressed', 'false');
    expect(buttons()[1]).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(buttons()[1]);
    expect(onFirstProcessArrivalChange).toHaveBeenLastCalledWith(items[1], 'excluded');
    items[1] = { ...items[1]!, firstProcessState: 'excluded' };
    view.rerender(<PlanningBoardGanttView {...makeProps()} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    expect(buttons()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(buttons()[1]).toHaveClass('bg-white', 'text-slate-950');
    fireEvent.click(buttons()[1]);
    expect(onFirstProcessArrivalChange).toHaveBeenLastCalledWith(items[1], null);
    fireEvent.click(buttons()[0]);
    expect(onFirstProcessArrivalChange).toHaveBeenLastCalledWith(items[1], 'arrived');
    items[1] = { ...items[1]!, firstProcessState: 'arrived', arrived: true };
    view.rerender(<PlanningBoardGanttView {...makeProps()} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    expect(buttons()[0]).toHaveAttribute('aria-pressed', 'true');
    expect(buttons()[1]).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(buttons()[0]);
    expect(onFirstProcessArrivalChange).toHaveBeenLastCalledWith(items[1], null);
    expect(buttons('arrived-first')[0]).toHaveAttribute('aria-pressed', 'true');
    expect(buttons('arrived-first')[1]).toHaveAttribute('aria-pressed', 'false');
  });

  it('clamps the fixed popover inside the viewport near the bottom-right corner', () => {
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'region'
        ? { width: 330, height: 160 } as DOMRect
        : { left: window.innerWidth - 10, bottom: window.innerHeight - 5 } as DOMRect;
    });
    try {
      render(<PlanningBoardGanttView {...forwardProps()} />);
      hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
      expect(screen.getByRole('region', { name: /の次にやる順/ })).toHaveStyle({ left: `${window.innerWidth - 338}px`, top: `${window.innerHeight - 168}px` });
    } finally { measure.mockRestore(); }
  });
  it('opens the queue after exactly 2000ms of mouse hovering on a bar', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    fireEvent.pointerEnter(screen.getByTestId('planning-gantt-bar-a'), { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1999));
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole('region', { name: /の次にやる順/ })).toBeInTheDocument();
  });
  it('follows the cursor to the next bar at once while the queue is open', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    hoverBarAndWaitForQueue(bar);
    fireEvent.pointerLeave(bar, { pointerType: 'mouse' });
    fireEvent.pointerEnter(screen.getByTestId('planning-gantt-bar-b'), { pointerType: 'mouse' });
    expect(screen.getByTestId('planning-forward-queue-card-b')).toHaveClass('outline-amber-400');
    expect(screen.getByTestId('planning-forward-queue-card-a')).not.toHaveClass('outline-amber-400');
  });
  it('follows the cursor across a gap between bars and waits 2000ms again after a long gap', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const a = screen.getByTestId('planning-gantt-bar-a');
    const b = screen.getByTestId('planning-gantt-bar-b');
    hoverBarAndWaitForQueue(a);
    fireEvent.pointerLeave(a, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    fireEvent.pointerEnter(b, { pointerType: 'mouse' });
    expect(screen.getByTestId('planning-forward-queue-card-b')).toHaveClass('outline-amber-400');
    fireEvent.pointerLeave(b, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1400));
    fireEvent.pointerEnter(a, { pointerType: 'mouse' });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByTestId('planning-forward-queue-card-a')).toHaveClass('outline-amber-400');
  });
  it('cancels the pending queue when the mouse leaves the bar before it opens', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerEnter(bar, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.pointerLeave(bar, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
  });
  it('cancels the pending queue on bar pointerdown before it opens', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerEnter(bar, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.pointerDown(bar, { pointerType: 'mouse', clientX: 100, button: 0 });
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    fireEvent.pointerCancel(bar, { pointerType: 'mouse' });
  });
  it('does not pin on a brief mouse visit and switches to the next hovered bar', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    fireEvent.pointerEnter(panel, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    fireEvent.pointerLeave(panel, { pointerType: 'mouse' });
    expect(panel).not.toHaveAttribute('data-pinned', 'true');
    const nextBar = screen.getByTestId('planning-gantt-bar-b');
    fireEvent.pointerEnter(nextBar, { pointerType: 'mouse' });
    const nextPanel = screen.getByRole('region', { name: /の次にやる順/ });
    expect(screen.getByTestId('planning-forward-queue-card-b')).toHaveClass('outline-amber-400');
    expect(screen.getByTestId('planning-forward-queue-card-a')).not.toHaveClass('outline-amber-400');
    act(() => vi.advanceTimersByTime(3000));
    expect(nextPanel).toBeInTheDocument();
    expect(nextPanel).not.toHaveAttribute('data-pinned', 'true');
    fireEvent.pointerLeave(nextBar, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(300));
    expect(nextPanel).not.toBeInTheDocument();
  });
  it('pins after exactly 3000ms of mouse hovering and cancels the pending hide', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    hoverBarAndWaitForQueue(bar);
    fireEvent.pointerLeave(bar, { pointerType: 'mouse' });
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    fireEvent.pointerEnter(panel, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(2999));
    expect(panel).toBeInTheDocument();
    expect(panel).not.toHaveAttribute('data-pinned', 'true');
    act(() => vi.advanceTimersByTime(1));
    expect(panel).toHaveAttribute('data-pinned', 'true');
    expect(panel).toHaveClass('border-2', 'border-amber-400');
  });
  it('pins immediately when a card is pressed during the hover-to-pin delay', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    fireEvent.pointerEnter(panel, { pointerType: 'mouse' });
    expect(panel).not.toHaveAttribute('data-pinned', 'true');
    fireEvent.pointerDown(screen.getByTestId('planning-forward-queue-card-a'), { pointerType: 'mouse', button: 0 });
    expect(panel).toHaveAttribute('data-pinned', 'true');
  });
  it('keeps an unpinned mouse-hovered popover open across a layout rebuild', () => {
    vi.useFakeTimers();
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    fireEvent.pointerEnter(panel, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(1000));
    rerender(<PlanningBoardGanttView {...values} layout={{ ...values.layout }} />);
    expect(panel).toBeInTheDocument();
    expect(panel).not.toHaveAttribute('data-pinned', 'true');
    act(() => vi.advanceTimersByTime(2000));
    expect(panel).toHaveAttribute('data-pinned', 'true');
  });
  it('pins after hovering, ignores hover changes and leaving, and closes outside or on Escape', () => {
    vi.useFakeTimers();
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    hoverBarAndWaitForQueue(bar);
    fireEvent.pointerLeave(bar);
    act(() => vi.advanceTimersByTime(299));
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    fireEvent.pointerEnter(panel, { pointerType: 'mouse' });
    act(() => vi.advanceTimersByTime(3000));
    fireEvent.pointerLeave(panel, { pointerType: 'mouse' });
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-b'));
    expect(panel).toHaveAttribute('data-pinned', 'true');
    expect(screen.getByTestId('planning-forward-queue-card-a')).toHaveClass('outline-amber-400');
    fireEvent.pointerDown(document.body);
    expect(panel).not.toBeInTheDocument();
    hoverBarAndWaitForQueue(bar);
    fireEvent.pointerDown(screen.getByRole('region', { name: /の次にやる順/ }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).toBeNull();
    hoverBarAndWaitForQueue(bar); fireEvent.pointerLeave(bar);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).toBeNull();
  });
  it('keeps pinned position and scroll on refresh, uses latest order and closes if the item disappears', () => {
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const panel = screen.getByRole('region', { name: /の次にやる順/ });
    fireEvent.pointerDown(panel);
    const position = panel.getAttribute('style');
    const scroll = panel.firstElementChild!;
    scroll.scrollLeft = 42;
    const next = forwardProps([item({ itemId: 'b', fhincd: 'P2', alternateRank: 1 }), item({ alternateRank: 2 })]);
    rerender(<PlanningBoardGanttView {...next} />);
    expect(panel).toBeInTheDocument();
    expect(panel.getAttribute('style')).toBe(position);
    expect(scroll.scrollLeft).toBe(42);
    expect(within(panel).getAllByTestId(/planning-forward-queue-card-/).map((card) => card.dataset.testid)).toEqual(['planning-forward-queue-card-b', 'planning-forward-queue-card-a']);
    rerender(<PlanningBoardGanttView {...forwardProps([item({ itemId: 'b' })])} />);
    expect(panel).not.toBeInTheDocument();
  });
  it.each([false, true])('requires a stationary 220ms touch hold (early movement: %s)', (earlyMove) => {
    vi.useFakeTimers();
    const values = laterProps();
    render(<PlanningBoardGanttView {...values} />);
    fireEvent.click(screen.getByRole('button', { name: '305の先の待ち' }));
    const card = screen.getByTestId('planning-forward-queue-card-b');
    fireEvent.pointerDown(card, { pointerType: 'touch', clientX: 100, clientY: 100, button: 0 });
    act(() => vi.advanceTimersByTime(219));
    expect(screen.queryByTestId('planning-gantt-drag-ghost')).toBeNull();
    if (earlyMove) fireEvent.pointerMove(card, { pointerType: 'touch', clientX: 120, clientY: 100 });
    act(() => vi.advanceTimersByTime(1));
    fireEvent.pointerMove(card, { pointerType: 'touch', clientX: 0, clientY: 20 });
    fireEvent.pointerUp(card, { pointerType: 'touch', clientX: 0, clientY: 20 });
    expect(values.resourceMove.onResourceReorder).toHaveBeenCalledTimes(earlyMove ? 0 : 1);
  });
  it.each(['touch', 'pen'])('shows the chain on a %s tap without opening the popover or selecting', (pointerType) => {
    vi.useFakeTimers();
    const values = forwardProps();
    render(<PlanningBoardGanttView {...values} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerEnter(bar, { pointerType });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    fireEvent.pointerDown(bar, { pointerType, clientX: 100, button: 0 });
    fireEvent.pointerUp(bar, { pointerType, clientX: 107 });
    fireEvent.pointerLeave(bar, { pointerType });
    act(() => vi.advanceTimersByTime(500));
    fireEvent.click(bar);
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    expect(values.onToggleItem).not.toHaveBeenCalled();
    fireEvent.pointerDown(document.body, { pointerType });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
  });
  it('does not open the hover popover while a clicked bar shows its chain', () => {
    render(<PlanningBoardGanttView {...forwardProps()} />);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { pointerType: 'mouse', button: 0 });
    fireEvent.pointerUp(bar, { pointerType: 'mouse' });
    fireEvent.click(bar);
    expect(screen.getByTestId('planning-gantt-chain-strip')).toBeInTheDocument();
    hoverBarAndWaitForQueue(bar);
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    fireEvent.click(bar);
    expect(screen.queryByTestId('planning-gantt-chain-strip')).not.toBeInTheDocument();
    hoverBarAndWaitForQueue(bar);
    expect(screen.getByRole('region', { name: /の次にやる順/ })).toBeInTheDocument();
  });
  it('closes on Escape, viewport scroll, bar drag, scale, data and mode changes', () => {
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    const open = () => {
      hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
      expect(screen.getByRole('region', { name: /の次にやる順/ })).toBeInTheDocument();
    };
    open(); fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    open(); fireEvent.scroll(screen.getByLabelText('ガントの日付と工程'));
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    open();
    const bar = screen.getByTestId('planning-gantt-bar-a');
    fireEvent.pointerDown(bar, { clientX: 100, button: 0 });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    fireEvent.pointerMove(bar, { clientX: 108 });
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    fireEvent.pointerCancel(bar);
    open(); rerender(<PlanningBoardGanttView {...values} scale={4} />);
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    open(); rerender(<PlanningBoardGanttView {...forwardProps()} scale={4} />);
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
    open(); rerender(<PlanningBoardGanttView {...props()} />);
    expect(screen.queryByRole('region', { name: /の次にやる順/ })).not.toBeInTheDocument();
  });
  describe('queue edge auto-scroll', () => {
    function setup() {
      const frames = new Map<number, FrameRequestCallback>();
      let frameId = 0;
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
        frames.set(++frameId, callback);
        return frameId;
      });
      vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
      const frame = (count = 1) => {
        for (let i = 0; i < count; i++) act(() => {
          const callbacks = [...frames.values()];
          frames.clear();
          callbacks.forEach(callback => callback(0));
        });
      };
      const values = forwardProps(['a', 'b', 'c', 'd', 'e'].map((id, index) => item({
        itemId: id, fhincd: `P${index}`, alternateRank: index + 1
      })));
      const view = render(<PlanningBoardGanttView {...values} />);
      hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
      const panel = screen.getByRole('region', { name: /の次にやる順/ });
      const strip = panel.firstElementChild as HTMLElement;
      const rect = (left: number, top: number, width: number, height: number) => ({
        left, right: left + width, top, bottom: top + height, width, height
      } as DOMRect);
      vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(rect(80, 80, 340, 200));
      vi.spyOn(strip, 'getBoundingClientRect').mockReturnValue(rect(100, 100, 300, 160));
      let scrollLeft = 0;
      Object.defineProperty(strip, 'scrollLeft', {
        configurable: true, get: () => scrollLeft,
        set: (value: number) => { scrollLeft = Math.max(0, Math.min(480, value)); }
      });
      within(panel).getAllByTestId(/planning-forward-queue-card-/).forEach((card, index) => {
        vi.spyOn(card, 'getBoundingClientRect').mockImplementation(() => rect(100 + index * 156 - strip.scrollLeft, 100, 150, 160));
      });
      const card = screen.getByTestId('planning-forward-queue-card-a');
      const move = (x: number, y = 150) => fireEvent.pointerMove(card, { clientX: x, clientY: y });
      const begin = (x: number) => {
        fireEvent.pointerDown(card, { clientX: 175, clientY: 150, button: 0 });
        move(x);
      };
      return { ...view, values, panel, strip, card, frame, move, begin };
    }

    it('keeps scrolling with a parked mouse and ramps from 2px to 24px per frame', () => {
      const { strip, frame, move, begin } = setup();
      begin(336);
      frame(2);
      expect(strip.scrollLeft).toBe(4);
      move(368);
      frame();
      expect(strip.scrollLeft).toBe(17);
      move(400);
      frame();
      expect(strip.scrollLeft).toBe(41);
      move(410);
      frame();
      expect(strip.scrollLeft).toBe(65);
    });

    it('stops in the middle and after pointerup', () => {
      const { strip, card, frame, move, begin } = setup();
      begin(400);
      frame();
      move(250);
      frame(3);
      expect(strip.scrollLeft).toBe(24);
      move(400);
      frame();
      expect(strip.scrollLeft).toBe(48);
      fireEvent.pointerUp(card, { clientX: 400, clientY: 150 });
      frame(3);
      expect(strip.scrollLeft).toBe(48);
    });

    it('scrolls left and clamps at both ends without refreshing the arrow at a clamp', () => {
      const { strip, card, frame, move, begin } = setup();
      strip.scrollLeft = 30;
      begin(90);
      frame();
      expect(strip.scrollLeft).toBe(6);
      frame();
      expect(strip.scrollLeft).toBe(0);
      frame(); // Flush the final scroll preview batched into the next animation frame.
      const measure = vi.mocked(card.getBoundingClientRect);
      measure.mockClear();
      frame(2);
      expect(strip.scrollLeft).toBe(0);
      expect(measure).not.toHaveBeenCalled();
      strip.scrollLeft = 470;
      move(410);
      frame();
      expect(strip.scrollLeft).toBe(480);
      frame(); // Flush the final scroll preview before checking the stationary clamp.
      measure.mockClear();
      frame(2);
      expect(strip.scrollLeft).toBe(480);
      expect(measure).not.toHaveBeenCalled();
    });

    it('updates the insertion target and arrow while parked, then reorders at the new target', () => {
      const { values, card, frame, begin } = setup();
      begin(400);
      expect(screen.getByTestId('planning-forward-queue-insertion').parentElement).toHaveAttribute('data-testid', 'planning-forward-queue-card-c');
      const arrow = screen.getByTestId('planning-gantt-drag-arrow').querySelector('path[stroke]')!;
      const initialPath = arrow.getAttribute('d');
      frame(4);
      expect(screen.getByTestId('planning-forward-queue-insertion').parentElement).toHaveAttribute('data-testid', 'planning-forward-queue-card-d');
      expect(arrow.getAttribute('d')).not.toBe(initialPath);
      fireEvent.pointerUp(card, { clientX: 400, clientY: 150 });
      expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ itemId: 'a' }), expect.objectContaining({ itemId: 'd' }), 'before'
      );
    });

    it.each([[400, 79], [400, 281], [79, 150], [421, 150]])('does not scroll outside the panel at (%i, %i)', (x, y) => {
      const { strip, panel, frame, move, begin } = setup();
      // Hit testing alone must not enable auto-scroll outside the panel rect.
      vi.mocked(document.elementsFromPoint).mockReturnValue([panel]);
      begin(400);
      move(x, y);
      frame(3);
      expect(strip.scrollLeft).toBe(0);
    });

    it('starts touch scrolling only after moving 8px after the long press and preserves touch scroll prevention', () => {
      vi.useFakeTimers();
      const { strip, card, panel, frame, move } = setup();
      fireEvent.pointerDown(card, { pointerType: 'touch', clientX: 400, clientY: 150, button: 0 });
      act(() => vi.advanceTimersByTime(219));
      frame();
      expect(strip.scrollLeft).toBe(0);
      act(() => vi.advanceTimersByTime(1));
      expect(card.style.touchAction).toBe('none');
      expect(fireEvent.touchMove(panel)).toBe(false);
      frame(2);
      expect(strip.scrollLeft).toBe(0);
      move(393);
      frame(2);
      expect(strip.scrollLeft).toBe(0);
      move(408);
      frame(2);
      expect(strip.scrollLeft).toBe(48);
      move(250);
      frame();
      expect(strip.scrollLeft).toBe(48);
      fireEvent.pointerCancel(card);
      expect(card.style.touchAction).toBe('');
    });

    it('keeps scrolling across a layout rebuild', () => {
      const { values, strip, frame, begin, rerender } = setup();
      begin(400);
      frame();
      expect(strip.scrollLeft).toBe(24);
      rerender(<PlanningBoardGanttView {...values} layout={{ ...values.layout }} />);
      frame();
      expect(strip.scrollLeft).toBeGreaterThan(24);
    });

    it.each(['pointercancel', 'lostpointercapture', 'unmount'])('stops on %s', (reason) => {
      const { strip, card, frame, begin, unmount } = setup();
      begin(400);
      frame();
      expect(strip.scrollLeft).toBe(24);
      if (reason === 'unmount') unmount();
      else if (reason === 'pointercancel') fireEvent.pointerCancel(card);
      else fireEvent.lostPointerCapture(card);
      frame(3);
      expect(strip.scrollLeft).toBe(24);
    });
  });

  describe('queue window over a long lane', () => {
    const COUNT = 15_000;
    const FOCUS = 7_500;
    function mountLongQueue(override: (index: number) => Partial<GrindingPlanningBoardItem> = () => ({})) {
      const values = forwardProps(Array.from({ length: COUNT }, (_, index) => item({ itemId: `j${index}`, fhincd: `P${index}`, requiredMinutes: 10, alternateRank: index + 1, ...override(index) })));
      const hovered = values.layout.groups[0]!.rows.flatMap((row) => row.bars).find((bar) => bar.item.itemId === `j${FOCUS}`)!;
      const handle = createRef<ForwardQueueHandle>();
      const anchor = document.createElement('button');
      render(<PlanningBoardForwardQueuePopover ref={handle} viewport={{ current: null }} lanes={{ current: [] }} start={values.layout.start} dayWidth={100}
        onDragPreview={vi.fn()} draggedItemId={null} onResourceReorder={values.resourceMove.onResourceReorder} layout={values.layout} scale={2}
        resourceNameMap={{}} disabled={false} dragDisabled={false} resourceView />);
      act(() => handle.current!.show(hovered, anchor, true));
      const panel = screen.getByRole('region', { name: /の次にやる順/ });
      const strip = panel.firstElementChild as HTMLElement;
      const mounted = () => within(panel).queryAllByTestId(/planning-forward-queue-card-/);
      const scrollTo = async (index: number, expected: string) => {
        strip.scrollLeft = 4 + index * 156;
        fireEvent.scroll(strip);
        await waitFor(() => expect(screen.getByTestId(`planning-forward-queue-card-${expected}`)).toBeInTheDocument());
      };
      return { values, panel, strip, mounted, scrollTo, cards: forwardQueueWindow(values.layout, hovered) };
    }
    it('mounts only the cards around the focused one, at their full-queue positions', () => {
      const { strip, mounted } = mountLongQueue();
      expect(mounted().length).toBeLessThanOrEqual(60);
      expect(screen.getByTestId(`planning-forward-queue-card-j${FOCUS}`)).toHaveAttribute('data-queue-position', String(FOCUS + 1));
      expect(strip.scrollLeft).toBe(4 + FOCUS * 156 - 160);
    });
    it('mounts the cards at the scrolled position and drops the old ones', async () => {
      const { scrollTo, mounted } = mountLongQueue();
      await scrollTo(3000, 'j3000');
      expect(screen.getByTestId('planning-forward-queue-card-j3000')).toHaveAttribute('data-queue-position', '3001');
      expect(screen.queryByTestId(`planning-forward-queue-card-j${FOCUS}`)).toBeNull();
      expect(mounted().length).toBeLessThanOrEqual(60);
    });
    it('keeps the grabbed card mounted outside the window until it is released', async () => {
      const { scrollTo, mounted } = mountLongQueue();
      const grabbed = screen.getByTestId(`planning-forward-queue-card-j${FOCUS}`);
      fireEvent.pointerDown(grabbed, { clientX: 100, button: 0 });
      await scrollTo(3000, 'j3000');
      expect(screen.getByTestId(`planning-forward-queue-card-j${FOCUS}`)).toBe(grabbed);
      fireEvent.pointerUp(grabbed, { clientX: 100 });
      await waitFor(() => expect(screen.queryByTestId(`planning-forward-queue-card-j${FOCUS}`)).toBeNull());
      expect(mounted().length).toBeLessThanOrEqual(60);
    });
    it.each([[3000, 380, 'j3002', 'before'], [14_980, 3100, 'j14999', 'after']] as const)('reorders against the right card after scrolling to %i', async (scrolled, x, target, placement) => {
      const { values, panel, strip, scrollTo } = mountLongQueue();
      const grabbed = screen.getByTestId(`planning-forward-queue-card-j${FOCUS}`);
      fireEvent.pointerDown(grabbed, { clientX: 0, button: 0 });
      await scrollTo(scrolled, `j${scrolled}`);
      for (const card of within(panel).getAllByTestId(/planning-forward-queue-card-/)) {
        const left = (Number(card.dataset.queuePosition) - 1) * 156 - strip.scrollLeft;
        vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ left, width: 150 } as DOMRect);
      }
      vi.mocked(document.elementsFromPoint).mockReturnValue([panel]);
      fireEvent.pointerMove(grabbed, { clientX: x });
      fireEvent.pointerUp(grabbed, { clientX: x });
      expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ itemId: `j${FOCUS}` }), expect.objectContaining({ itemId: target }), placement);
    });
    it('keeps the tallest card mounted wherever the strip is scrolled', async () => {
      const { scrollTo } = mountLongQueue((index) => index === 12_000 ? { isFirstProcess: true } : {});
      expect(screen.getByTestId('planning-forward-queue-card-j12000')).toBeInTheDocument();
      await scrollTo(3000, 'j3000');
      expect(screen.getByTestId('planning-forward-queue-card-j12000')).toHaveAttribute('data-queue-position', '12001');
    });
    it('drops against the card under the pointer when the strip scrolled in the same frame', () => {
      const { values, panel, strip } = mountLongQueue();
      const grabbed = screen.getByTestId(`planning-forward-queue-card-j${FOCUS}`);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        return { left: (Number(this.dataset.queuePosition ?? 1) - 1) * 156 - strip.scrollLeft, width: 150 } as DOMRect;
      });
      vi.mocked(document.elementsFromPoint).mockReturnValue([panel]);
      fireEvent.pointerDown(grabbed, { clientX: 0, button: 0 });
      fireEvent.pointerMove(grabbed, { clientX: 380 });
      strip.scrollLeft = 4 + 3000 * 156;
      fireEvent.pointerUp(grabbed, { clientX: 380 });
      expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ itemId: `j${FOCUS}` }), expect.objectContaining({ itemId: 'j3002' }), 'before');
    });
    it('keeps the full strip width with leading margin, mounted cards and a trailing spacer', async () => {
      const { strip, scrollTo } = mountLongQueue();
      const width = () => Array.from(strip.children as HTMLCollectionOf<HTMLElement>).reduce((sum, child, index) =>
        sum + (index ? 6 : 0) + parseFloat(child.style.marginLeft || '0') + parseFloat(child.style.width), 0);
      expect(width()).toBe(COUNT * 156 - 6);
      await scrollTo(14_990, 'j14999');
      expect(width()).toBe(COUNT * 156 - 6);
      expect(strip.lastElementChild).toHaveAttribute('data-queue-position', '15000');
    });
  });

  function dragQueue(source: string, destination: number) {
    vi.mocked(document.elementsFromPoint).mockReturnValue([screen.getByRole('region', { name: /の次にやる順/ })]);
    const cards = screen.getAllByTestId(/planning-forward-queue-card-/);
    cards.forEach((card, index) => vi.spyOn(card, 'getBoundingClientRect').mockReturnValue({ left: index * 156, width: 150 } as DOMRect));
    const card = screen.getByTestId(`planning-forward-queue-card-${source}`);
    fireEvent.pointerDown(card, { clientX: source === 'a' ? 50 : 200, button: 0 });
    fireEvent.pointerMove(card, { clientX: destination });
    return card;
  }
  it.each([['a', 'b', 350, 'after'], ['b', 'a', 0, 'before']] as const)('reorders card %s relative to %s %i %s', (source, target, destination, placement) => {
    const values = forwardProps();
    render(<PlanningBoardGanttView {...values} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const card = dragQueue(source, destination);
    const marker = screen.getByTestId('planning-forward-queue-insertion');
    expect(screen.getByTestId('planning-gantt-drag-arrow')).toBeInTheDocument();
    expect(card).toHaveClass('outline-dashed');
    expect(screen.getByTestId(`planning-gantt-bar-${source}`)).toHaveStyle({ outline: '3px dashed rgb(251 191 36)' });
    expect(marker).toHaveClass('bg-emerald-300', placement === 'before' ? '-left-1.5' : '-right-1');
    expect(marker.parentElement).toBe(screen.getByTestId(`planning-forward-queue-card-${target}`));
    screen.getAllByTestId(/^planning-forward-queue-card-/).forEach((queued) => expect(queued.style.transform).toBe(''));
    fireEvent.pointerUp(card, { clientX: destination });
    expect(values.resourceMove.onResourceReorder).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ itemId: source }), expect.objectContaining({ itemId: target }), placement);
    expect(values.onToggleItem).not.toHaveBeenCalled();
  });
  it('flashes both the moved card and bar after the saved order changes', () => {
    const values = forwardProps();
    const { rerender } = render(<PlanningBoardGanttView {...values} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    fireEvent.pointerEnter(screen.getByRole('region', { name: /の次にやる順/ }));
    const card = dragQueue('a', 350);
    const cardAnimation = vi.fn();
    const barAnimation = vi.fn();
    card.animate = cardAnimation;
    screen.getByTestId('planning-gantt-bar-a').animate = barAnimation;
    fireEvent.pointerUp(card, { clientX: 350 });
    expect(cardAnimation).not.toHaveBeenCalled();
    const next = forwardProps([item({ itemId: 'b', fhincd: 'P2', alternateRank: 1 }), item({ alternateRank: 2 })]);
    rerender(<PlanningBoardGanttView {...next} />);
    expect(cardAnimation).toHaveBeenCalledWith(expect.any(Array), { duration: 850 });
    expect(barAnimation).toHaveBeenCalledWith(expect.any(Array), { duration: 850 });
    expect(screen.getByRole('region', { name: /の次にやる順/ })).toHaveAttribute('data-pinned', 'true');
  });
  it.each(['dragDisabled', 'disabled', 'resourceView', 'specialDue', 'threshold', 'cancel'] as const)('blocks queue reorder for %s', (guard) => {
    const values = forwardProps(guard === 'specialDue' ? [item({ specialDue: { kind: 'today', expiresAt: '2026-10-14T15:00:00Z' } }), item({ itemId: 'b', fhincd: 'P2' })] : undefined);
    render(<PlanningBoardGanttView {...values} disabled={guard === 'disabled'} dragDisabled={guard === 'dragDisabled'} resourceView={guard !== 'resourceView'} />);
    hoverBarAndWaitForQueue(screen.getByTestId('planning-gantt-bar-a'));
    const destination = guard === 'threshold' ? 57 : 350;
    const card = dragQueue('a', destination);
    if (guard === 'cancel') fireEvent.pointerCancel(card);
    else expect(screen.queryByTestId('planning-forward-queue-insertion')).not.toBeInTheDocument();
    fireEvent.pointerUp(card, { clientX: destination });
    expect(values.resourceMove.onResourceReorder).not.toHaveBeenCalled();
  });

  describe('at 70% page zoom', () => {
    beforeEach(() => {
      document.documentElement.style.zoom = '0.7';
      // jsdom does not include CSS zoom in computed styles yet.
      const computedStyle = window.getComputedStyle;
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
        const style = computedStyle(element);
        if (element === document.documentElement) Object.defineProperty(style, 'zoom', { value: '0.7' });
        return style;
      });
    });
    afterEach(() => { document.documentElement.style.zoom = ''; vi.restoreAllMocks(); });

    it('fills the remaining height, uses layout width for bars, and pans by the visual pointer distance', () => {
      render(<PlanningBoardGanttView {...forwardProps()} scale={1} colorBySeiban />);
      const viewport = screen.getByLabelText('ガントの日付と工程');
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ top: 140 } as DOMRect);
      Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 1600 });
      Object.defineProperty(screen.getByRole('group', { name: '製番の色分け凡例' }), 'offsetHeight', { configurable: true, value: 40 });
      fireEvent(window, new Event('resize'));
      expect(viewport.style.height).toBe(`${Math.floor((window.innerHeight - 140) / 0.7 - 10 - 40)}px`);
      expect(parseFloat(screen.getByTestId('planning-gantt-bar-a').style.width)).toBeCloseTo((1600 - 168) / 6 - 2);
      viewport.scrollLeft = 200;
      viewport.scrollTop = 100;
      fireEvent.pointerDown(viewport, { button: 1, clientX: 70, clientY: 70 });
      const cover = document.querySelector('[data-planning-gantt-pan-cover]')!;
      fireEvent.pointerMove(cover, { clientX: 140, clientY: 105 });
      expect(viewport.scrollLeft).toBe(100);
      expect(viewport.scrollTop).toBe(50);
      fireEvent.pointerUp(cover);
    });

    it('converts backward dragging to whole days before saving the due date', () => {
      const values = props();
      render(<PlanningBoardGanttView {...values} />);
      const bar = screen.getByTestId('planning-gantt-bar-a');
      // A visual movement of 0.7 * two days must move two days, not one.
      const end = 100 + (1120 - 320) / 14 * 2 * 0.7;
      fireEvent.pointerDown(bar, { button: 0, clientX: 100 });
      fireEvent.pointerMove(bar, { clientX: end });
      fireEvent.pointerUp(bar, { clientX: end });
      expect(values.onDueDrop).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'a' }), '2026-10-18');
    });

    it('hits the visual lane, inserts before the correct bar and positions the ghost at the pointer', () => {
      const items = [item({ requiredMinutes: 60 }), item({ itemId: 'b', fhincd: 'P2', originalResourceCd: '306', requiredMinutes: 60 }),
        item({ itemId: 'c', fhincd: 'P3', originalResourceCd: '306', requiredMinutes: 60 })];
      const values = forwardProps(items);
      const onResourceMove = vi.fn();
      render(<PlanningBoardGanttView {...values} resourceMove={{ ...values.resourceMove, onResourceMove, canMoveResource: () => true }} />);
      const bar = screen.getByTestId('planning-gantt-bar-a');
      const target = screen.getByTestId('planning-gantt-bar-c');
      const track = target.closest<HTMLElement>('[data-gantt-track]')!;
      vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 140 } as DOMRect);
      const hit = vi.mocked(document.elementsFromPoint).mockReturnValue([target]);
      const x = 140 + parseFloat(target.style.left) * 0.7;
      fireEvent.pointerDown(bar, { button: 0, clientX: 70, clientY: 70 });
      fireEvent.pointerMove(bar, { clientX: x, clientY: 210 });
      expect(hit).toHaveBeenLastCalledWith(x, 210);
      expect(screen.getByTestId('planning-gantt-insertion')).toHaveStyle({ transform: `translate3d(${target.style.left}, 0, 0)` });
      const ghost = screen.getByTestId('planning-gantt-drag-ghost');
      const [ghostX, ghostY] = /translate3d\(([-\d.]+)px, ([-\d.]+)px/.exec(ghost.style.transform)!.slice(1).map(Number);
      expect(ghostX).toBeCloseTo(x / 0.7 + 12);
      expect(ghostY).toBe(312);
      fireEvent.pointerUp(bar, { clientX: x, clientY: 210 });
      expect(onResourceMove).toHaveBeenCalledWith(items[0], '306', items[2], 'before', undefined, expect.anything());
    });

    it('positions the held machine ghost and insertion line in layout pixels while hit testing visual pixels', () => {
      vi.useFakeTimers();
      render(<PlanningBoardGanttView {...forwardProps(chainItems())} preferenceScope="zoom-test" />);
      const viewport = screen.getByLabelText('ガントの日付と工程');
      viewport.style.overflowY = 'auto';
      Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 1000 });
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({ left: 70, right: 770, top: 70, bottom: 560 } as DOMRect);
      const handle = screen.getByRole('button', { name: '資源CD 305の行を並べ替え' });
      const source = handle.closest('[data-gantt-lane]')!;
      const target = document.querySelector('[data-resource-code="306"]')!;
      vi.spyOn(source, 'getBoundingClientRect').mockReturnValue({ top: 140, bottom: 210 } as DOMRect);
      vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 210, bottom: 280 } as DOMRect);
      const hit = vi.mocked(document.elementsFromPoint).mockReturnValue([target]);
      fireEvent.pointerDown(handle, { button: 0, clientX: 140, clientY: 245 });
      act(() => { vi.advanceTimersByTime(450); });
      expect(hit).toHaveBeenLastCalledWith(140, 245);
      expect(document.querySelector('[data-planning-board-pane-ghost]')).toHaveStyle({ transform: 'translate3d(212px, 362px, 0)' });
      expect(document.querySelector('[data-planning-board-pane-line]')).toHaveStyle({ width: '1000px', transform: 'translate3d(100px, 398px, 0)' });
      fireEvent.pointerUp(handle, { clientX: 140, clientY: 245 });
      expect([...document.querySelectorAll<HTMLElement>('[data-gantt-lane]')].map((lane) => lane.dataset.resourceCode)).toEqual(['306', '305']);
    });

    it('anchors the queue popover in layout pixels', () => {
      render(<PlanningBoardGanttView {...forwardProps()} />);
      const bar = screen.getByTestId('planning-gantt-bar-a');
      vi.spyOn(bar, 'getBoundingClientRect').mockReturnValue({ left: 140, bottom: 210 } as DOMRect);
      hoverBarAndWaitForQueue(bar);
      expect(screen.getByRole('region', { name: /の次にやる順/ })).toHaveStyle({ left: '160px', top: '308px' });
    });
  });

});

it.each(['backward', 'forward', 'single'] as const)('renders setup and operation completion through the %s Gantt view', (mode) => {
  const entry = item({ kind: 'piece', parentItemId: 'parent', unitRequiredMinutes: 60,
    ops: [{ opNo: 20, minutes: 30 }, { opNo: 10, minutes: 10 }], completedOpNos: [10] });
  const layout = buildPlanningBoardGanttLayout({ items: [entry], allocation: 'alternate', view: 'resource',
    seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: mode === 'backward' ? 14 : 1,
    now: new Date('2026-10-14T08:00:00+09:00'), mode: mode === 'backward' ? 'backward' : 'forward',
    resourceMinutes: { ownSourceResourceCds: ['305'], values: [{ resourceCd: '305', fhincd: 'P1', perUnitMinutes: 60, setupMinutes: 15 }] } });
  const { container } = render(<PlanningBoardGanttView {...props([entry])} layout={layout} scale={mode === 'backward' ? 14 : 1}
    singleResourceCd={mode === 'single' ? '305' : null} />);
  expect(container.querySelector('[data-gantt-setup]')).toBeTruthy();
  expect(container.querySelector('[data-gantt-op="10"]')).toHaveClass('bg-slate-600');
  expect(container.querySelector('[data-gantt-op="20"]')).not.toHaveClass('bg-slate-600');
});

describe('forward fill height', () => {
  afterEach(() => { localStorage.removeItem(FILL_HEIGHT_STORAGE_KEY); vi.restoreAllMocks(); vi.unstubAllGlobals(); document.documentElement.style.zoom = ''; });
  it.each([1, 0.7])('fills equally, scales bars and labels, resizes and restores at zoom %s', zoom => {
    vi.stubGlobal('innerHeight', 2160);
    document.documentElement.style.zoom = String(zoom);
    const getStyle = window.getComputedStyle;
    vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = getStyle(element, pseudo);
      if (element === document.documentElement) Object.defineProperty(style, 'zoom', { value: String(zoom) });
      return style;
    });
    const values = props();
    values.layout = buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305', '581'], dailyHoursByResource: {}, today: '2026-10-14', scale: 14 });
    const preference = renderHook(() => usePersistedPlanningBoardFillHeight(true));
    const chart = render(<PlanningBoardGanttView {...values} fillHeightEligible />);
    const lane = screen.getByTestId('planning-forward-lane-305');
    expect(lane).toHaveStyle({ minHeight: '84px' });
    const count = chart.container.querySelectorAll('*').length;
    act(() => preference.result.current.changeFillHeight(true));
    const height = Math.floor((Math.floor(2160 / zoom - 10) - 24) / 2);
    expect(lane.style.minHeight).toBe(`${height}px`);
    expect(screen.getByTestId('planning-forward-lane-581').style.minHeight).toBe(`${height}px`);
    expect(Number(lane.dataset.ganttVerticalScale)).toBeCloseTo(height / 84);
    const bar = screen.getByTestId('planning-gantt-bar-a');
    expect(parseFloat(bar.style.height)).toBeCloseTo(70 * height / 84);
    expect(parseFloat(bar.style.top)).toBeCloseTo(11 * height / 84);
    expect(height / 84).toBeGreaterThan(GANTT_FILL_MAX_TEXT_SCALE);
    expect(parseFloat(bar.style.fontSize)).toBeCloseTo(11 * GANTT_FILL_MAX_TEXT_SCALE);
    expect(parseFloat(bar.style.lineHeight)).toBe(Math.round(11 * GANTT_FILL_MAX_TEXT_SCALE * 1.27));
    expect(parseFloat(lane.querySelector<HTMLElement>('[data-gantt-lane-label]')!.style.fontSize)).toBeCloseTo(12 * GANTT_FILL_MAX_TEXT_SCALE);
    expect(chart.container.querySelectorAll('*')).toHaveLength(count);
    act(() => { vi.stubGlobal('innerHeight', 1800); window.dispatchEvent(new Event('resize')); });
    expect(parseFloat(lane.style.minHeight)).toBe(Math.floor((Math.floor(1800 / zoom - 10) - 24) / 2));
    act(() => { vi.stubGlobal('innerHeight', 1599); window.dispatchEvent(new Event('resize')); });
    expect(lane).toHaveStyle({ minHeight: '84px' });
    expect(bar).toHaveStyle({ height: '70px', top: '11px' });
  });
  it('adds late process chips to an already visible bar', () => {
    enableResourceChips();
    const target = item();
    const values = props([target]);
    values.layout = buildPlanningBoardGanttLayout({ items: [target], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 14 });
    const chips = new Map([[planningBoardPartKey(target), [{ rowId: 'active', resourceCd: '305', isCompleted: false }]]]);
    const draw = (value: typeof chips) => <PlanningBoardProcessChipsContext.Provider value={value}>
      <PlanningBoardGanttView {...values} />
    </PlanningBoardProcessChipsContext.Provider>;
    const view = render(draw(new Map()));
    expect(screen.getByTestId('planning-gantt-bar-a')).toBeInTheDocument();
    expect(screen.queryByTestId('planning-gantt-chips-a')).toBeNull();
    view.rerender(draw(chips));
    expect(screen.getByTestId('planning-gantt-chips-a')).toHaveTextContent('305');
  });

  it('keeps scaled process chips below the bar inside the stretched row', () => {
    enableResourceChips();
    vi.stubGlobal('innerHeight', 2160);
    localStorage.setItem(FILL_HEIGHT_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, enabled: true }));
    const target = item();
    const values = props([target]);
    values.layout = buildPlanningBoardGanttLayout({ items: [target], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305', '581'], dailyHoursByResource: {}, today: '2026-10-14', scale: 14 });
    const chips = new Map([[planningBoardPartKey(target), [{ rowId: 'active', resourceCd: '305', isCompleted: false }]]]);
    render(<PlanningBoardProcessChipsContext.Provider value={chips}>
      <PlanningBoardGanttView {...values} fillHeightEligible />
    </PlanningBoardProcessChipsContext.Provider>);
    const lane = screen.getByTestId('planning-forward-lane-305');
    const height = Math.floor((2160 - 10 - 24) / 2);
    const k = height / 104;
    expect(lane).toHaveStyle({ minHeight: `${height}px` });
    expect(Number(lane.dataset.ganttVerticalScale)).toBeCloseTo(k);
    const strip = screen.getByTestId('planning-gantt-chips-a');
    expect(parseFloat(strip.style.top)).toBeCloseTo(84 * k);
    expect(strip.style.transform).toBe(`scale(${k})`);
    expect(parseFloat(screen.getByTestId('planning-gantt-bar-a').style.height)).toBeCloseTo(70 * k);
    expect(parseFloat(strip.style.top) + 20 * k).toBeCloseTo(height);
  });
  it('uses the existing pane measurement and never shrinks rows when height is insufficient', () => {
    vi.stubGlobal('innerHeight', 2160);
    localStorage.setItem(FILL_HEIGHT_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, enabled: true }));
    const values = props();
    values.layout = buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305', '581'], dailyHoursByResource: {}, today: '2026-10-14', scale: 14 });
    let available = 500;
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-gantt-viewport') ? available : 0;
    });
    render(<PlanningBoardGanttView {...values} fillHeightEligible fitPane />);
    const lane = screen.getByTestId('planning-forward-lane-305');
    expect(lane).toHaveStyle({ minHeight: '238px' });
    available = 100;
    act(() => window.dispatchEvent(new Event('resize')));
    expect(lane).toHaveStyle({ minHeight: '84px' });
    expect(lane.dataset.ganttVerticalScale).toBe('1');
  });
  it('does not stretch other categories even with the preference saved', () => {
    vi.stubGlobal('innerHeight', 2160);
    localStorage.setItem(FILL_HEIGHT_STORAGE_KEY, JSON.stringify({ schemaVersion: 1, enabled: true }));
    const values = props();
    values.layout = buildPlanningBoardGanttLayout({ items: [item()], mode: 'forward', allocation: 'alternate', view: 'resource',
      seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', scale: 14 });
    render(<PlanningBoardGanttView {...values} />);
    expect(screen.getByTestId('planning-forward-lane-305')).toHaveStyle({ minHeight: '84px' });
  });
});
