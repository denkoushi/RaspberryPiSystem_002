import * as fc from 'fast-check';
import { expect, it } from 'vitest';
import {
  ganttRequiredMinutes, planningBoardUnitSetupMinutes, requiredMinutesUnknown, unitSetupMinutesByResource,
  type GrindingPlanningBoardBar
} from '@raspi-system/shared-types';
import * as legacy from './legacy/planning-board-gantt-minutes.js';

it('keeps Gantt minute calculations when shared with the API', () => {
  const minutes = fc.option(fc.nat(240), { nil: null });
  const bars = fc.record({
    kind: fc.constantFrom('row', 'piece', 'test'), fhincd: fc.constant('P'), pieceId: fc.constant('piece'),
    requiredMinutes: minutes, requiredMinutesKnown: fc.boolean(), unitRequiredMinutes: minutes,
    minutes: fc.nat(240), setupMinutes: minutes, opRange: fc.option(fc.constant({ fromOpNo: 1, toOpNo: 2 }))
  }).map((item) => item as GrindingPlanningBoardBar);
  fc.assert(fc.property(bars, fc.boolean(), fc.boolean(), fc.boolean(), fc.nat(240),
    (item, samePart, samePiece, own, setupMinutes) => {
      const settings = { ownSourceResourceCds: own ? ['1'] : [],
        values: [{ resourceCd: '1', fhincd: 'P', perUnitMinutes: 10, setupMinutes }] };
      const current = unitSetupMinutesByResource(settings);
      const previous = legacy.unitSetupMinutesByResource(settings);
      expect(current).toEqual(previous);
      const previousPart = samePart ? 'P' : undefined;
      const previousId = samePiece ? 'piece' : undefined;
      expect(planningBoardUnitSetupMinutes(item, previousPart, previousId, current.get('1')))
        .toBe(legacy.planningBoardUnitSetupMinutes(item, previousPart, previousId, previous.get('1')));
      expect(ganttRequiredMinutes(item)).toBe(legacy.ganttRequiredMinutes(item));
      expect(requiredMinutesUnknown(item)).toBe(legacy.requiredMinutesUnknown(item));
    }));
});
