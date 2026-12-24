CREATE TABLE "PartMeasurementDrawingPlacementFeedback" (
  "id" TEXT PRIMARY KEY,
  "eventKey" TEXT NOT NULL UNIQUE,
  "runId" TEXT NOT NULL REFERENCES "PartMeasurementDrawingPlacementRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "processGroup" "PartMeasurementProcessGroup" NOT NULL,
  "action" TEXT NOT NULL CHECK ("action" IN ('OPENED','SHOWN','REJECTED','DISCARDED_BEFORE_SAVE','SAVED','REMOVED','VERSION_SAVED')),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "saveId" TEXT,
  "proposalId" TEXT REFERENCES "PartMeasurementDrawingPlacementProposal"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "templateId" TEXT REFERENCES "PartMeasurementTemplate"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "itemId" TEXT REFERENCES "PartMeasurementTemplateItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "pointKey" TEXT,
  "xRatio" DECIMAL(10,8),
  "yRatio" DECIMAL(10,8),
  CHECK ("action" <> 'SAVED' OR ("itemId" IS NOT NULL AND "templateId" IS NOT NULL AND "pointKey" IS NOT NULL)),
  CHECK ("action" NOT IN ('SAVED','REMOVED','VERSION_SAVED') OR ("saveId" IS NOT NULL AND "templateId" IS NOT NULL))
);
CREATE INDEX "PMPlacementFeedback_history" ON "PartMeasurementDrawingPlacementFeedback" ("runId","processGroup","proposalId","createdAt");
CREATE INDEX "PartMeasurementDrawingPlacementFeedback_saveId_idx" ON "PartMeasurementDrawingPlacementFeedback" ("saveId");
CREATE INDEX "PartMeasurementDrawingPlacementFeedback_pointKey_idx" ON "PartMeasurementDrawingPlacementFeedback" ("pointKey");
CREATE INDEX "PartMeasurementDrawingPlacementFeedback_templateId_idx" ON "PartMeasurementDrawingPlacementFeedback" ("templateId");
CREATE UNIQUE INDEX "PMPlacementFeedback_item" ON "PartMeasurementDrawingPlacementFeedback" ("itemId") WHERE "action" = 'SAVED';
CREATE UNIQUE INDEX "PMPlacementFeedback_proposal" ON "PartMeasurementDrawingPlacementFeedback" ("templateId","proposalId") WHERE "action" = 'SAVED';
CREATE UNIQUE INDEX "PMPlacementFeedback_point" ON "PartMeasurementDrawingPlacementFeedback" ("templateId","pointKey") WHERE "action" = 'SAVED';
