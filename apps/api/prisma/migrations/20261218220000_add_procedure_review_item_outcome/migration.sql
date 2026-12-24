ALTER TABLE "AssemblyProcedureDocumentReviewItem"
  ADD COLUMN "outcome" TEXT,
  ADD COLUMN "outcomeText" TEXT,
  ADD COLUMN "outcomeBeforeTextHash" TEXT,
  ADD COLUMN "outcomeAt" TIMESTAMP(3);
