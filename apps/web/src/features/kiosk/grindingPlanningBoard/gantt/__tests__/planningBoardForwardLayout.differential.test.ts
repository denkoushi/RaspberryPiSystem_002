import * as fc from 'fast-check';
import { expect, it } from 'vitest';

import { buildForwardPlanningBoardGanttLayout } from '../planningBoardGanttLayout';
import { buildPlanningBoardSeibanShelf } from '../planningBoardSeibanShelfData';

import { legacyBuildForwardPlanningBoardGanttLayout } from './legacy/planningBoardForwardLayout.legacy';
import { legacyBuildPlanningBoardSeibanShelf } from './legacy/planningBoardSeibanShelf.legacy';

import type { GanttLayoutOptions } from '../planningBoardGanttLayout';
import type { GrindingPlanningBoardItem, GrindingPlanningBoardTestBar } from '@raspi-system/shared-types';

const NOW = Date.parse('2026-12-26T09:03:11+09:00');
const random = (seed: number) => { let state = seed >>> 0; return (n: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % n; }; };

function board(seed: number) {
  const r = random(seed);
  const pick = <T,>(values: readonly T[]): T => values[r(values.length)]!;
  const resources = ['021', '022', '023', '024'].slice(0, 1 + r(4));
  const seibans = ['A', 'B', 'C', 'D'];
  const count = 1 + r(40);
  const items = Array.from({ length: count }, (_, i): GrindingPlanningBoardItem => {
    const seiban = pick(seibans); const part = `P${r(3)}`; const piece = r(3) > 0; const split = piece && r(4) === 0;
    return { kind: piece ? 'piece' : 'row', itemId: `${split && r(2) ? 'pieceops:' : ''}i${i}`, version: 1, itemRevision: '1', sourceRowId: `s${i}`, productNo: part, fhincd: part, fseiban: seiban, fhinmei: part,
      processOrder: String(100 * (1 + r(3))), machineName: pick([null, 'ＭＣ－１０', 'VM5']),
      ...(piece ? { pieceId: `u${seiban}${part}${r(6)}`, piecePosition: 1 + r(5), parentItemId: `row:${seiban}${part}${r(3)}`, unitRequiredMinutes: r(9) ? 5 + r(300) : undefined } : {}),
      ...(split ? { opRange: { fromOpNo: 1 + r(3), toOpNo: 3 + r(3) }, ops: [{ opNo: 1, minutes: 10 }, { opNo: 2, minutes: r(20) }], completedOpNos: [1] } : {}),
      originalResourceCd: pick([...resources, ...resources, null]), effectiveResourceCd: pick([...resources, null]),
      originalDueDate: pick([null, '2026-12-20', '2026-12-28', '2027-01-05']), effectiveDueDate: pick([null, '2026-12-27', '2027-01-02']),
      alternateRank: r(3) ? 1 + r(count) : null, originalRank: r(2) ? r(count) : null, plannedQuantity: 1 + r(4), parentPlannedQuantity: r(2) ? 5 : null,
      requiredMinutes: r(8) ? r(500) : null, requiredMinutesKnown: r(6) > 0, isCompleted: r(9) === 0, completedAt: null, arrived: pick([true, true, false, undefined]),
      waitingForPair: r(9) === 0, orderPinned: r(6) === 0, entered: r(9) === 0, specialDue: null, lslhSurface: false,
      ...(r(12) === 0 ? { mountedResourceCd: pick(resources), countingStartedAt: new Date(NOW - r(9e6)).toISOString() } : {}), progress: { completed: 0, total: 1, quantityKnown: true } } as unknown as GrindingPlanningBoardItem;
  });
  const testBar = (n: number): GrindingPlanningBoardTestBar => ({ kind: 'test', itemId: `T${n}`, itemRevision: '1', version: 1, resourceCd: pick(resources), sequence: n, partName: null,
    name: 'test', minutes: 30, alternateRank: r(count), isCompleted: false, completedAt: null, deletedAt: null });
  const options: GanttLayoutOptions = { items, resources: resources.slice(r(2)), seibanOrder: seibans.slice(r(3)), mode: 'forward', view: r(5) ? 'resource' : 'seiban',
    allocation: r(5) ? 'alternate' : 'original', today: '2026-12-26', scale: pick([1, 2, 14]), now: new Date(NOW + r(30) * 3.6e6), category: pick([undefined, 'cutting', 'grinding']),
    arrivalFilterEnabled: r(2) === 0, dailyHoursByResource: { [pick(resources)]: pick([8, 10, 24]) }, runsThroughBreaks: new Set(r(2) ? [pick(resources)] : []),
    testBars: r(3) ? [] : [testBar(1), testBar(2)], alternatePartKeys: r(2) ? [] : seibans.flatMap((s) => ['P0', 'P1'].map((p) => JSON.stringify([s, p, p, pick(resources)]))), alternateRows: {},
    laneOrder: r(4) ? undefined : { [resources[0]!]: items.map((item) => item.itemId).sort(() => r(3) - 1) },
    resourceMinutes: r(2) ? undefined : { ownSourceResourceCds: [resources[0]!], values: ['P0', 'P1'].map((p) => ({ resourceCd: resources[0]!, fhincd: p, setupMinutes: r(60), perUnitMinutes: 0 })) } };
  return { options, entered: r(4) === 0, visible: r(7) };
}

it('lays out and shelves random boards exactly as the implementation before the readiness gates', () => {
  fc.assert(fc.property(fc.integer(), (seed) => {
    const { options, entered, visible } = board(seed);
    const layout = buildForwardPlanningBoardGanttLayout(options);
    expect(layout).toStrictEqual(legacyBuildForwardPlanningBoardGanttLayout(options));
    const bars = [...layout.groups.flatMap((group) => group.rows.flatMap((row) => row.bars)), ...(layout.forwardQueue ?? [])];
    const colors = new Map(options.seibanOrder.map((seiban, index) => [seiban, index % (visible + 1) ? 'bg-sky-400' : 'bg-amber-400']));
    const shelf = (build: typeof buildPlanningBoardSeibanShelf) => build(options.items, bars, options.resources.slice(0, 2), colors, options.category, entered,
      options.items.filter((item) => item.isCompleted), new Set(options.items.slice(0, 2).map((item) => item.itemId)), options.items.slice(0, 1).map((item) => item.itemId));
    expect(shelf(buildPlanningBoardSeibanShelf)).toStrictEqual(shelf(legacyBuildPlanningBoardSeibanShelf));
  }), { numRuns: 1500 });
});
