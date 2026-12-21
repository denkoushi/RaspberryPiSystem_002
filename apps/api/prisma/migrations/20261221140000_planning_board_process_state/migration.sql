CREATE TABLE "ProductionScheduleGrindingPlanningBoardProcessState" (
    "csvDashboardId" TEXT NOT NULL,
    "siteKey" VARCHAR(100) NOT NULL,
    "process" TEXT NOT NULL CHECK ("process" IN ('grinding', 'cutting')),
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

-- Keep writes from the old API during blue/green preparation, including during backfill.
CREATE FUNCTION mirror_planning_board_process_states() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        INSERT INTO "ProductionScheduleGrindingPlanningBoardProcessState"
            ("csvDashboardId", "siteKey", "process", "seibanOrder", "uncheckedFseibans", "alternatePartKeys", "updatedAt")
        SELECT NEW."csvDashboardId", NEW."siteKey", p.process, NEW."seibanOrder", NEW."uncheckedFseibans", NEW."alternatePartKeys", CURRENT_TIMESTAMP
        FROM (VALUES ('grinding'), ('cutting')) AS p(process)
        ON CONFLICT DO NOTHING;
    ELSE
        INSERT INTO "ProductionScheduleGrindingPlanningBoardProcessState"
            ("csvDashboardId", "siteKey", "process", "seibanOrder", "uncheckedFseibans", "alternatePartKeys", "updatedAt")
        SELECT NEW."csvDashboardId", NEW."siteKey", p.process, NEW."seibanOrder", NEW."uncheckedFseibans", NEW."alternatePartKeys", CURRENT_TIMESTAMP
        FROM (VALUES ('grinding'), ('cutting')) AS p(process)
        ON CONFLICT ("csvDashboardId", "siteKey", "process") DO UPDATE SET
            "seibanOrder" = EXCLUDED."seibanOrder",
            "uncheckedFseibans" = EXCLUDED."uncheckedFseibans",
            "alternatePartKeys" = EXCLUDED."alternatePartKeys",
            "updatedAt" = EXCLUDED."updatedAt";
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER mirror_planning_board_insert AFTER INSERT ON "ProductionScheduleGrindingPlanningBoardState"
    FOR EACH ROW EXECUTE FUNCTION mirror_planning_board_process_states();
CREATE TRIGGER mirror_planning_board_update AFTER UPDATE ON "ProductionScheduleGrindingPlanningBoardState"
    FOR EACH ROW WHEN (OLD."seibanOrder" IS DISTINCT FROM NEW."seibanOrder"
        OR OLD."uncheckedFseibans" IS DISTINCT FROM NEW."uncheckedFseibans"
        OR OLD."alternatePartKeys" IS DISTINCT FROM NEW."alternatePartKeys")
    EXECUTE FUNCTION mirror_planning_board_process_states();

INSERT INTO "ProductionScheduleGrindingPlanningBoardProcessState"
    ("csvDashboardId", "siteKey", "process", "seibanOrder", "uncheckedFseibans", "alternatePartKeys", "updatedAt")
SELECT "csvDashboardId", "siteKey", p.process, "seibanOrder", "uncheckedFseibans", "alternatePartKeys", CURRENT_TIMESTAMP
FROM "ProductionScheduleGrindingPlanningBoardState"
CROSS JOIN (VALUES ('grinding'), ('cutting')) AS p(process)
ON CONFLICT DO NOTHING;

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
