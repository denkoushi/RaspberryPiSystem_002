ALTER TABLE "ProductionScheduleGrindingPlanningBoardTestBar"
  ADD COLUMN "mountedAt" TIMESTAMP(3),
  ADD COLUMN "countingStartedAt" TIMESTAMP(3),
  ADD COLUMN "palletNo" INTEGER;
ALTER TABLE "ProductionScheduleGrindingPlanningBoardTestBar"
  ADD CONSTRAINT "PSGrindingPlanningTestBar_palletNo_check" CHECK ("palletNo" IS NULL OR ("palletNo" >= 1 AND "palletNo" <= 99));
