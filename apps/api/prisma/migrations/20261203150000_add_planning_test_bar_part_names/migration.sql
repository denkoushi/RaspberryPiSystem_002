CREATE TABLE "ProductionScheduleGrindingPlanningBoardTestBarPartName" (
  "csvDashboardId" TEXT NOT NULL,
  "siteKey" VARCHAR(100) NOT NULL,
  "partName" VARCHAR(200) NOT NULL,
  "usedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PSGrindingPlanningTestBarPartName_pkey" PRIMARY KEY ("csvDashboardId", "siteKey", "partName")
);
CREATE INDEX "PSGrindingPlanningTestBarPartName_used_idx" ON "ProductionScheduleGrindingPlanningBoardTestBarPartName"("csvDashboardId", "siteKey", "usedAt");
ALTER TABLE "ProductionScheduleGrindingPlanningBoardTestBarPartName" ADD CONSTRAINT "PSGrindingPlanningTestBarPartName_dashboard_fkey" FOREIGN KEY ("csvDashboardId") REFERENCES "CsvDashboard"("id") ON DELETE CASCADE ON UPDATE CASCADE;

INSERT INTO "ProductionScheduleGrindingPlanningBoardTestBarPartName" ("csvDashboardId", "siteKey", "partName", "usedAt")
SELECT "csvDashboardId", "siteKey", "partName", MAX("updatedAt")
FROM "ProductionScheduleGrindingPlanningBoardTestBar"
WHERE "partName" IS NOT NULL AND "partName" <> ''
GROUP BY "csvDashboardId", "siteKey", "partName";
