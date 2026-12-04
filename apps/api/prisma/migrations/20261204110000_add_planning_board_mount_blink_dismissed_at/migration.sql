BEGIN;

ALTER TABLE "ProductionScheduleGrindingPlanningBoardMount"
  ADD COLUMN "blinkDismissedAt" TIMESTAMP(3);

UPDATE "ProductionScheduleGrindingPlanningBoardMount"
SET "blinkDismissedAt" = now();

COMMIT;
