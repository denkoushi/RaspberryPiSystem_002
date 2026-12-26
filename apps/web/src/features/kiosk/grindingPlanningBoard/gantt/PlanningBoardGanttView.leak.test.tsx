import v8 from 'node:v8';
import vm from 'node:vm';

import { render } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPlanningBoardGanttLayout, type GanttLayout } from './planningBoardGanttLayout';
import { PlanningBoardGanttView } from './PlanningBoardGanttView';

import type { GrindingPlanningBoardItem, GrindingPlanningBoardResourceDailyHours } from '@raspi-system/shared-types';

vi.mock('../../../../api/hooks/machine-signal', () => ({ useMachineSignalResourceUptime: () => ({ data: undefined }) }));

const item = (itemId: string, requiredMinutes: number): GrindingPlanningBoardItem => ({
  itemId, kind: 'row', itemRevision: 'r1', version: 1, sourceRowId: itemId,
  fseiban: '26-1001', fhincd: `P${itemId}`, fhinmei: '部品', machineName: '機種', productNo: '1', processOrder: '10',
  originalResourceCd: '305', effectiveResourceCd: null, originalDueDate: '2026-10-16', effectiveDueDate: null,
  originalRank: null, alternateRank: null, plannedQuantity: 1, requiredMinutes, lslhSurface: false, requiredMinutesKnown: true,
  isCompleted: false, progress: { completed: 0, total: 1, quantityKnown: true }
});
// Each refresh changes a duration so the new layout is not shared with the old one.
const newLayout = (generation: number): GanttLayout => buildPlanningBoardGanttLayout({
  items: ['a', 'b', 'c'].map((id) => item(id, 480 + generation)), mode: 'forward', allocation: 'alternate', view: 'resource',
  seibanOrder: [], resources: ['305'], dailyHoursByResource: {}, today: '2026-10-14', now: new Date('2026-10-14T01:00:00Z'), scale: 2
});
// Like the page, keep one capacity object per setting so a layout refresh alone leaves it untouched.
const capacityFor = (hours: GrindingPlanningBoardResourceDailyHours) => ({ dailyHoursByResource: { '305': hours }, capacityPending: false, capacityError: false, onCapacityChange: vi.fn(), onBreaksChange: vi.fn() });
const CAPACITY = { 12: capacityFor(12), 16: capacityFor(16) } as const;
const EMPTY_SELECTION = new Set<string>();
const NO_NAMES = {};
const Harness = (props: { layout: GanttLayout; hours: 12 | 16 }) => {
  const [focusedSeiban, setFocusedSeiban] = useState<string | null>(null);
  return <PlanningBoardGanttView layout={props.layout} scale={2} capacity={CAPACITY[props.hours]} resourceNameMap={NO_NAMES}
    onToggleItem={vi.fn()} onDueDrop={vi.fn()} disabled={false} dragDisabled={false} selectedItemIds={EMPTY_SELECTION} resourceView
    focusedSeiban={focusedSeiban} onFocusedSeibanChange={setFocusedSeiban} />;
};

describe('PlanningBoardGanttView memory', () => {
  beforeEach(() => { vi.stubGlobal('PointerEvent', MouseEvent); });
  afterEach(() => { vi.unstubAllGlobals(); });

  // A kiosk reloads the board every few minutes. Callbacks the view keeps must not chain each old board to the next.
  it('does not keep old layouts alive when layout and working hours refresh in turn', async () => {
    v8.setFlagsFromString('--expose_gc');
    const collect = vm.runInNewContext('gc') as () => void;
    const refs: Array<WeakRef<GanttLayout>> = [];
    const next = () => { const layout = newLayout(refs.length); refs.push(new WeakRef(layout)); return layout; };
    let layout = next();
    let hours: 12 | 16 = 16;
    const view = render(<Harness layout={layout} hours={hours} />);
    for (let round = 0; round < 16; round += 1) {
      if (round % 2 === 0) layout = next();
      else hours = hours === 16 ? 12 : 16;
      view.rerender(<Harness layout={layout} hours={hours} />);
    }
    layout = undefined as unknown as GanttLayout;
    for (let pass = 0; pass < 5; pass += 1) { await new Promise((resolve) => setTimeout(resolve, 0)); collect(); }
    expect(refs).toHaveLength(9);
    // The mounted view holds the newest layouts; an unbounded count means a chain through old callbacks.
    expect(refs.filter((ref) => ref.deref() !== undefined).length).toBeLessThanOrEqual(3);
    view.unmount();
  });
});
