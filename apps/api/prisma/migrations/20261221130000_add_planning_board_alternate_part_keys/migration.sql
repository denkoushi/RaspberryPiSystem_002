-- Alternate-mode part checks for the cutting planning board.
-- Each entry is a JSON-encoded [fseiban, fhincd, productNo, resourceCd] tuple; NULL means no checks.
ALTER TABLE "ProductionScheduleGrindingPlanningBoardState"
  ADD COLUMN "alternatePartKeys" JSONB;
