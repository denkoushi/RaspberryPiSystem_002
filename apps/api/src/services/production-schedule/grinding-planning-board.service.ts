export { buildGrindingPlanningBoardItemId, buildGrindingPlanningBoardLogicalKey, dateValue, resolvePlanningBoardDueRequest } from './grinding-planning-board/shared.js';
import { scheduleGrindingPlanningBoardRewarm as scheduleRewarm } from './grinding-planning-board/rewarm.js';
import { notifyGrindingPlanningBoardWarmed } from './grinding-planning-board/warm-listener.js';

export { getGrindingPlanningBoard, getGrindingPlanningBoardLoad } from './grinding-planning-board/read.js';

/** ボードの作り直しが(続けて頼まれた分も含めて)終わったら、前もって作る答えにも知らせる。 */
// 続けて頼まれた作り直しは同じ完了を返すので、知らせるのも完了ごとに1回にする。
const notified = new WeakSet<Promise<void>>();
export function scheduleGrindingPlanningBoardRewarm(params: Parameters<typeof scheduleRewarm>[0]): Promise<void> {
  const done = scheduleRewarm(params);
  if (!notified.has(done)) {
    notified.add(done);
    void done.then(() => notifyGrindingPlanningBoardWarmed(params.siteKey)).catch(() => undefined);
  }
  return done;
}
export { updateGrindingPlanningBoardFirstProcessArrival, updateGrindingPlanningBoardArrival } from './grinding-planning-board/write-arrival.js';
export { updateGrindingPlanningBoardOverrides, updateGrindingPlanningBoardPins, updateGrindingPlanningBoardRank, updateGrindingPlanningBoardResourceOrder, updateGrindingPlanningBoardResourceOrderBulk, updateGrindingPlanningBoardSeibanOrder, updateGrindingPlanningBoardSeibanChecks } from './grinding-planning-board/write.js';
