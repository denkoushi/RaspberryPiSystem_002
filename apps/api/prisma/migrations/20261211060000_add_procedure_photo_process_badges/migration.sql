ALTER TABLE "AssemblyProcedureDocument" ADD COLUMN "photoProcessShootingTarget" VARCHAR(200);

ALTER TABLE "PhotoProcessAnnotationSource"
  ALTER COLUMN "partNumber" DROP NOT NULL,
  ALTER COLUMN "rowId" DROP NOT NULL,
  ALTER COLUMN "publishedVersionId" DROP NOT NULL,
  ALTER COLUMN "step" DROP NOT NULL,
  ADD COLUMN "documentId" TEXT,
  ADD COLUMN "elementId" TEXT,
  ADD CONSTRAINT "PhotoProcessAnnotationSource_location_check" CHECK (
    ("documentId" IS NULL AND "elementId" IS NULL AND "partNumber" IS NOT NULL AND "rowId" IS NOT NULL
      AND "publishedVersionId" IS NOT NULL AND "step" IS NOT NULL)
    OR
    ("documentId" IS NOT NULL AND "elementId" IS NOT NULL AND "partNumber" IS NULL AND "rowId" IS NULL
      AND "publishedVersionId" IS NULL AND "step" IS NULL)
  );
CREATE UNIQUE INDEX "PhotoProcessAnnotationSource_document_location_key"
  ON "PhotoProcessAnnotationSource"("annotationId", "documentId", "elementId", "assetId");

ALTER TABLE "PhotoProcessConfirmation" ADD COLUMN "badgeRemoved" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "AssemblyProcedureOverlayElement"
  ADD COLUMN "linkedPhotoId" TEXT,
  ADD COLUMN "photoProcessConfirmationId" INTEGER,
  ADD CONSTRAINT "AssemblyProcedureOverlayElement_linkedPhotoId_fkey"
    FOREIGN KEY ("linkedPhotoId") REFERENCES "AssemblyProcedureOverlayElement"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "AssemblyProcedureOverlayElement_photoProcessConfirmationId_fkey"
    FOREIGN KEY ("photoProcessConfirmationId") REFERENCES "PhotoProcessConfirmation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "AssemblyProcedureOverlayElement_linkedPhotoId_idx" ON "AssemblyProcedureOverlayElement"("linkedPhotoId");
CREATE INDEX "AssemblyProcedureOverlayElement_photoProcessConfirmationId_idx" ON "AssemblyProcedureOverlayElement"("photoProcessConfirmationId");
