import { describe, expect, it } from 'vitest';

import { productionFixture } from './__perf__/fixture';
import { laneAlternation } from './gantt/planningBoardAlternateOrder';
import { planningBoardUndoOrder } from './planningBoardUndoOrder';
import { planningBoardLaneBars } from './sortGrindingPlanningBoardItems';

import type { GrindingPlanningBoardItem } from '@raspi-system/shared-types';

const lane = ['P1', 'P2', 'late1', 'a', 'late2', 'b'];

function undoOnAlternatingLane(change: (item: GrindingPlanningBoardItem) => GrindingPlanningBoardItem = item => item) {
  const base = productionFixture(1, 1).items[0]!;
  const items = lane.map((itemId, index) => change({ ...base, itemId, kind: 'piece', pieceId: itemId, parentItemId: `parent-${itemId[0]}`,
    fseiban: 'S1', fhincd: itemId.startsWith('P') ? 'P' : itemId, productNo: '1', originalResourceCd: '021', effectiveResourceCd: '021',
    piecePosition: itemId === 'P2' ? 2 : 1, isCompleted: false, orderPinned: false, specialDue: null, mountedResourceCd: null, arrived: !itemId.startsWith('late'),
    // The bar on its way back has lost its rank.
    alternateRank: itemId === 'P2' ? null : index + 1 } as GrindingPlanningBoardItem));
  return planningBoardUndoOrder({
    resourceCd: '021', ids: lane, items, arrivalFilterEnabled: true, positionLater: true,
    previous: { id: 1, scope: '', orders: [], restoreResources: [{ itemId: 'P2', resourceCd: '021' }] },
    alternate: laneAlternation({ seibanOrder: ['S1'], allocation: 'alternate', category: 'cutting', arrivalFilterEnabled: true,
      alternatePartKeys: [JSON.stringify(['S1', 'P', '1', '021'])] }),
    laneBars: source => planningBoardLaneBars('021', source, [], ['S1'])
  });
}

describe('undo of a machine move on an alternating lane', () => {
  it('returns the bar without shifting the arrived bars past the hidden ones, and needs no order save', () => {
    expect(undoOnAlternatingLane()).toEqual({ itemIds: lane, runs: [{ resourceCd: '021', itemIds: ['P2'], before: 'late1', after: 'P1' }] });
  });

  it('keeps a hidden bar where it was moved after the undone operation', () => {
    const { itemIds, runs } = undoOnAlternatingLane(item => item.itemId === 'late2' ? { ...item, alternateRank: 9 } : item);
    expect(itemIds).toEqual(['P1', 'P2', 'late1', 'a', 'b', 'late2']);
    expect(runs).toHaveLength(1);
  });
});
