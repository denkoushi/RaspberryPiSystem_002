ALTER TABLE "PartMeasurementDrawingPlacementRun" ADD COLUMN "outlineEvidence" JSONB;

CREATE TABLE "PartMeasurementDrawingBaselineFailure" (
  "visualTemplateId" TEXT NOT NULL,
  "drawingImageFingerprint" TEXT NOT NULL,
  "analysisVersion" TEXT NOT NULL,
  "placementVersion" TEXT NOT NULL,
  "attemptCount" INTEGER NOT NULL DEFAULT 1,
  "lastFailedAt" TIMESTAMP(3) NOT NULL,
  "reasonCode" TEXT NOT NULL,
  "checks" JSONB,
  "nextAttemptAt" TIMESTAMP(3),
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("visualTemplateId", "drawingImageFingerprint", "analysisVersion", "placementVersion"),
  FOREIGN KEY ("visualTemplateId") REFERENCES "PartMeasurementVisualTemplate" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
