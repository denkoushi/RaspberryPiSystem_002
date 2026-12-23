-- 製番ごとの部品の行の順(別の製番の部品を含む)。
ALTER TABLE "ProductionScheduleGrindingPlanningBoardProcessState" ADD COLUMN "alternateRows" JSONB;
