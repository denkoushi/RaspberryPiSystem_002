BEGIN;

CREATE TABLE "ProductionScheduleGrindingPlanningBoardCompletionBlink" (
  "sourceRowId" TEXT NOT NULL,
  "itemKey" VARCHAR(1000) NOT NULL,
  "pieceId" TEXT,
  "resourceCd" VARCHAR(20) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "dismissedAt" TIMESTAMP(3),
  CONSTRAINT "PSPlanningCompletionBlink_pkey" PRIMARY KEY ("sourceRowId", "itemKey"),
  CONSTRAINT "PSPlanningCompletionBlink_row_fk" FOREIGN KEY ("sourceRowId") REFERENCES "CsvDashboardRow" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "PSPlanningCompletionBlink_piece_fk" FOREIGN KEY ("pieceId") REFERENCES "ProductionScheduleSessakuPiece" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "PSPlanningCompletionBlink_piece_idx" ON "ProductionScheduleGrindingPlanningBoardCompletionBlink" ("pieceId");
CREATE INDEX "PSPlanningCompletionBlink_undismissed_idx"
  ON "ProductionScheduleGrindingPlanningBoardCompletionBlink" ("sourceRowId", "itemKey")
  INCLUDE ("createdAt") WHERE "dismissedAt" IS NULL;

-- The manual and external row completion triggers share this function.
CREATE OR REPLACE FUNCTION "clear_planning_board_mount_for_row_completion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH gone AS (
    DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" WHERE "sourceRowId" = NEW."csvDashboardRowId"
    RETURNING "sourceRowId", "itemKey", "pieceId", "resourceCd"
  )
  INSERT INTO "ProductionScheduleGrindingPlanningBoardCompletionBlink" ("sourceRowId", "itemKey", "pieceId", "resourceCd")
  SELECT "sourceRowId", "itemKey", "pieceId", "resourceCd" FROM gone
  ON CONFLICT ("sourceRowId", "itemKey") DO UPDATE SET
    "createdAt" = now(), "dismissedAt" = NULL, "resourceCd" = EXCLUDED."resourceCd", "pieceId" = EXCLUDED."pieceId";
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "clear_planning_board_mount_for_piece_completion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH gone AS (
    DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" WHERE "pieceId" = NEW."id"
    RETURNING "sourceRowId", "itemKey", "pieceId", "resourceCd"
  )
  INSERT INTO "ProductionScheduleGrindingPlanningBoardCompletionBlink" ("sourceRowId", "itemKey", "pieceId", "resourceCd")
  SELECT "sourceRowId", "itemKey", "pieceId", "resourceCd" FROM gone
  ON CONFLICT ("sourceRowId", "itemKey") DO UPDATE SET
    "createdAt" = now(), "dismissedAt" = NULL, "resourceCd" = EXCLUDED."resourceCd", "pieceId" = EXCLUDED."pieceId";
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION "clear_planning_board_mount_for_op_completion"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  WITH gone AS (
    DELETE FROM "ProductionScheduleGrindingPlanningBoardMount" AS mount
    WHERE mount."pieceId" = NEW."pieceId" AND NEW."opNo" = ANY(mount."opNos")
      AND mount."opNos" <@ ARRAY(SELECT op."opNo" FROM "ProductionScheduleSessakuPieceOpCompletion" AS op
        WHERE op."pieceId" = NEW."pieceId")
    RETURNING "sourceRowId", "itemKey", "pieceId", "resourceCd"
  )
  INSERT INTO "ProductionScheduleGrindingPlanningBoardCompletionBlink" ("sourceRowId", "itemKey", "pieceId", "resourceCd")
  SELECT "sourceRowId", "itemKey", "pieceId", "resourceCd" FROM gone
  ON CONFLICT ("sourceRowId", "itemKey") DO UPDATE SET
    "createdAt" = now(), "dismissedAt" = NULL, "resourceCd" = EXCLUDED."resourceCd", "pieceId" = EXCLUDED."pieceId";
  RETURN NEW;
END;
$$;

COMMIT;
