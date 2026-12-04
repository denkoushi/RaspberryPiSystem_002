ALTER TABLE "ProductionScheduleGrindingPlanningBoardMount" ADD COLUMN "palletNo" INTEGER;
ALTER TABLE "ProductionScheduleGrindingPlanningBoardMount"
  ADD CONSTRAINT "PSPlanningMount_palletNo_check" CHECK ("palletNo" IS NULL OR ("palletNo" >= 1 AND "palletNo" <= 99));
