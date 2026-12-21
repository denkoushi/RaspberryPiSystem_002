CREATE TABLE "ProductionScheduleGrindingPlanningBoardProcessState" (
    "csvDashboardId" TEXT NOT NULL,
    "siteKey" VARCHAR(100) NOT NULL,
    "process" TEXT NOT NULL,
    "seibanOrder" JSONB NOT NULL,
    "uncheckedFseibans" JSONB,
    "alternatePartKeys" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PSGrindingPlanningProcessState_pkey" PRIMARY KEY ("csvDashboardId", "siteKey", "process"),
    CONSTRAINT "PSGrindingPlanningProcessState_board_fk" FOREIGN KEY ("csvDashboardId", "siteKey")
        REFERENCES "ProductionScheduleGrindingPlanningBoardState" ("csvDashboardId", "siteKey")
        ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "ProductionScheduleGrindingPlanningBoardProcessState"
    ("csvDashboardId", "siteKey", "process", "seibanOrder", "uncheckedFseibans", "alternatePartKeys", "updatedAt")
SELECT "csvDashboardId", "siteKey", p.process, "seibanOrder", "uncheckedFseibans", "alternatePartKeys", CURRENT_TIMESTAMP
FROM "ProductionScheduleGrindingPlanningBoardState"
CROSS JOIN (VALUES ('grinding'), ('cutting')) AS p(process);

CREATE OR REPLACE TRIGGER planning_lane_version_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardProcessState"
    REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('State');
CREATE OR REPLACE TRIGGER planning_lane_version_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardProcessState"
    REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('State');
CREATE OR REPLACE TRIGGER planning_lane_version_delete AFTER DELETE ON "ProductionScheduleGrindingPlanningBoardProcessState"
    REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions('State');
CREATE OR REPLACE TRIGGER planning_lane_version_truncate AFTER TRUNCATE ON "ProductionScheduleGrindingPlanningBoardProcessState"
    FOR EACH STATEMENT
    EXECUTE FUNCTION bump_planning_board_lane_versions();
