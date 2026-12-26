import { createOutboxPresence } from '../../outboxPresence';

export const {
  has: hasStoredPlanningBoardOutboxRecords, set: setStoredPlanningBoardOutboxRecords, subscribe: subscribePlanningBoardOutboxPresence
} = createOutboxPresence('kiosk.planning-board.outbox.has-records');
