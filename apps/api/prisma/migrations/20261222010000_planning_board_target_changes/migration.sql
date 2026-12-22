CREATE TABLE "PlanningBoardTargetChange" (
  "siteKey" TEXT NOT NULL,
  "targetKey" TEXT NOT NULL,
  "operatedAt" TIMESTAMP(3) NOT NULL,
  "clientDeviceId" TEXT,
  "operationType" TEXT NOT NULL,
  PRIMARY KEY ("siteKey", "targetKey")
);
CREATE INDEX "PlanningBoardTargetChange_operatedAt_idx" ON "PlanningBoardTargetChange" ("operatedAt");
