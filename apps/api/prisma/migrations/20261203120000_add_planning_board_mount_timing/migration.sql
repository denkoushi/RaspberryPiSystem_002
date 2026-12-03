ALTER TABLE "ProductionScheduleGrindingPlanningBoardMount"
  ADD COLUMN "siteKey" VARCHAR(100),
  ADD COLUMN "mountedAt" TIMESTAMP(3),
  ADD COLUMN "countingStartedAt" TIMESTAMP(3);
