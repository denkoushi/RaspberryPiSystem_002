CREATE TABLE "ProductionScheduleGrindingPlanningBoardOperationLedger" (
    "id" TEXT PRIMARY KEY,
    "siteKey" TEXT NOT NULL,
    "clientDeviceId" TEXT NOT NULL,
    "operationId" VARCHAR(128) NOT NULL,
    "operationType" TEXT NOT NULL,
    "routePath" TEXT NOT NULL,
    "requestHash" CHAR(64) NOT NULL,
    "targetKeys" TEXT[] NOT NULL,
    "responseStatus" INTEGER NOT NULL,
    "responseBody" JSONB NOT NULL,
    "resultRevisions" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX "planning_board_operation_identity"
    ON "ProductionScheduleGrindingPlanningBoardOperationLedger" ("siteKey", "clientDeviceId", "operationId");
CREATE INDEX "planning_board_operation_history"
    ON "ProductionScheduleGrindingPlanningBoardOperationLedger" ("siteKey", "createdAt");
CREATE INDEX "planning_board_operation_targets" ON "ProductionScheduleGrindingPlanningBoardOperationLedger" USING GIN ("targetKeys");
