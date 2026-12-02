CREATE TABLE "ProductionScheduleGrindingPlanningBoardMount" (
  "itemKey" VARCHAR(1000) NOT NULL,
  "sourceRowId" TEXT NOT NULL,
  "pieceId" TEXT,
  "resourceCd" VARCHAR(20) NOT NULL,
  "opNos" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[],
  CONSTRAINT "PSPlanningMount_pkey" PRIMARY KEY ("sourceRowId", "itemKey"),
  CONSTRAINT "PSPlanningMount_row_fk" FOREIGN KEY ("sourceRowId") REFERENCES "CsvDashboardRow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PSPlanningMount_piece_fk" FOREIGN KEY ("pieceId") REFERENCES "ProductionScheduleSessakuPiece" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PSPlanningMount_piece_idx" ON "ProductionScheduleGrindingPlanningBoardMount" ("pieceId");

-- Both kiosk completion and CSV completion writes clear the mount in the same transaction.
CREATE FUNCTION "clear_planning_board_mount_for_row_completion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Board writes lock the source row before reading completion.
  PERFORM 1 FROM "CsvDashboardRow" WHERE "id" = NEW."csvDashboardRowId" FOR NO KEY UPDATE;
  DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" WHERE "sourceRowId" = NEW."csvDashboardRowId";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PSPlanningMount_progress_completed"
AFTER INSERT OR UPDATE OF "isCompleted" ON "ProductionScheduleProgress"
FOR EACH ROW WHEN (NEW."isCompleted") EXECUTE FUNCTION "clear_planning_board_mount_for_row_completion"();

CREATE TRIGGER "PSPlanningMount_external_completed"
AFTER INSERT OR UPDATE OF "isExternallyCompleted" ON "ProductionScheduleExternalCompletion"
FOR EACH ROW WHEN (NEW."isExternallyCompleted") EXECUTE FUNCTION "clear_planning_board_mount_for_row_completion"();

CREATE FUNCTION "clear_planning_board_mount_for_piece_completion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" WHERE "pieceId" = NEW."id";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PSPlanningMount_piece_completed"
AFTER UPDATE OF "isCompleted" ON "ProductionScheduleSessakuPiece"
FOR EACH ROW WHEN (NEW."isCompleted") EXECUTE FUNCTION "clear_planning_board_mount_for_piece_completion"();

CREATE FUNCTION "clear_planning_board_mount_for_op_completion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" AS mount
  WHERE mount."pieceId" = NEW."pieceId" AND NEW."opNo" = ANY(mount."opNos")
    AND mount."opNos" <@ ARRAY(SELECT op."opNo" FROM "ProductionScheduleSessakuPieceOpCompletion" AS op
      WHERE op."pieceId" = NEW."pieceId");
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PSPlanningMount_ops_completed"
AFTER INSERT ON "ProductionScheduleSessakuPieceOpCompletion"
FOR EACH ROW EXECUTE FUNCTION "clear_planning_board_mount_for_op_completion"();

CREATE FUNCTION "clear_planning_board_mount_for_source_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" WHERE "sourceRowId" = NEW."id";
  RETURN NEW;
END;
$$;

CREATE TRIGGER "PSPlanningMount_source_changed"
AFTER UPDATE OF "rowData", "supersededAt" ON "CsvDashboardRow"
FOR EACH ROW WHEN ((OLD."supersededAt" IS NULL AND NEW."supersededAt" IS NOT NULL)
  OR (OLD."rowData"->>'FSIGENCD') IS DISTINCT FROM (NEW."rowData"->>'FSIGENCD'))
EXECUTE FUNCTION "clear_planning_board_mount_for_source_change"();
